import { Router, type RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Decimal } from "decimal.js";
import { readInvestmentRejection, recordInvestmentRejection } from "../services/investment-rejections.ts";
import { investmentEntrySchema, investmentKindSchema, investmentDaySchema, openingBalanceSchema, importPositionsSchema, type InvestmentEntryInput } from "@dividend-radar/contracts/investments";
import { investmentSnapshot, investmentEntryPage, lockInvestments, ensureAccount, assertEntryAfterOpening, openingBalanceView, recalculatePosition, parseCsv, toCsv,
  duplicateInvestmentRejection, findDuplicateInvestmentEntries, type DuplicateEntryKey } from "../services/investments.ts";
import { linkedReceiptRecordDate } from "../services/dividend-receivables.ts";

function sameEntry(old: Record<string, unknown>,data: InvestmentEntryInput): boolean {
  return old.stock_id===data.stockId&&old.kind===data.kind&&old.day===data.occurredOn
    &&(data.shares?new Decimal(String(old.shares)).eq(data.shares):old.shares===null)
    &&(data.price?new Decimal(String(old.price)).eq(data.price):old.price===null)
    &&new Decimal(String(old.fee)).eq(data.fee)&&(data.amount?new Decimal(String(old.amount)).eq(data.amount):old.amount===null)
    &&(old.note??"")===(data.note??"")&&(old.alert_id??null)===(data.alertId??null);
}

async function checkEntryAssociation(
  client: PoolClient, userId: string, data: InvestmentEntryInput, previous?: Record<string, unknown>,
) {
  if (data.alertId) {
    const alert = await client.query("select 1 from alert_history where id=$1 and user_id=$2 and stock_id=$3 for update", [data.alertId, userId, data.stockId]);
    if (!alert.rowCount) throw new RangeError("关联提醒不属于该股票或当前账号");
  }

  let key: DuplicateEntryKey | undefined;
  if (data.alertId && previous?.alert_id !== data.alertId) {
    key = { alertId: data.alertId };
  } else if (data.kind === "dividend" && data.amount && (previous?.kind !== "dividend"
    || previous.day !== data.occurredOn || !new Decimal(String(previous.amount)).eq(data.amount))) {
    key = { occurredOn: data.occurredOn, amount: data.amount };
  }
  if (!key || data.confirmDuplicate) return null;
  const matches = await findDuplicateInvestmentEntries(client, userId, data.stockId, key);
  if (!matches.length) return null;
  const rejection = duplicateInvestmentRejection(key, matches);
  await recordInvestmentRejection(client, userId, "entry", data.requestId, rejection);
  return rejection;
}

