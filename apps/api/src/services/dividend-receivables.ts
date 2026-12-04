import { createHash } from "node:crypto";
import type { Pool,PoolClient } from "pg";
import { Decimal } from "decimal.js";
import { calculateDividendEntitlement, type DatedLedgerEntry } from "@dividend-radar/core/dividend-receivable";
import { assertEntryAfterOpening,duplicateInvestmentRejection,ensureAccount,findDuplicateInvestmentEntries,lockInvestments,recalculatePosition } from "./investments.ts";
import { readInvestmentRejection,recordInvestmentRejection,type InvestmentRejection } from "./investment-rejections.ts";

type Client=Pool|PoolClient;
export type ReceivableStatus="pending"|"received"|"difference"|"unverified";
export interface ReceivableFilter {status?:"all"|ReceivableStatus;stockId?:string;cursor?:string;}
interface OpeningRow {stockId:string;shares:string;openingAsOf:string|null;}
interface EntryRow extends DatedLedgerEntry {
  id:string;stockId:string;note:string|null;voidedAt:Date|null;replacesEntryId:string|null;
}
interface EventRow {
  stockId:string;symbol:string;name:string;exDividendDate:string;recordDate:string|null;paymentDate:string|null;
  perShare:string;sourceUrls:string[];hasMarket:boolean;amountConflict:boolean;rootEntryId:string|null;
  confirmedRecordDate:string|null;confirmedPerShare:string|null;confirmedEligibleShares:string|null;confirmedExpectedAmount:string|null;
}
export interface ReceivableRow {
  stockId:string;symbol:string;name:string;exDividendDate:string;recordDate:string|null;paymentDate:string|null;
  perShare:string;eligibleShares:string|null;expectedAmount:string|null;status:ReceivableStatus;statusLabel:string;
  reason:string|null;entryId:string|null;actualAmount:string|null;occurredOn:string|null;difference:string|null;
  canConfirm:boolean;sourceUrls:string[];sourceChanged:boolean;
  existingEntries:{id:string;occurredOn:string;amount:string;note:string|null}[];
}
const todayInBeijing=()=>new Date(Date.now()+8*3600_000).toISOString().slice(0,10);
const keyOf=(row:{stockId:string;exDividendDate:string})=>`${row.exDividendDate}_${row.stockId}`;
const disclosedRecordDate = `case when bool_and(e.record_date is not null)
  and count(distinct e.record_date)=1 then min(e.record_date) end`;

/** The caller holds the user ledger lock. Any material change in the source can be shown on the next read. */
export async function linkedReceiptRecordDate(client: PoolClient, userId: string, stockId: string, entryId: string) {
  const { rows } = await client.query<{ recordDate: string | null }>(`with recursive ancestors as (
    select id, replaces_entry_id from investment_entries where user_id=$1 and stock_id=$2 and id=$3
    union
    select p.id, p.replaces_entry_id from investment_entries p join ancestors a on p.id=a.replaces_entry_id
      where p.user_id=$1 and p.stock_id=$2
  )
  select max(coalesce((
    select ${disclosedRecordDate} from dividend_events e
      where e.stock_id=r.stock_id and e.ex_dividend_date=r.ex_dividend_date and e.is_current
  ), r.confirmed_record_date))::text as "recordDate"
  from dividend_receipts r join ancestors a on a.id=r.root_entry_id
  where r.user_id=$1 and r.stock_id=$2`, [userId, stockId, entryId]);
  return rows[0].recordDate;
}

function ledgerFamilies(entries:EntryRow[]) {
  const byId=new Map(entries.map(entry=>[entry.id,entry]));
  const next=new Map(entries.filter(entry=>entry.replacesEntryId).map(entry=>[entry.replacesEntryId!,entry]));
  const root=(entry:EntryRow)=>{
    const seen=new Set<string>();let current=entry;
    while(current.replacesEntryId&&byId.has(current.replacesEntryId)) {
      if(seen.has(current.id))throw new RangeError("到账流水的更正关系需要核实");
      seen.add(current.id);current=byId.get(current.replacesEntryId)!;
    }
    return current;
  };
  const active=(id:string)=>{
    const seen=new Set<string>();let current=byId.get(id);
    while(current?.voidedAt&&next.has(current.id)) {
      if(seen.has(current.id))throw new RangeError("到账流水的更正关系需要核实");
      seen.add(current.id);current=next.get(current.id);
    }
    return current&&!current.voidedAt&&current.kind==="dividend"?current:null;
  };
  return {byId,root,active};
}

