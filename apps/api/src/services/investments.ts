import type { PoolClient, Pool } from "pg";
import { calculateLedger, type LedgerEntry } from "@dividend-radar/core/ledger";
import { Decimal } from "decimal.js";

export async function lockInvestments(client: PoolClient, userId: string) {
  await client.query("select pg_advisory_xact_lock(hashtextextended('watchlists:' || $1::text, 0))", [userId]);
}

export async function ensureAccount(client: PoolClient, userId: string, stockId: string) {
  const accessible = await client.query(`select 1 where exists(select 1 from watchlist_stocks where user_id=$1 and stock_id=$2)
    or exists(select 1 from positions where user_id=$1 and stock_id=$2)
    or exists(select 1 from investment_accounts where user_id=$1 and stock_id=$2)`, [userId,stockId]);
  if (!accessible.rowCount) throw new RangeError("股票不在你的自选或持仓记录中");
  await client.query(`insert into investment_accounts(user_id,stock_id,opening_shares,opening_average_cost,target_amount)
    values($1,$2,coalesce((select shares from positions where user_id=$1 and stock_id=$2),0),
    (select average_cost from positions where user_id=$1 and stock_id=$2),
    (select target_amount from positions where user_id=$1 and stock_id=$2)) on conflict do nothing`,[userId,stockId]);
}

/** Call inside the user ledger lock. An unknown legacy date is never invented. */
export async function assertEntryAfterOpening(client: Pool | PoolClient,userId:string,stockId:string,occurredOn:string):Promise<void> {
  const opening=await client.query("select opening_as_of::text from investment_accounts where user_id=$1 and stock_id=$2",[userId,stockId]);
  const asOf=opening.rows[0]?.opening_as_of;
  if(asOf&&occurredOn<=asOf)throw new RangeError(`流水日期必须晚于期初收盘日期 ${asOf}，该日及以前的持仓已包含在期初中`);
}

interface DuplicateEntryMatch {
  id: string;
  occurredOn: string;
  amount: string | null;
  shares: string | null;
  price: string | null;
  note: string | null;
  canLink?: boolean;
}

export type DuplicateEntryKey = { occurredOn: string; amount: string } | { alertId: string };

export function duplicateInvestmentRejection(key: DuplicateEntryKey, entries: DuplicateEntryMatch[]) {
  return "alertId" in key ? {
    code: "duplicate_alert_buy",
    error: "这条提醒已有有效买入。请核对原成交；如果这是独立的分笔成交，请确认后继续。",
    entries,
  } : {
    code: "duplicate_dividend_entry",
    error: "已有同一股票、同一日期及同一金额的有效到账流水。请核对原流水；如果这是独立到账，请确认后继续。",
    entries,
  };
}

/** Read candidates under the user's ledger lock so concurrent writes cannot both see an empty match. */
export async function findDuplicateInvestmentEntries(
  client: PoolClient, userId: string, stockId: string, key: DuplicateEntryKey,
) {
  const byAlert = "alertId" in key;
  const condition = byAlert
    ? "kind='buy' and alert_id=$3::uuid"
    : "kind='dividend' and occurred_on=$3::date and amount=$4::numeric";
  const values = byAlert ? [key.alertId] : [key.occurredOn, key.amount];
  const { rows } = await client.query<DuplicateEntryMatch>(`select id, occurred_on::text as "occurredOn",
    amount::text, shares::text, price::text, note from investment_entries
    where user_id=$1 and stock_id=$2 and voided_at is null and ${condition}
    order by occurred_on desc, sequence_at desc, created_at desc, id desc limit 20`,
    [userId, stockId, ...values]);
  return rows;
}