interface ImportRow {line:number;symbol:string;exchange:string;stockId:string|null;name:string;shares:string;averageCost:string|null;targetAmount:string|null;openingAsOf:string|null;errors:string[];warnings:string[]}
async function previewImport(client: Pool | PoolClient,userId:string,csv:string) {
  const parsed=parseCsv(csv);const columns=parsed.shift()?.map(v=>v.trim())??[];
  const required=["symbol","exchange","shares","averageCost","targetAmount"];
  if(required.some(key=>!columns.includes(key))||new Set(columns).size!==columns.length)throw new RangeError("CSV表头应包含 symbol,exchange,shares,averageCost,targetAmount");
  if(parsed.length===0||parsed.length>500)throw new RangeError("每次请导入1至500行持仓");
  const rows:ImportRow[]=[];const seen=new Set<string>();
  for(let i=0;i<parsed.length;i++){
    const values=Object.fromEntries(columns.map((key,index)=>[key,(parsed[i][index]??"").trim()]));
    const symbol=values.symbol.replace(/\.(SH|SZ)$/i,"");const suffix=values.symbol.match(/\.(SH|SZ)$/i)?.[1].toUpperCase();
    const exchange=(values.exchange||suffix||"").toUpperCase();const errors:string[]=[];const warnings:string[]=[];
    if(!/^\d{6}$/.test(symbol)||!["SH","SZ"].includes(exchange)||(suffix&&suffix!==exchange))errors.push("股票代码或交易所无效");
    if(parsed[i].length!==columns.length)errors.push("列数与表头不一致");
    const numeric=(value:string,places:number,nullable:boolean)=>nullable&&value===""||new RegExp(`^\\d{1,12}(?:\\.\\d{1,${places}})?$`).test(value);
    if(!numeric(values.shares,4,false))errors.push("股数格式无效");
    if(!numeric(values.averageCost,8,true))errors.push("平均成本格式无效");
    if(!numeric(values.targetAmount,2,true))errors.push("目标金额格式无效");
    const openingAsOf=values.openingAsOf||null;
    if(openingAsOf&&!investmentDaySchema.safeParse(openingAsOf).success)errors.push("期初收盘日期无效或晚于今天");
    if(Number(values.shares)>0&&!openingAsOf)warnings.push("未填写期初收盘日期，分红登记日持仓将待核实，请在期初管理中补齐");
    const key=`${symbol}.${exchange}`;if(seen.has(key))errors.push("文件中股票重复");seen.add(key);
    let stockId:string|null=null;let name=key;
    if(errors.length===0){
      const stock=await client.query(`select s.id,coalesce(s.name,s.symbol) as name from stocks s where s.symbol=$1 and s.exchange=$2
        and (exists(select 1 from watchlist_stocks where stock_id=s.id and user_id=$3)
        or exists(select 1 from investment_accounts where stock_id=s.id and user_id=$3) or exists(select 1 from positions where stock_id=s.id and user_id=$3))`,[symbol,exchange,userId]);
      stockId=stock.rows[0]?.id??null;name=stock.rows[0]?.name??name;
      if(!stockId)errors.push("请先将股票加入自选，再导入期初持仓");
      if(stockId){const ledger=await client.query("select 1 from investment_entries where user_id=$1 and stock_id=$2 limit 1",[userId,stockId]);if(ledger.rowCount)errors.push("已有账本记录，请通过买卖或作废更正，不能覆盖期初");}
    }
    rows.push({line:i+2,symbol,exchange,stockId,name,shares:values.shares,averageCost:values.averageCost||null,targetAmount:values.targetAmount||null,openingAsOf,errors,warnings});
  }
  return {rows,valid:rows.every(row=>row.errors.length===0)};
}

