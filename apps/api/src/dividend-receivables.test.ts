import { afterAll,beforeAll,describe,it,expect } from "vitest";
import { randomInt,randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { Pool } from "pg";
import { createApp } from "./app.ts";

const url=process.env.TEST_RECEIVABLE_DATABASE_URL;
describe.skipIf(!url)("isolated dividend receivable and receipt workflow",()=>{
  if(url&&!new URL(url).pathname.endsWith("/radar_receivable_test"))throw new Error("Receivable tests require the dedicated radar_receivable_test database");
  const pool=new Pool({connectionString:url});const origin="http://127.0.0.1:3000";
  const users:string[]=[],cookies:string[]=[],stocks:string[]=[];let server:Server,base:string;let stockCode=randomInt(900000,999900);
  const send=(path:string,method="GET",body?:unknown,user=0,requestOrigin=origin)=>fetch(`${base}/api/investments${path}`,{
    method,headers:{origin:requestOrigin,cookie:cookies[user]??"","content-type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  beforeAll(async()=>{
    server=createApp({pool,appOrigin:origin,sessionSecret:"receivable-integration-secret-over-32",secureCookies:false}).listen(0,"127.0.0.1");
    await new Promise<void>(resolve=>server.on("listening",resolve));const address=server.address();
    if(!address||typeof address==="string")throw new Error("missing port");base=`http://127.0.0.1:${address.port}`;
    for(let i=0;i<2;i++){
      const body=JSON.stringify({email:`receipt-${randomUUID()}@example.test`,password:"receipt-password-123"});
      expect((await fetch(`${base}/api/auth/register`,{method:"POST",headers:{origin,"content-type":"application/json"},body})).status).toBe(201);
      const login=await fetch(`${base}/api/auth/login`,{method:"POST",headers:{origin,"content-type":"application/json"},body});
      users.push((await login.json()).user.id);cookies.push(login.headers.get("set-cookie")!.split(";")[0]);
    }
  });
  afterAll(async()=>{
    await pool.query("delete from app_sessions where sess::jsonb->>'userId'=any($1::text[])",[users]);
    await pool.query("delete from profiles where id=any($1::uuid[])",[users]);
    await pool.query("delete from stocks where id=any($1::uuid[])",[stocks]);
    await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
  });
  async function fixture(options:{openingAsOf?:string|null;recordDate?:string|null;perShare?:string;shared?:boolean}={}){
    const stockId=randomUUID();stocks.push(stockId);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','应收测试')",[stockId,String(stockCode++)]);
    for(const userId of options.shared?users:[users[0]]){
      await pool.query("insert into investment_accounts(user_id,stock_id,opening_shares,opening_average_cost,opening_as_of) values($1,$2,100,10,$3)",
        [userId,stockId,options.openingAsOf===undefined?"2026-01-01":options.openingAsOf]);
      await pool.query("insert into positions(user_id,stock_id,shares,average_cost) values($1,$2,100,10)",[userId,stockId]);
    }
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      values($1,$2,'2026-01-10',$3,'2026-01-11','eastmoney','https://example.test/disclosure')`,
      [stockId,options.perShare??"1",options.recordDate===undefined?"2026-01-09":options.recordDate]);
    return stockId;
  }
  async function row(stockId:string,user=0){return (await(await send(`/receivables?stockId=${stockId}`,"GET",undefined,user)).json()).receivables[0];}
  async function ledger(stockId:string,kind:string,date:string,values:Record<string,string>,user=0){
    const response=await send("/entries","POST",{requestId:randomUUID(),stockId,kind,occurredOn:date,...values},user);
    expect(response.status).toBe(201);return (await response.json()).id as string;
  }
  const confirmPath=(stockId:string)=>`/receivables/${stockId}/2026-01-10/confirm`;
  const correctPath=(id:string)=>`/entries/${id}/correct`;
  const correction=(stockId:string,occurredOn:string,values:Record<string,string>={})=>({
    reason:"核对券商到账记录",
    entry:{requestId:randomUUID(),stockId,kind:"dividend",occurredOn,amount:"100",...values},
  });
  it("uses registration close holdings and atomically records one actual receipt, including safe retries",async()=>{
    const stockId=await fixture({shared:true});
    await ledger(stockId,"buy","2026-01-09",{shares:"50",price:"10"});
    await ledger(stockId,"share_adjustment","2026-01-09",{shares:"20",note:"送转股到账"});
    await ledger(stockId,"sell","2026-01-10",{shares:"100",price:"11"});
    const expected=await row(stockId);expect(expected).toMatchObject({eligibleShares:"170.0000",expectedAmount:"170.00",status:"pending",canConfirm:true});
    expect(await row(stockId,1)).toMatchObject({eligibleShares:"100.0000",expectedAmount:"100.00",status:"pending"});
    const body={requestId:randomUUID(),occurredOn:"2026-01-11",amount:"160.50",note:"实际实收"};
    const parallel=await Promise.all([send(confirmPath(stockId),"POST",body),send(confirmPath(stockId),"POST",body)]);
    expect(parallel.map(response=>response.status)).toEqual([200,200]);
    const saved=await parallel[0].json();expect((await parallel[1].json()).id).toBe(saved.id);
    expect((await pool.query("select id from investment_entries where user_id=$1 and stock_id=$2 and kind='dividend'",[users[0],stockId])).rowCount).toBe(1);
    expect(await row(stockId)).toMatchObject({entryId:saved.id,status:"difference",actualAmount:"160.50",difference:"-9.50",canConfirm:false});
    const query=await send(`/receivables/requests/${body.requestId}`);expect(query.headers.get("cache-control")).toContain("no-store");
    expect(await query.json()).toEqual({status:"completed",id:saved.id});
    expect(await(await send(`/receivables/requests/${body.requestId}`,"GET",undefined,1)).json()).toEqual({status:"unknown"});
    expect((await send(confirmPath(stockId),"POST",{...body,amount:"161"})).status).toBe(409);
    expect((await send(confirmPath(stockId),"POST",{...body,requestId:randomUUID()})).status).toBe(409);
    expect(await row(stockId,1)).toMatchObject({entryId:null,canConfirm:true});
  });
  it("links existing receipts, follows corrections, and reopens voided receipts without reviving old requests",async()=>{
    const stockId=await fixture();const id=await ledger(stockId,"dividend","2026-01-11",{amount:"100"});
    expect((await row(stockId)).existingEntries.map((entry:{id:string})=>entry.id)).toContain(id);
    const linked={requestId:randomUUID(),entryId:id};
    expect((await send(confirmPath(stockId),"POST",linked)).status).toBe(200);
    expect(await row(stockId)).toMatchObject({status:"received",entryId:id,actualAmount:"100.00"});
    const corrected=await send(`/entries/${id}/correct`,"POST",{reason:"核对实收",entry:{requestId:randomUUID(),stockId,kind:"dividend",occurredOn:"2026-01-11",amount:"95"}});
    expect(corrected.status).toBe(201);const newer=(await corrected.json()).id;
    expect(await row(stockId)).toMatchObject({status:"difference",entryId:newer,actualAmount:"95.00",canConfirm:false});
    expect((await send(`/entries/${newer}/void`,"POST",{reason:"录入有误"})).status).toBe(200);
    expect(await row(stockId)).toMatchObject({entryId:null,status:"pending",canConfirm:true});
    expect(await(await send(`/receivables/requests/${linked.requestId}`)).json()).toEqual({status:"completed",id});
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"})).status).toBe(200);
    expect(await row(stockId)).toMatchObject({status:"received",actualAmount:"100.00",canConfirm:false});
  });
  it("applies the record date to a linked correction chain and allows the registration day itself",async()=>{
    const stockId=await fixture({shared:true});
    const initialId=await ledger(stockId,"dividend","2026-01-11",{amount:"100"});
    const preLink=await send(correctPath(initialId),"POST",correction(stockId,"2026-01-12"));expect(preLink.status).toBe(201);
    const linkedId=(await preLink.json()).id;
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),entryId:linkedId})).status).toBe(200);
    const invalid=correction(stockId,"2026-01-08",{amount:"90"});
    expect((await send(correctPath(linkedId),"POST",invalid,1)).status).toBe(404);
    expect((await send(correctPath(linkedId),"POST",correction(randomUUID(),"2026-01-08"))).status).toBe(400);
    const rejected=await send(correctPath(linkedId),"POST",invalid);expect(rejected.status).toBe(409);
    const {writeResult,...reason}=await rejected.json();
    expect(writeResult).toBe("rejected");
    expect(reason).toMatchObject({code:"receipt_before_record_date",error:expect.stringContaining("2026-01-09")});
    const beforeOpening=await send(correctPath(linkedId),"POST",correction(stockId,"2025-12-31"));
    expect(beforeOpening.status).toBe(409);
    expect(await beforeOpening.json()).toMatchObject({code:"receipt_before_record_date",writeResult:"rejected"});
    const status=await(await send(`/requests/${invalid.entry.requestId}`)).json();
    expect(status).toEqual({status:"rejected",kind:"entry",rejection:reason});
    expect(await row(stockId)).toMatchObject({entryId:linkedId,occurredOn:"2026-01-12",status:"received",actualAmount:"100.00"});
    const invalidHistory=(await(await send(`/entries?stockId=${stockId}&showVoided=true`)).json()).entries;
    expect(invalidHistory).toMatchObject([{id:linkedId,voidedAt:null},{id:initialId,voidedAt:expect.any(String)}]);

    const otherId=await ledger(stockId,"dividend","2026-01-11",{amount:"100"},1);
    expect((await send(correctPath(otherId),"POST",correction(stockId,"2026-01-08"),1)).status).toBe(201);
    const otherStockId=await fixture();
    const otherStockEntry=await ledger(otherStockId,"dividend","2026-01-11",{amount:"100"});
    expect((await send(correctPath(otherStockEntry),"POST",correction(otherStockId,"2026-01-08"))).status).toBe(201);

    const valid=correction(stockId,"2026-01-09",{amount:"95"});
    const parallel=await Promise.all([send(correctPath(linkedId),"POST",valid),send(correctPath(linkedId),"POST",valid)]);
    expect(parallel.map(response=>response.status).sort()).toEqual([200,201]);
    const [first,second]=await Promise.all(parallel.map(response=>response.json()));
    expect(first.id).toBe(second.id);
    expect(await row(stockId)).toMatchObject({entryId:first.id,occurredOn:"2026-01-09",status:"difference",actualAmount:"95.00",difference:"-5.00"});
    const active=(await(await send(`/entries?stockId=${stockId}`)).json()).entries;
    expect(active).toMatchObject([{id:first.id,amount:95,voidedAt:null}]);
    expect((await send(correctPath(linkedId),"POST",invalid)).status).toBe(409);
  });
  it("uses a revised, unambiguous date and falls back to the confirmed date when source evidence is unavailable",async()=>{
    const stockId=await fixture();
    const confirmed=await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"});
    expect(confirmed.status).toBe(200);
    const initialId=(await confirmed.json()).id;
    await pool.query("update dividend_events set record_date='2026-01-08' where stock_id=$1",[stockId]);
    const first=await send(correctPath(initialId),"POST",correction(stockId,"2026-01-08"));
    expect(first.status).toBe(201);const firstId=(await first.json()).id;
    expect(await row(stockId)).toMatchObject({entryId:firstId,recordDate:"2026-01-08",status:"received",sourceChanged:true});
    expect((await pool.query("select confirmed_record_date::text as date from dividend_receipts where user_id=$1 and stock_id=$2",[users[0],stockId])).rows[0].date).toBe("2026-01-09");

    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,source,source_url)
      values($1,1,'2026-01-10','2026-01-07','another-source','https://example.test/unclear-date')`,[stockId]);
    expect(await row(stockId)).toMatchObject({recordDate:null,entryId:firstId,actualAmount:"100.00",status:"unverified",
      difference:null,reason:expect.stringContaining("2026-01-09")});
    const conflicting=await send(correctPath(firstId),"POST",correction(stockId,"2026-01-08"));
    expect(conflicting.status).toBe(409);expect(await conflicting.json()).toMatchObject({error:expect.stringContaining("2026-01-09")});

    await pool.query("update dividend_events set is_current=false where stock_id=$1",[stockId]);
    const missing=await send(correctPath(firstId),"POST",correction(stockId,"2026-01-08"));
    expect(missing.status).toBe(409);expect(await missing.json()).toMatchObject({error:expect.stringContaining("2026-01-09")});
    await pool.query("update dividend_events set is_current=true,record_date='2026-01-10' where stock_id=$1 and source='eastmoney'",[stockId]);
    const later=await send(correctPath(firstId),"POST",correction(stockId,"2026-01-09"));
    expect(later.status).toBe(409);expect(await later.json()).toMatchObject({error:expect.stringContaining("2026-01-10")});
    const fixed=await send(correctPath(firstId),"POST",correction(stockId,"2026-01-10"));
    expect(fixed.status).toBe(201);
    expect(await row(stockId)).toMatchObject({entryId:(await fixed.json()).id,recordDate:"2026-01-10",occurredOn:"2026-01-10",status:"received"});
  });
  it("keeps legacy pre-registration cash visible and protects a linked family when its type changes back to dividend",async()=>{
    const stockId=await fixture();
    const confirmed=await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"});
    expect(confirmed.status).toBe(200);
    const oldId=(await confirmed.json()).id;
    await pool.query("update investment_entries set occurred_on='2026-01-08' where user_id=$1 and stock_id=$2 and id=$3",[users[0],stockId,oldId]);
    expect(await row(stockId)).toMatchObject({entryId:oldId,occurredOn:"2026-01-08",status:"unverified",actualAmount:"100.00",
      expectedAmount:"100.00",difference:null,reason:expect.stringContaining("实际到账日期早于股权登记日"),canConfirm:false});
    const portfolio=await(await send("/")).json();
    expect(portfolio.positions.find((position:{stockId:string})=>position.stockId===stockId)).toMatchObject({receivedDividends:100,netInvestment:900});
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"})).status).toBe(409);
    expect((await send(correctPath(oldId),"POST",correction(stockId,"2026-01-08",{amount:"95"}))).status).toBe(409);
    const fixed=await send(correctPath(oldId),"POST",correction(stockId,"2026-01-09"));
    expect(fixed.status).toBe(201);const fixedId=(await fixed.json()).id;
    expect(await row(stockId)).toMatchObject({entryId:fixedId,status:"received"});

    const retyped=await send(correctPath(fixedId),"POST",correction(stockId,"2026-01-08",{kind:"dividend_tax",amount:"1",note:"补扣税凭证"}));
    expect(retyped.status).toBe(201);const retypedId=(await retyped.json()).id;
    expect(await row(stockId)).toMatchObject({entryId:null,status:"pending"});
    expect((await send(correctPath(retypedId),"POST",correction(stockId,"2026-01-08"))).status).toBe(409);
    const restored=await send(correctPath(retypedId),"POST",correction(stockId,"2026-01-09"));
    expect(restored.status).toBe(201);
    expect(await row(stockId)).toMatchObject({entryId:(await restored.json()).id,status:"received",occurredOn:"2026-01-09"});
  });
  it("serializes an unlinked correction against concurrent confirmation of that same cash entry",async()=>{
    const stockId=await fixture();
    const initialId=await ledger(stockId,"dividend","2026-01-11",{amount:"100"});
    const [link,edit]=await Promise.all([
      send(confirmPath(stockId),"POST",{requestId:randomUUID(),entryId:initialId}),
      send(correctPath(initialId),"POST",correction(stockId,"2026-01-08")),
    ]);
    if(link.ok){
      expect(edit.status).toBe(409);
      expect(await row(stockId)).toMatchObject({entryId:initialId,occurredOn:"2026-01-11",status:"received"});
    }else{
      expect(link.status).toBe(400);expect(edit.status).toBe(201);
      expect(await row(stockId)).toMatchObject({entryId:null,status:"pending"});
    }
    expect((await(await send(`/entries?stockId=${stockId}&kind=dividend`)).json()).entries).toHaveLength(1);
  });
  it("requires explicit handling of exact cash matches and allows a separate same-day receipt",async()=>{
    const stockId=await fixture();
    const manualId=await ledger(stockId,"dividend","2026-01-11",{amount:"100",note:"券商已入账"});
    const confirm=confirmPath(stockId);
    const input={requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100.0"};
    const denied=await send(confirm,"POST",input);expect(denied.status).toBe(409);
    const {writeResult,...rejection}=await denied.json();
    expect(writeResult).toBe("rejected");
    expect(rejection).toMatchObject({code:"duplicate_dividend_entry",entries:[{id:manualId,occurredOn:input.occurredOn,amount:"100.00",canLink:true}]});
    const statusPath=`/receivables/requests/${input.requestId}`;
    expect(await(await send(statusPath)).json()).toEqual({status:"rejected",rejection});
    expect(await(await send(statusPath,"GET",undefined,1)).json()).toEqual({status:"unknown"});
    expect((await send(confirm,"POST",{requestId:input.requestId,entryId:manualId})).status).toBe(409);
    expect((await send(confirm,"POST",{requestId:randomUUID(),entryId:manualId})).status).toBe(200);
    expect(await row(stockId)).toMatchObject({status:"received",entryId:manualId});

    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      values($1,1,'2026-01-11','2026-01-10','2026-01-11','eastmoney','https://example.test/other-cash')`,[stockId]);
    const separatePath=`/receivables/${stockId}/2026-01-11/confirm`;
    const duplicate=await send(separatePath,"POST",{...input,requestId:randomUUID()});expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({code:"duplicate_dividend_entry",entries:[{id:manualId,canLink:false}]});
    const independent={...input,requestId:randomUUID(),confirmDuplicate:true};
    const created=await send(separatePath,"POST",independent);expect(created.status).toBe(200);
    const receiptId=(await created.json()).id;
    expect(await(await send(separatePath,"POST",independent)).json()).toEqual({id:receiptId,duplicate:true});
    const manualDuplicate=await send("/entries","POST",{...input,requestId:randomUUID(),stockId,kind:"dividend"});
    expect(manualDuplicate.status).toBe(409);
    expect(await manualDuplicate.json()).toMatchObject({code:"duplicate_dividend_entry",entries:[{id:receiptId},{id:manualId}]});
    const portfolio=await(await send("/")).json();
    expect(portfolio.positions.find((position:{stockId:string})=>position.stockId===stockId)).toMatchObject({receivedDividends:200,netInvestment:800});
  });
  it("serializes a manual receipt and an exact receivable confirmation with different request IDs",async()=>{
    const stockId=await fixture();
    const confirm=confirmPath(stockId);
    const input={requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"};
    const manual={...input,requestId:randomUUID(),stockId,kind:"dividend"};
    const responses=await Promise.all([send(confirm,"POST",input),send("/entries","POST",manual)]);
    expect(responses.filter(response=>response.ok)).toHaveLength(1);
    const index=responses.findIndex(response=>response.status===409);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(await responses[index].json()).toMatchObject({code:"duplicate_dividend_entry",writeResult:"rejected"});
    const entries=(await(await send(`/entries?stockId=${stockId}&kind=dividend`)).json()).entries;
    expect(entries).toHaveLength(1);
    const originalId=entries[0].id as string;
    const anotherId=await ledger(stockId,"dividend","2026-01-12",{amount:"100"});
    const edit=await send(`/entries/${anotherId}/correct`,"POST",{entry:{...manual,requestId:randomUUID()},reason:"核对实收日期"});
    expect(edit.status).toBe(409);
    expect(await edit.json()).toMatchObject({code:"duplicate_dividend_entry",entries:[{id:originalId}]});
    expect((await(await send(`/entries?stockId=${stockId}&kind=dividend`)).json()).entries).toMatchObject([{id:anotherId},{id:originalId}]);
    expect((await send(`/entries/${originalId}/void`,"POST",{reason:"原到账登记有误"})).status).toBe(200);
    expect((index===0?await send(confirm,"POST",input):await send("/entries","POST",manual)).status).toBe(409);
    const independent={...manual,requestId:randomUUID(),occurredOn:"2026-01-12",confirmDuplicate:true};
    const independentSaved=await send("/entries","POST",independent);expect(independentSaved.status).toBe(201);
    expect(await(await send("/entries","POST",independent)).json()).toEqual({id:(await independentSaved.json()).id,duplicate:true});
  });
  it("keeps one economic event through source revisions and preserves received history if the source drops it",async()=>{
    const stockId=await fixture();
    const saved=await(await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"})).json();
    await pool.query("update dividend_events set is_current=false where stock_id=$1",[stockId]);
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      values($1,2,'2026-01-10','2026-01-09','2026-01-11','eastmoney','https://example.test/corrected')`,[stockId]);
    const page=await(await send(`/receivables?stockId=${stockId}`)).json();expect(page.receivables).toHaveLength(1);
    expect(page.receivables[0]).toMatchObject({entryId:saved.id,status:"difference",expectedAmount:"200.00",actualAmount:"100.00",sourceChanged:true});
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"})).status).toBe(409);
    await pool.query("update dividend_events set is_current=false where stock_id=$1",[stockId]);
    expect(await row(stockId)).toMatchObject({entryId:saved.id,status:"unverified",expectedAmount:null,actualAmount:"100.00",canConfirm:false});
  });
  it("never guesses unknown opening, missing/conflicting/future registration dates, and validates account access",async()=>{
    for(const options of [{openingAsOf:null},{recordDate:null},{openingAsOf:"2026-01-10"},{recordDate:"2099-01-01"}]){
      const stockId=await fixture(options);expect(await row(stockId)).toMatchObject({status:"unverified",expectedAmount:null,canConfirm:false});
      expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"})).status).toBe(400);
    }
    const stockId=await fixture();
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2099-01-11",amount:"100"})).status).toBe(400);
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-08",amount:"100"})).status).toBe(400);
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"},1)).status).toBe(400);
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"100"},0,"https://invalid.test")).status).toBe(403);
    expect((await send("/receivables","GET",undefined,9)).status).toBe(401);
    await pool.query("insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,source,source_url) values($1,0.5,'2026-01-10','2026-01-08','eastmoney','https://example.test/conflict')",[stockId]);
    expect(await row(stockId)).toMatchObject({status:"unverified",recordDate:null,expectedAmount:null});
  });
  it("does not assign a corrected receipt family to a second event and isolates foreign entry links",async()=>{
    const stockId=await fixture({shared:true});const id=await ledger(stockId,"dividend","2026-01-12",{amount:"100"});
    await send(confirmPath(stockId),"POST",{requestId:randomUUID(),entryId:id});
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      values($1,0.5,'2026-01-11','2026-01-10','2026-01-12','eastmoney','https://example.test/another')`,[stockId]);
    const corrected=await(await send(`/entries/${id}/correct`,"POST",{reason:"核对到账",entry:{requestId:randomUUID(),stockId,kind:"dividend",occurredOn:"2026-01-12",amount:"100"}})).json();
    const nextPath=`/receivables/${stockId}/2026-01-11/confirm`;
    expect((await send(nextPath,"POST",{requestId:randomUUID(),entryId:corrected.id})).status).toBe(409);
    expect((await send(nextPath,"POST",{requestId:randomUUID(),entryId:corrected.id},1)).status).toBe(400);
    const second=(await(await send(`/receivables?stockId=${stockId}`)).json()).receivables.find((entry:{exDividendDate:string})=>entry.exDividendDate==="2026-01-11");
    expect(second.existingEntries).toEqual([]);
  });
  it("never adds conflicting same-day amounts from multiple sources or uncleared versions",async()=>{
    const stockId=await fixture();
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      values($1,2,'2026-01-10','2026-01-09','2026-01-11','another-source','https://example.test/conflicting-amount')`,[stockId]);
    expect(await row(stockId)).toMatchObject({status:"unverified",expectedAmount:null,canConfirm:false,reason:expect.stringContaining("候选金额")});
    expect((await send(confirmPath(stockId),"POST",{requestId:randomUUID(),occurredOn:"2026-01-11",amount:"300"})).status).toBe(400);
    await pool.query("update dividend_events set per_share=1 where stock_id=$1 and source='another-source'",[stockId]);
    expect(await row(stockId)).toMatchObject({expectedAmount:"100.00",status:"pending"});
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,source,source_url)
      values($1,3,'2026-01-10','2026-01-09','eastmoney','https://example.test/uncleared-version')`,[stockId]);
    expect(await row(stockId)).toMatchObject({expectedAmount:null,status:"unverified",canConfirm:false});
  });
  it("paginates stable event keys and rejects invalid or foreign cursor positions",async()=>{
    const stockId=await fixture();
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,record_date,payment_date,source,source_url)
      select $1,1,'2026-02-01'::date+i,'2026-01-31'::date+i,'2026-02-02'::date+i,'eastmoney','https://example.test/paged'
      from generate_series(0,23) i`,[stockId]);
    const ids:string[]=[];let cursor:string|null=null;
    do{
      const response=await send(`/receivables?stockId=${stockId}${cursor?`&cursor=${cursor}`:""}`);expect(response.status).toBe(200);
      const page=await response.json();expect(page.receivables.length).toBeLessThanOrEqual(20);
      ids.push(...page.receivables.map((item:{exDividendDate:string})=>item.exDividendDate));cursor=page.nextCursor;
    }while(cursor);
    expect(ids).toHaveLength(25);expect(new Set(ids).size).toBe(25);
    expect((await send(`/receivables?cursor=2026-02-01_${stockId}`,"GET",undefined,1)).status).toBe(400);
    expect((await send("/receivables?status=invalid")).status).toBe(400);
    expect((await send("/receivables?cursor=bad")).status).toBe(400);
  });
});