export async function openingBalanceView(client: Pool | PoolClient,userId:string,stockId:string) {
  const result=await client.query(`select s.id as "stockId",coalesce(a.opening_shares,p.shares,0)::text as shares,
    case when a.stock_id is null then p.average_cost else a.opening_average_cost end::text as "averageCost",
    case when a.stock_id is null then p.target_amount else a.target_amount end::text as "targetAmount",
    a.opening_as_of::text as "openingAsOf",coalesce(a.opening_revision,0) as revision
    from stocks s left join investment_accounts a on a.stock_id=s.id and a.user_id=$1
    left join positions p on p.stock_id=s.id and p.user_id=$1 where s.id=$2 and
      (a.user_id=$1 or p.user_id=$1 or exists(select 1 from watchlist_stocks w where w.user_id=$1 and w.stock_id=s.id))`,[userId,stockId]);
  const row=result.rows[0];
  return row ? {stockId:row.stockId,shares:Number(row.shares),averageCost:row.averageCost===null?null:Number(row.averageCost),
    targetAmount:row.targetAmount===null?null:Number(row.targetAmount),openingAsOf:row.openingAsOf,revision:Number(row.revision),
    sharesExact:row.shares,averageCostExact:row.averageCost,targetAmountExact:row.targetAmount,
    needsDateVerification:new Decimal(row.shares).gt(0)&&!row.openingAsOf}:null;
}

export async function recalculatePosition(client: PoolClient, userId: string, stockId: string) {
  const opening = await client.query("select opening_shares,opening_average_cost,target_amount,opening_as_of::text from investment_accounts where user_id=$1 and stock_id=$2 for update",[userId,stockId]);
  if (!opening.rowCount) throw new RangeError("持仓账户不存在");
  const records = await client.query(`select kind,shares::text,price::text,fee::text,amount::text,occurred_on::text as "occurredOn" from investment_entries
    where user_id=$1 and stock_id=$2 and voided_at is null order by occurred_on,sequence_at,created_at,id`,[userId,stockId]);
  if(opening.rows[0].opening_as_of&&records.rows.some(row=>row.occurredOn<=opening.rows[0].opening_as_of))throw new RangeError("期初日期包含了现有有效流水，请使用更早的期初日期，不能重复计算历史持仓");
  const balance = calculateLedger({shares:opening.rows[0].opening_shares,averageCost:opening.rows[0].opening_average_cost},records.rows as LedgerEntry[]);
  await client.query(`insert into positions(user_id,stock_id,shares,average_cost,target_amount)
    values($1,$2,$3,$4,$5) on conflict(user_id,stock_id) do update set shares=excluded.shares,average_cost=excluded.average_cost,target_amount=excluded.target_amount`,
    [userId,stockId,balance.shares,balance.averageCost,opening.rows[0].target_amount]);
  return balance;
}