export function investmentRoutes(pool:Pool,requireOrigin:RequestHandler){
  const router=Router();
  router.get("/",async(req,res)=>{res.set("Cache-Control","private, no-store").json(await investmentSnapshot(pool,req.session.userId!));});
  router.get("/entries",async(req,res)=>{
    const parsed=z.object({stockId:z.uuid().optional(),kind:investmentKindSchema.optional(),
      showVoided:z.enum(["true","false"]).optional(),cursor:z.uuid().optional(),alertId:z.uuid().optional()}).strict().safeParse(req.query);
    if(!parsed.success){res.status(400).json({error:"流水筛选或翻页参数无效"});return;}
    try{res.set("Cache-Control","private, no-store").json(await investmentEntryPage(pool,req.session.userId!,
      {...parsed.data,showVoided:parsed.data.showVoided==="true"}));}
    catch(error){if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}
  });
  // Only a durable success or rejection settles a timed-out write. An unknown
  // request can still be running and must be retried with the same ID.
  router.get("/requests/:requestId",async(req,res)=>{
    const id=z.uuid().safeParse(req.params.requestId);
    const kind=z.enum(["entry","import","opening"]).safeParse(req.query.kind??"entry");
    if(!id.success||!kind.success){res.status(400).json({error:"请求编号或类型无效"});return;}
    const userId=req.session.userId!;
    const result=kind.data==="entry"
      ? await pool.query("select id from investment_entries where user_id=$1 and request_id=$2",[userId,id.data])
      : kind.data==="import"?await pool.query("select imported from investment_imports where user_id=$1 and request_id=$2",[userId,id.data])
      : await pool.query("select id,new_value as opening from investment_opening_changes where user_id=$1 and request_id=$2",[userId,id.data]);
    res.set("Cache-Control","private, no-store");
    if(result.rowCount){res.json({status:"completed",kind:kind.data,...result.rows[0]});return;}
    const rejection=kind.data==="import"?null:await readInvestmentRejection(pool,userId,kind.data,id.data);
    res.json(rejection?{status:"rejected",kind:kind.data,rejection}:{status:"unknown",kind:kind.data});
  });
  router.get("/positions/:stockId/opening",async(req,res)=>{
    if(!z.uuid().safeParse(req.params.stockId).success){res.status(400).json({error:"股票信息无效"});return;}
    const opening=await openingBalanceView(pool,req.session.userId!,String(req.params.stockId));
    if(!opening){res.status(404).json({error:"股票不在当前账号的自选或持仓中"});return;}
    res.set("Cache-Control","private, no-store").json({opening});
  });
  router.get("/positions/:stockId/opening/history",async(req,res)=>{
    const stock=z.uuid().safeParse(req.params.stockId),cursor=z.uuid().optional().safeParse(req.query.cursor);
    if(!stock.success||!cursor.success){res.status(400).json({error:"期初历史筛选无效"});return;}
    const result=await pool.query(`select c.id,c.previous_value as previous,c.new_value as opening,c.reason,c.created_at as "createdAt"
      from investment_opening_changes c where c.user_id=$1 and c.stock_id=$2
      and ($3::uuid is null or(c.created_at,c.id)<(select created_at,id from investment_opening_changes where user_id=$1 and stock_id=$2 and id=$3))
      order by c.created_at desc,c.id desc limit 21`,[req.session.userId,stock.data,cursor.data??null]);
    const changes=result.rows.slice(0,20);
    res.set("Cache-Control","private, no-store").json({changes,nextCursor:result.rows.length>20?changes.at(-1)!.id:null});
  });
  router.patch("/positions/:stockId/opening",requireOrigin,async(req,res)=>{
    const parsed=openingBalanceSchema.safeParse(req.body);
    if(!z.uuid().safeParse(req.params.stockId).success||!parsed.success){res.status(400).json({error:"期初信息无效，正持仓请填写收盘日期，并填写变更原因"});return;}
    const userId=req.session.userId!;const stockId=String(req.params.stockId);const input=parsed.data;
    const hash=createHash("sha256").update(JSON.stringify({stockId,...input})).digest("hex");
    const client=await pool.connect();
    try{
      await client.query("begin");await lockInvestments(client,userId);
      const duplicate=await client.query("select input_hash,new_value from investment_opening_changes where user_id=$1 and request_id=$2",[userId,input.requestId]);
      if(duplicate.rowCount){await client.query("rollback");res.status(duplicate.rows[0].input_hash===hash?200:409).json(duplicate.rows[0].input_hash===hash?{opening:duplicate.rows[0].new_value,duplicate:true}:{error:"请求编号已用于其他期初变更"});return;}
      const rejected=await readInvestmentRejection(client,userId,"opening",input.requestId);
      if(rejected){await client.query("rollback");res.status(409).json({...rejected,writeResult:"rejected"});return;}
      const previous=await openingBalanceView(client,userId,stockId);
      if(!previous)throw new RangeError("股票不在你的自选或持仓记录中");
      if(previous.revision!==input.revision){
        const rejection={error:"期初已被其他操作修改，请重新读取后核对",code:"opening_revision_conflict"};
        await recordInvestmentRejection(client,userId,"opening",input.requestId,rejection);
        await client.query("commit");
        res.status(409).json({...rejection,writeResult:"rejected"});return;
      }
      await ensureAccount(client,userId,stockId);
      if(input.openingAsOf){
        const earlier=await client.query("select 1 from investment_entries where user_id=$1 and stock_id=$2 and voided_at is null and occurred_on<=$3::date limit 1",[userId,stockId,input.openingAsOf]);
        if(earlier.rowCount)throw new RangeError("期初日期不能包含已有有效流水，请选择更早的收盘日期，或先核对重复的历史记录");
      }
      await client.query(`update investment_accounts set opening_shares=$3,opening_average_cost=$4,opening_as_of=$5,
        target_amount=case when $7::boolean then $6 else target_amount end,opening_revision=opening_revision+1 where user_id=$1 and stock_id=$2`,
        [userId,stockId,input.shares,input.averageCost,input.openingAsOf,input.targetAmount??null,input.targetAmount!==undefined]);
      const balance=await recalculatePosition(client,userId,stockId);
      const opening=await openingBalanceView(client,userId,stockId);
      await client.query(`insert into investment_opening_changes(user_id,stock_id,request_id,input_hash,previous_value,new_value,reason)
        values($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,[userId,stockId,input.requestId,hash,JSON.stringify(previous),JSON.stringify(opening),input.reason]);
      await client.query("commit");res.json({opening,balance});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.post("/entries",requireOrigin,async(req,res)=>{
    const parsed=investmentEntrySchema.safeParse(req.body);
    if(!parsed.success){res.status(400).json({error:"记录无效，请检查日期、股数、价格和金额"});return;}
    const data=parsed.data;const userId=req.session.userId!;const client=await pool.connect();
    try{
      await client.query("begin");await lockInvestments(client,userId);
      const duplicate=await client.query("select *,occurred_on::text as day from investment_entries where user_id=$1 and request_id=$2",[userId,data.requestId]);
      if(duplicate.rowCount){
        const old=duplicate.rows[0];
        const same=sameEntry(old,data);
        await client.query("rollback");res.status(same?200:409).json(same?{id:old.id,duplicate:true}:{error:"请求编号已用于其他记录，请刷新后重试"});return;
      }
      let rejection = await readInvestmentRejection(client, userId, "entry", data.requestId);
      if (!rejection) {
        await assertEntryAfterOpening(client, userId, data.stockId, data.occurredOn);
        rejection = await checkEntryAssociation(client, userId, data);
      }
      if (rejection) {
        await client.query("commit");
        res.status(409).json({ ...rejection, writeResult: "rejected" });
        return;
      }
      await ensureAccount(client,userId,data.stockId);
      const saved=await client.query(`insert into investment_entries(user_id,stock_id,request_id,kind,occurred_on,shares,price,fee,amount,note,alert_id)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,[userId,data.stockId,data.requestId,data.kind,data.occurredOn,data.shares??null,data.price??null,data.fee,data.amount??null,data.note??null,data.alertId??null]);
      const balance=await recalculatePosition(client,userId,data.stockId);
      if(data.alertId)await client.query("update alert_history set resolution='executed',resolved_at=now() where id=$1 and user_id=$2 and stock_id=$3",[data.alertId,userId,data.stockId]);
      await client.query("commit");res.status(201).json({id:saved.rows[0].id,balance});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.post("/entries/:id/correct",requireOrigin,async(req,res)=>{
    const parsed=z.object({entry:investmentEntrySchema,reason:z.string().trim().min(1).max(500)}).strict().safeParse(req.body);
    if(!z.uuid().safeParse(req.params.id).success||!parsed.success){res.status(400).json({error:"更正记录无效，请填写原因和完整成交信息"});return;}
    const {entry:data,reason}=parsed.data;const userId=req.session.userId!;const client=await pool.connect();
    try{
      await client.query("begin");await lockInvestments(client,userId);
      const duplicate=await client.query("select *,occurred_on::text as day from investment_entries where user_id=$1 and request_id=$2",[userId,data.requestId]);
      if(duplicate.rowCount){const same=duplicate.rows[0].replaces_entry_id===req.params.id&&sameEntry(duplicate.rows[0],data);await client.query("rollback");res.status(same?200:409).json(same?{id:duplicate.rows[0].id,duplicate:true}:{error:"请求编号已使用"});return;}
      const priorRejection = await readInvestmentRejection(client, userId, "entry", data.requestId);
      if (priorRejection) {
        await client.query("rollback");
        res.status(409).json({ ...priorRejection, writeResult: "rejected" });
        return;
      }
      const old=await client.query("select *,occurred_on::text as day from investment_entries where id=$1 and user_id=$2 for update",[req.params.id,userId]);
      if(!old.rowCount){await client.query("rollback");res.status(404).json({error:"原始记录不存在"});return;}
      if(old.rows[0].voided_at)throw new RangeError("原记录已作废或已更正，请刷新后查看");
      if(old.rows[0].stock_id!==data.stockId)throw new RangeError("更正时股票不可变更，请作废后另行记录");
      if (data.kind === "dividend") {
        const recordDate = await linkedReceiptRecordDate(client, userId, data.stockId, old.rows[0].id);
        if (recordDate && data.occurredOn < recordDate) {
          const rejection = {
            code: "receipt_before_record_date",
            error: `实际到账日期不能早于该分红的股权登记日 ${recordDate}`,
          };
          await recordInvestmentRejection(client, userId, "entry", data.requestId, rejection);
          await client.query("commit");
          res.status(409).json({ ...rejection, writeResult: "rejected" });
          return;
        }
      }
      await assertEntryAfterOpening(client,userId,data.stockId,data.occurredOn);
      const rejection = await checkEntryAssociation(client, userId, data, old.rows[0]);
      if (rejection) {
        await client.query("commit");
        res.status(409).json({ ...rejection, writeResult: "rejected" });
        return;
      }
      await client.query("update investment_entries set voided_at=now(),void_reason=$3 where id=$1 and user_id=$2",[req.params.id,userId,`更正：${reason}`]);
      const saved=await client.query(`insert into investment_entries(user_id,stock_id,request_id,kind,occurred_on,shares,price,fee,amount,note,alert_id,replaces_entry_id,sequence_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,[userId,data.stockId,data.requestId,data.kind,data.occurredOn,data.shares??null,data.price??null,data.fee,data.amount??null,data.note??null,data.alertId??null,req.params.id,old.rows[0].sequence_at]);
      const balance=await recalculatePosition(client,userId,data.stockId);
      if(data.alertId)await client.query("update alert_history set resolution='executed',resolved_at=now() where id=$1 and user_id=$2 and stock_id=$3",[data.alertId,userId,data.stockId]);
      await client.query("commit");res.status(201).json({id:saved.rows[0].id,balance});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.post("/entries/:id/void",requireOrigin,async(req,res)=>{
    const parsed=z.object({reason:z.string().trim().min(1).max(500)}).strict().safeParse(req.body);
    if(!z.uuid().safeParse(req.params.id).success||!parsed.success){res.status(400).json({error:"请填写作废原因"});return;}
    const userId=req.session.userId!;const client=await pool.connect();
    try{
      await client.query("begin");await lockInvestments(client,userId);
      const record=await client.query("select stock_id,voided_at from investment_entries where id=$1 and user_id=$2 for update",[req.params.id,userId]);
      if(!record.rowCount){await client.query("rollback");res.status(404).json({error:"记录不存在"});return;}
      if(!record.rows[0].voided_at)await client.query("update investment_entries set voided_at=now(),void_reason=$3 where id=$1 and user_id=$2",[req.params.id,userId,parsed.data.reason]);
      const balance=await recalculatePosition(client,userId,record.rows[0].stock_id);
      await client.query("commit");res.json({voided:true,balance});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.post("/positions/:stockId/archive",requireOrigin,async(req,res)=>{
    const parsed=z.object({archived:z.boolean()}).strict().safeParse(req.body);
    if(!z.uuid().safeParse(req.params.stockId).success||!parsed.success){res.status(400).json({error:"归档信息无效"});return;}
    const client=await pool.connect();
    try{await client.query("begin");await lockInvestments(client,req.session.userId!);await ensureAccount(client,req.session.userId!,String(req.params.stockId));
      await client.query("update investment_accounts set archived=$3 where user_id=$1 and stock_id=$2",[req.session.userId,req.params.stockId,parsed.data.archived]);
      await client.query("commit");res.json({archived:parsed.data.archived});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(404).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.post("/import/preview",requireOrigin,async(req,res)=>{
    const parsed=importPositionsSchema.safeParse(req.body);if(!parsed.success){res.status(400).json({error:"CSV内容无效或过大"});return;}
    try{res.json(await previewImport(pool,req.session.userId!,parsed.data.csv));}catch(error){if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}
  });
  router.post("/import/commit",requireOrigin,async(req,res)=>{
    const parsed=importPositionsSchema.safeParse(req.body);if(!parsed.success||!parsed.data.requestId){res.status(400).json({error:"导入请求无效"});return;}
    const userId=req.session.userId!;const client=await pool.connect();const hash=createHash("sha256").update(parsed.data.csv.trim()).digest("hex");
    try{
      await client.query("begin");await lockInvestments(client,userId);
      const previous=await client.query("select imported,content_hash from investment_imports where user_id=$1 and (request_id=$2 or content_hash=$3)",[userId,parsed.data.requestId,hash]);
      if(previous.rowCount){await client.query("rollback");if(previous.rows[0].content_hash!==hash){res.status(409).json({error:"导入编号已使用"});return;}res.json({imported:previous.rows[0].imported,duplicate:true});return;}
      const preview=await previewImport(client,userId,parsed.data.csv);
      if(!preview.valid){await client.query("rollback");res.status(400).json({error:"导入校验失败，请重新预览并修正",...preview});return;}
      for(const row of preview.rows){
        await ensureAccount(client,userId,row.stockId!);
        const previous=await openingBalanceView(client,userId,row.stockId!);
        await client.query("update investment_accounts set opening_shares=$3,opening_average_cost=$4,target_amount=$5,opening_as_of=$6,opening_revision=opening_revision+1 where user_id=$1 and stock_id=$2",[userId,row.stockId,row.shares,row.averageCost,row.targetAmount,row.openingAsOf]);
        await recalculatePosition(client,userId,row.stockId!);
        const opening=await openingBalanceView(client,userId,row.stockId!);
        await client.query(`insert into investment_opening_changes(user_id,stock_id,request_id,input_hash,previous_value,new_value,reason)
          values($1,$2,gen_random_uuid(),$3,$4::jsonb,$5::jsonb,'CSV 期初持仓导入')`,[userId,row.stockId,`${hash}:${row.line}`,JSON.stringify(previous),JSON.stringify(opening)]);
      }
      await client.query("insert into investment_imports(user_id,request_id,content_hash,imported) values($1,$2,$3,$4)",[userId,parsed.data.requestId,hash,preview.rows.length]);
      await client.query("commit");res.json({imported:preview.rows.length});
    }catch(error){await client.query("rollback");if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}finally{client.release();}
  });
  router.get("/export",async(req,res)=>{
    const kind=String(req.query.kind??"positions");const userId=req.session.userId!;let rows:unknown[][];
    if(kind==="positions"){
      // Export exact database decimals; converting through JS numbers would lose round-trip precision.
      const data=await pool.query(`select s.symbol,s.exchange,p.shares::text,p.average_cost::text,p.target_amount::text,
        case when not exists(select 1 from investment_entries e where e.user_id=p.user_id and e.stock_id=p.stock_id and e.voided_at is null)
          then a.opening_as_of::text else null end as opening_as_of
        from positions p join stocks s on s.id=p.stock_id left join investment_accounts a on a.user_id=p.user_id and a.stock_id=p.stock_id
        where p.user_id=$1 and p.shares>0 order by s.symbol`,[userId]);
      rows=[["symbol","exchange","shares","averageCost","targetAmount","openingAsOf"],...data.rows.map(p=>[p.symbol,p.exchange,p.shares,p.average_cost,p.target_amount,p.opening_as_of])];
    }else{
      const queries:Record<string,string>={
        watchlist:`select s.symbol,s.exchange,s.name,coalesce(w.name,'未分组') as group_name,w.color from watchlist_stocks ws join stocks s on s.id=ws.stock_id left join watchlists w on w.id=ws.watchlist_id and w.user_id=ws.user_id where ws.user_id=$1 and ws.enabled order by s.symbol,w.name`,
        levels:`select s.symbol,s.exchange,l.name,l.target_yield,l.target_amount,l.enabled from buy_levels l join stocks s on s.id=l.stock_id where l.user_id=$1 order by s.symbol,l.sort_order`,
        alerts:`select s.symbol,s.exchange,h.triggered_at,h.price,h.dividend_yield,h.resolution,h.resolution_note,h.message from alert_history h join stocks s on s.id=h.stock_id where h.user_id=$1 order by h.triggered_at desc`,
        entries:`select s.symbol,s.exchange,e.kind,e.occurred_on,e.shares,e.price,e.fee,e.amount,e.note,e.alert_id,e.created_at,e.voided_at,e.void_reason from investment_entries e join stocks s on s.id=e.stock_id where e.user_id=$1 order by e.occurred_on,e.created_at`,
        dividends:`select s.symbol,s.exchange,e.kind,e.occurred_on,e.amount,e.note,e.created_at,e.voided_at,e.void_reason from investment_entries e join stocks s on s.id=e.stock_id where e.user_id=$1 and e.kind in('dividend','dividend_tax') order by e.occurred_on,e.created_at`,
      };
      if(!queries[kind]){res.status(400).json({error:"导出类型无效"});return;}
      const data=await pool.query(queries[kind],[userId]);const headers=data.fields.map(field=>field.name);rows=[headers,...data.rows.map(row=>headers.map(key=>row[key] instanceof Date?row[key].toISOString():row[key]))];
    }
    res.set("Cache-Control","private, no-store").set("Content-Type","text/csv; charset=utf-8").set("Content-Disposition",`attachment; filename="dividend-radar-${kind}.csv"`).send(toCsv(rows));
  });
  return router;
}