/** Caller supplies a committed snapshot or holds the user's investment lock. */
async function receivableRows(client:Client,userId:string,today=todayInBeijing()) {
  const events=await client.query<EventRow>(`with visible as(
      select stock_id from investment_accounts where user_id=$1 union select stock_id from positions where user_id=$1
    ), market as(
      select e.stock_id,e.ex_dividend_date,min(e.per_share)::text as per_share,count(distinct e.per_share)>1 as amount_conflict,
        ${disclosedRecordDate} as record_date,
        case when count(distinct e.payment_date)=1 then min(e.payment_date) end as payment_date,
        array_agg(distinct e.source_url) as source_urls
      from dividend_events e join visible v on v.stock_id=e.stock_id where e.is_current group by e.stock_id,e.ex_dividend_date
    ), keys as(
      select stock_id,ex_dividend_date from market union select stock_id,ex_dividend_date from dividend_receipts where user_id=$1
    ) select k.stock_id as "stockId",s.symbol||'.'||s.exchange as symbol,coalesce(s.name,s.symbol) as name,
      k.ex_dividend_date::text as "exDividendDate",(case when m.stock_id is null then r.confirmed_record_date else m.record_date end)::text as "recordDate",
      (case when m.stock_id is null then r.confirmed_payment_date else m.payment_date end)::text as "paymentDate",
      coalesce(m.per_share,r.confirmed_per_share::text) as "perShare",coalesce(m.source_urls,'{}'::text[]) as "sourceUrls",
      m.stock_id is not null as "hasMarket",coalesce(m.amount_conflict,false) as "amountConflict",r.root_entry_id as "rootEntryId",r.confirmed_record_date::text as "confirmedRecordDate",
      r.confirmed_per_share::text as "confirmedPerShare",r.confirmed_eligible_shares::text as "confirmedEligibleShares",
      r.confirmed_expected_amount::text as "confirmedExpectedAmount"
      from keys k join stocks s on s.id=k.stock_id left join market m using(stock_id,ex_dividend_date)
      left join dividend_receipts r on r.stock_id=k.stock_id and r.ex_dividend_date=k.ex_dividend_date and r.user_id=$1
      order by k.ex_dividend_date desc,k.stock_id desc`,[userId]);
  const openings=await client.query<OpeningRow>(`select a.stock_id as "stockId",a.opening_shares::text as shares,a.opening_as_of::text as "openingAsOf"
      from investment_accounts a where a.user_id=$1 union all
      select p.stock_id,p.shares::text,null from positions p where p.user_id=$1
        and not exists(select 1 from investment_accounts a where a.user_id=$1 and a.stock_id=p.stock_id)`,[userId]);
  const entries=await client.query<EntryRow>(`select id,stock_id as "stockId",kind,occurred_on::text as "occurredOn",shares::text,price::text,fee::text,amount::text,
      note,voided_at as "voidedAt",replaces_entry_id as "replacesEntryId" from investment_entries where user_id=$1
      order by occurred_on,sequence_at,created_at,id`,[userId]);
  const receipts=await client.query<{root_entry_id:string}>("select root_entry_id from dividend_receipts where user_id=$1",[userId]);
  const openingByStock=new Map(openings.rows.map(row=>[row.stockId,row]));
  const entriesByStock=new Map<string,EntryRow[]>();
  for(const entry of entries.rows){const list=entriesByStock.get(entry.stockId)??[];list.push(entry);entriesByStock.set(entry.stockId,list);}
  const families=ledgerFamilies(entries.rows);
  const usedRoots=new Set(receipts.rows.map(row=>row.root_entry_id));
  const rows:ReceivableRow[]=[];
  for(const event of events.rows) {
    const opening=openingByStock.get(event.stockId);
    if(!opening)continue;
    const stockEntries=entriesByStock.get(event.stockId)??[];
    const entitlement=calculateDividendEntitlement(opening,stockEntries.filter(entry=>!entry.voidedAt),event.recordDate,event.perShare,today);
    const active=event.rootEntryId?families.active(event.rootEntryId):null;
    const actualAmount=active?.amount?new Decimal(active.amount).toFixed(2):null;
    const boundary = event.recordDate ?? event.confirmedRecordDate;
    const receiptBeforeRecordDate = Boolean(active && boundary && active.occurredOn < boundary);
    let reason=event.hasMarket?entitlement.reason:"当前数据源不再提供该分红事件，请核实；已记录到账仍保留";
    if(event.amountConflict)reason="同一除息日存在不同的每股分红候选金额，待核实；未将候选金额相加";
    const expectedAmount=event.hasMarket&&!event.amountConflict?entitlement.expectedAmount:null;
    const eligibleShares=event.hasMarket?entitlement.eligibleShares:null;
    const difference=!receiptBeforeRecordDate&&actualAmount!==null&&expectedAmount!==null?new Decimal(actualAmount).minus(expectedAmount).toFixed(2):null;
    const sourceChanged=Boolean(active&&event.confirmedExpectedAmount!==null&&(
      expectedAmount===null||!new Decimal(expectedAmount).eq(event.confirmedExpectedAmount)
      ||event.recordDate!==event.confirmedRecordDate||!new Decimal(event.perShare).eq(event.confirmedPerShare!)));
    if(!active&&expectedAmount!==null&&new Decimal(expectedAmount).isZero()&&!event.rootEntryId)continue;
    if(expectedAmount!==null&&new Decimal(expectedAmount).lte(0))reason="登记日无可确认的正数应收股息，请核对持仓或分红金额";
    const status:ReceivableStatus=receiptBeforeRecordDate||expectedAmount===null||new Decimal(expectedAmount).lte(0)?"unverified":!active?"pending":new Decimal(difference!).isZero()?"received":"difference";
    if(receiptBeforeRecordDate)reason=`关联流水的实际到账日期早于股权登记日 ${boundary}，请到“成交与到账”核对更正。原流水仍保留。`;
    if(sourceChanged&&!reason)reason="分红资料或登记日持仓已变化，到账金额保留，请核对当前应收依据";
    const existingEntries=active?[]:stockEntries.filter(entry=>entry.kind==="dividend"&&!entry.voidedAt
      &&(!event.recordDate||entry.occurredOn>=event.recordDate)&&!usedRoots.has(families.root(entry).id))
      .sort((a,b)=>b.occurredOn.localeCompare(a.occurredOn)).slice(0,20)
      .map(entry=>({id:entry.id,occurredOn:entry.occurredOn,amount:new Decimal(entry.amount!).toFixed(2),note:entry.note}));
    rows.push({stockId:event.stockId,symbol:event.symbol,name:event.name,exDividendDate:event.exDividendDate,recordDate:event.recordDate,
      paymentDate:event.paymentDate,perShare:event.perShare,sourceUrls:event.sourceUrls,
      eligibleShares,expectedAmount,status,statusLabel:{pending:"待确认到账",received:"已到账",difference:"实收与税前应收有差额",unverified:"待核实"}[status],
      reason,entryId:active?.id??null,actualAmount,occurredOn:active?.occurredOn??null,difference,
      canConfirm:!active&&expectedAmount!==null&&new Decimal(expectedAmount).gt(0),sourceChanged,existingEntries});
  }
  return {rows,families,usedRoots};
}