/** Read positions, opening balances and entries from the same committed snapshot. */
export async function investmentSnapshot(pool: Pool, userId: string) {
  const client = await pool.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    const result = await investmentView(client, userId);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function investmentView(pool: Pool | PoolClient, userId: string) {
  const stocks = await pool.query(`select s.id as "stockId",s.symbol,s.exchange,coalesce(s.name,s.symbol) as name,
    coalesce(p.shares,0)::text as shares,p.average_cost::text as "averageCost",p.target_amount::text as "targetAmount",
    q.price::text as price,q.quoted_at as "quotedAt",d.sustainable_dps::text as "sustainableDps",
    coalesce(a.archived,false) as archived,
    case when a.stock_id is null then coalesce(p.shares,0) else a.opening_shares end::text as "openingShares",
    case when a.stock_id is null then p.average_cost else a.opening_average_cost end::text as "openingAverageCost",
    a.opening_as_of::text as "openingAsOf",coalesce(a.opening_revision,0) as "openingRevision",
    exists(select 1 from watchlist_stocks w where w.user_id=$1 and w.stock_id=s.id and w.enabled) as watched
    from stocks s
    left join positions p on p.stock_id=s.id and p.user_id=$1
    left join investment_accounts a on a.stock_id=s.id and a.user_id=$1
    left join dividend_profiles d on d.stock_id=s.id and d.user_id=$1
    left join lateral(select price,quoted_at from quote_snapshots where stock_id=s.id order by quoted_at desc,created_at desc limit 1) q on true
    where p.user_id=$1 or a.user_id=$1 or exists(select 1 from watchlist_stocks w where w.user_id=$1 and w.stock_id=s.id and w.enabled)
    order by coalesce(a.archived,false),s.symbol`,[userId]);
  // Replay only the compact active ledger, grouped once instead of scanning every
  // entry for every stock. Notes and voided history are fetched only by page.
  const allEntries = await pool.query(`select stock_id as "stockId",kind,shares::text,price::text,fee::text,amount::text
    from investment_entries where user_id=$1 and voided_at is null
    order by occurred_on,sequence_at,created_at,id`,[userId]);
  const byStock = new Map<string, LedgerEntry[]>();
  for (const entry of allEntries.rows) {
    const rows = byStock.get(entry.stockId) ?? [];
    rows.push(entry); byStock.set(entry.stockId, rows);
  }
  const total = {marketValue:new Decimal(0),costValue:new Decimal(0),unrealizedPnl:new Decimal(0),realizedPnl:new Decimal(0),estimatedAnnualDividend:new Decimal(0),receivedDividends:new Decimal(0),grossReceivedDividends:new Decimal(0),dividendTax:new Decimal(0)};
  let unknownCostCount=0,missingQuoteCount=0,missingDividendCount=0,unknownRealizedCount=0;
  const positions = stocks.rows.map((row) => {
    const records=byStock.get(row.stockId) ?? [];
    const balance=calculateLedger({shares:row.openingShares,averageCost:row.openingAverageCost},records);
    const shares=new Decimal(row.shares);
    const marketValue=row.price===null?null:shares.mul(row.price);
    const costValue=shares.isZero()?new Decimal(0):row.averageCost===null?null:shares.mul(row.averageCost);
    const pnl=marketValue===null||costValue===null?null:marketValue.minus(costValue);
    const annual=row.sustainableDps===null?null:shares.mul(row.sustainableDps);
    if (shares.gt(0)&&costValue===null) unknownCostCount++;
    if (shares.gt(0)&&marketValue===null) missingQuoteCount++;
    if (shares.gt(0)&&annual===null) missingDividendCount++;
    if (balance.realizedPnl===null) unknownRealizedCount++;
    if(marketValue!==null)total.marketValue=total.marketValue.plus(marketValue);
    if(costValue!==null)total.costValue=total.costValue.plus(costValue);
    if(pnl!==null)total.unrealizedPnl=total.unrealizedPnl.plus(pnl);
    if(annual!==null)total.estimatedAnnualDividend=total.estimatedAnnualDividend.plus(annual);
    if(balance.realizedPnl!==null)total.realizedPnl=total.realizedPnl.plus(balance.realizedPnl);
    total.receivedDividends=total.receivedDividends.plus(balance.receivedDividends);
    total.grossReceivedDividends=total.grossReceivedDividends.plus(balance.grossReceivedDividends);
    total.dividendTax=total.dividendTax.plus(balance.dividendTax);
    return {stockId:row.stockId,symbol:row.symbol,exchange:row.exchange,name:row.name,shares:shares.toNumber(),averageCost:row.averageCost===null?null:Number(row.averageCost),
      netInvestment:balance.netInvestment===null?null:Number(balance.netInvestment),dilutedCost:balance.dilutedCost===null?null:Number(balance.dilutedCost),
      sellAdjustedCost:balance.sellAdjustedCost===null?null:Number(balance.sellAdjustedCost),
      targetAmount:row.targetAmount===null?null:Number(row.targetAmount),price:row.price===null?null:Number(row.price),quotedAt:row.quotedAt,sustainableDps:row.sustainableDps===null?null:Number(row.sustainableDps),
      marketValue:marketValue?.toDecimalPlaces(2).toNumber()??null,costValue:costValue?.toDecimalPlaces(2).toNumber()??null,unrealizedPnl:pnl?.toDecimalPlaces(2).toNumber()??null,
      realizedPnl:balance.realizedPnl===null?null:Number(balance.realizedPnl),estimatedAnnualDividend:annual?.toDecimalPlaces(2).toNumber()??null,
      receivedDividends:Number(balance.receivedDividends),grossReceivedDividends:Number(balance.grossReceivedDividends),dividendTax:Number(balance.dividendTax),
      openingAsOf:row.openingAsOf,needsDateVerification:new Decimal(row.openingShares).gt(0)&&!row.openingAsOf,
      weight:null as number|null,archived:row.archived,watched:row.watched};
  });
  for(const position of positions) position.weight=missingQuoteCount===0&&position.marketValue!==null&&total.marketValue.gt(0)?new Decimal(position.marketValue).div(total.marketValue).toNumber():null;
  const page = await investmentEntryPage(pool,userId,{showVoided:true});
  return {positions,entries:page.entries,entryNextCursor:page.nextCursor,summary:{...Object.fromEntries(Object.entries(total).map(([key,value])=>[key,value.toDecimalPlaces(2).toNumber()])),unknownCostCount,missingQuoteCount,missingDividendCount,unknownRealizedCount},
    opening:stocks.rows.map(row=>({stockId:row.stockId,shares:Number(row.openingShares),averageCost:row.openingAverageCost===null?null:Number(row.openingAverageCost),targetAmount:row.targetAmount===null?null:Number(row.targetAmount),
      sharesExact:row.openingShares,averageCostExact:row.openingAverageCost,targetAmountExact:row.targetAmount,
      openingAsOf:row.openingAsOf,revision:Number(row.openingRevision),needsDateVerification:new Decimal(row.openingShares).gt(0)&&!row.openingAsOf}))};
}

export interface EntryPageOptions {stockId?: string; kind?: LedgerEntry["kind"]; showVoided?: boolean; cursor?: string; alertId?: string;}
export async function investmentEntryPage(pool: Pool|PoolClient,userId: string,options: EntryPageOptions = {}) {
  if (options.cursor) {
    const anchor = await pool.query("select 1 from investment_entries where user_id=$1 and id=$2",[userId,options.cursor]);
    if (!anchor.rowCount) throw new RangeError("流水翻页位置无效，请重新读取");
  }
  const result=await pool.query(`select e.id,e.stock_id as "stockId",s.symbol,coalesce(s.name,s.symbol) as name,e.kind,
    e.occurred_on::text as "occurredOn",e.shares::text,e.price::text,e.fee::text,e.amount::text,e.note,
    e.alert_id as "alertId",e.voided_at as "voidedAt",e.void_reason as "voidReason",e.replaces_entry_id as "replacesEntryId",e.created_at as "createdAt"
    from investment_entries e join stocks s on s.id=e.stock_id
    where e.user_id=$1 and ($2::uuid is null or e.stock_id=$2) and ($3::text is null or e.kind=$3)
      and ($4::boolean or e.voided_at is null) and ($6::uuid is null or e.alert_id=$6)
      and ($5::uuid is null or (e.occurred_on,e.sequence_at,e.created_at,e.id)<(
        select occurred_on,sequence_at,created_at,id from investment_entries where user_id=$1 and id=$5))
    order by e.occurred_on desc,e.sequence_at desc,e.created_at desc,e.id desc limit 21`,
    [userId,options.stockId??null,options.kind??null,options.showVoided??false,options.cursor??null,options.alertId??null]);
  const entries=result.rows.slice(0,20).map(row=>({...row,shares:row.shares===null?null:Number(row.shares),price:row.price===null?null:Number(row.price),fee:Number(row.fee),amount:row.amount===null?null:Number(row.amount)}));
  return {entries,nextCursor:result.rows.length>20?entries.at(-1)!.id as string:null};
}

/** RFC4180-style CSV parser, including quoted commas/newlines and BOM. */
export function parseCsv(input: string): string[][] {
  const rows:string[][]=[];let row:string[]=[];let field="";let quoted=false;let closed=false;
  const text=input.replace(/^\uFEFF/,"");
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){if(ch==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=ch;continue;}
    if(ch==='"'){if(field||closed)throw new RangeError("CSV引号格式无效");quoted=true;continue;}
    if(ch===','||ch==='\n'||ch==='\r'){
      row.push(field);field="";closed=false;
      if(ch!==','){if(ch==='\r'&&text[i+1]==='\n')i++;if(row.some(v=>v.trim()))rows.push(row);row=[];}
    }else{if(closed&&ch.trim())throw new RangeError("CSV引号后存在多余字符");if(!closed)field+=ch;}
  }
  if(quoted)throw new RangeError("CSV引号未闭合");
  row.push(field);if(row.some(v=>v.trim()))rows.push(row);
  return rows;
}
export function toCsv(rows: unknown[][]): string {
  return "\uFEFF"+rows.map(row=>row.map(value=>{
    let text=value==null?"":String(value);
    if(typeof value==="string"&&/^[\s]*[=+@-]/.test(text)&&!/^[-+]?\d+(\.\d+)?$/.test(text))text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n')+'\r\n';
}