export async function listDividendReceivables(pool:Pool,userId:string,filter:ReceivableFilter={}) {
  const client=await pool.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    const {rows}=await receivableRows(client,userId);
    const filtered=rows.filter(row=>(!filter.stockId||row.stockId===filter.stockId)&&(!filter.status||filter.status==="all"||row.status===filter.status));
    let start=0;
    if(filter.cursor){const anchor=filtered.findIndex(row=>keyOf(row)===filter.cursor);if(anchor<0)throw new RangeError("应收翻页位置已变化，请重新读取");start=anchor+1;}
    const receivables=filtered.slice(start,start+20);
    const nextCursor=filtered.length>start+20?keyOf(receivables.at(-1)!):null;
    await client.query("commit");return {receivables,nextCursor};
  }catch(error){await client.query("rollback");throw error;}finally{client.release();}
}

export type ConfirmDividendReceipt={requestId:string;entryId:string}|{requestId:string;occurredOn:string;amount:string;note?:string;confirmDuplicate?:true};
export class ReceiptConflict extends Error {}
export async function confirmDividendReceipt(pool:Pool,userId:string,stockId:string,exDividendDate:string,input:ConfirmDividendReceipt) {
  const normalized="entryId"in input?{entryId:input.entryId}:{occurredOn:input.occurredOn,amount:new Decimal(input.amount).toFixed(2),note:input.note?.trim()||null};
  const hash=createHash("sha256").update(JSON.stringify({stockId,exDividendDate,...normalized})).digest("hex");
  const client=await pool.connect();
  const reject = async (rejection: InvestmentRejection) => {
    await recordInvestmentRejection(client, userId, "receipt", input.requestId, rejection);
    await client.query("commit");
    return { rejection };
  };
  try {
    await client.query("begin");await lockInvestments(client,userId);
    const prior=await client.query<{input_hash:string;entry_id:string}>("select input_hash,entry_id from dividend_receipt_requests where user_id=$1 and request_id=$2",[userId,input.requestId]);
    if(prior.rowCount){if(prior.rows[0].input_hash!==hash)throw new ReceiptConflict("该确认编号已用于其他内容，请先查询原保存结果");
      await client.query("commit");return {id:prior.rows[0].entry_id,duplicate:true};}
    const priorRejection = await readInvestmentRejection(client, userId, "receipt", input.requestId);
    if (priorRejection) {
      await client.query("rollback");
      return { rejection: priorRejection };
    }
    const {rows,families,usedRoots}=await receivableRows(client,userId);
    const event=rows.find(row=>row.stockId===stockId&&row.exDividendDate===exDividendDate);
    if(!event)throw new RangeError("未找到当前账号可核实的分红应收");
    if(event.entryId)return await reject({code:"receipt_already_confirmed",error:"这笔分红已有关联到账，请查看原流水，勿重复登记"});
    if(!event.canConfirm||!event.recordDate)throw new RangeError(event.reason??"应收尚不能核实，请先核对期初日期与历史持仓");
    let id:string;let root:string;
    if("entryId"in input){
      const existing=families.byId.get(input.entryId);
      if(!existing||existing.stockId!==stockId||existing.kind!=="dividend"||existing.voidedAt)throw new RangeError("所选到账流水不存在、已作废或不属于当前股票");
      if(existing.occurredOn<event.recordDate||existing.occurredOn>todayInBeijing())throw new RangeError("实际到账日期不能早于登记日或晚于今天");
      root=families.root(existing).id;id=existing.id;
      const assigned=await client.query("select 1 from dividend_receipts where user_id=$1 and root_entry_id=$2 and (stock_id<>$3 or ex_dividend_date<>$4)",[userId,root,stockId,exDividendDate]);
      if(assigned.rowCount)return await reject({code:"receipt_entry_assigned",error:"这条到账流水已关联其他分红，不能重复关联"});
      await ensureAccount(client,userId,stockId);
    }else{
      if(input.occurredOn<event.recordDate||input.occurredOn>todayInBeijing())throw new RangeError("实际到账日期不能早于登记日或晚于今天");
      await assertEntryAfterOpening(client,userId,stockId,input.occurredOn);
      const duplicate=await client.query("select 1 from investment_entries where user_id=$1 and request_id=$2",[userId,input.requestId]);
      if(duplicate.rowCount)throw new ReceiptConflict("该确认编号已用于其他账本记录，请先查询原保存结果");
      if (!input.confirmDuplicate) {
        const key = { occurredOn: input.occurredOn, amount: input.amount };
        const matches = await findDuplicateInvestmentEntries(client, userId, stockId, key);
        if (matches.length) {
          const entries = matches.map(match => ({
            ...match, canLink: !usedRoots.has(families.root(families.byId.get(match.id)!).id),
          }));
          return await reject(duplicateInvestmentRejection(key, entries));
        }
      }
      await ensureAccount(client,userId,stockId);
      const created=await client.query<{id:string}>(`insert into investment_entries(user_id,stock_id,request_id,kind,occurred_on,amount,note)
        values($1,$2,$3,'dividend',$4,$5,$6) returning id`,[userId,stockId,input.requestId,input.occurredOn,input.amount,input.note?.trim()||null]);
      root=id=created.rows[0].id;
      await recalculatePosition(client,userId,stockId);
    }
    await client.query(`insert into dividend_receipts(user_id,stock_id,ex_dividend_date,root_entry_id,confirmed_record_date,confirmed_payment_date,
      confirmed_per_share,confirmed_eligible_shares,confirmed_expected_amount) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict(user_id,stock_id,ex_dividend_date) do update set root_entry_id=excluded.root_entry_id,
        confirmed_record_date=excluded.confirmed_record_date,confirmed_payment_date=excluded.confirmed_payment_date,confirmed_per_share=excluded.confirmed_per_share,
        confirmed_eligible_shares=excluded.confirmed_eligible_shares,confirmed_expected_amount=excluded.confirmed_expected_amount,confirmed_at=now()`,
      [userId,stockId,exDividendDate,root,event.recordDate,event.paymentDate,event.perShare,event.eligibleShares,event.expectedAmount]);
    await client.query(`insert into dividend_receipt_requests(user_id,request_id,input_hash,entry_id,stock_id,ex_dividend_date) values($1,$2,$3,$4,$5,$6)`,
      [userId,input.requestId,hash,id,stockId,exDividendDate]);
    await client.query("commit");return {id,duplicate:false};
  }catch(error){await client.query("rollback");throw error;}finally{client.release();}
}
