import {afterAll,beforeAll,describe,expect,it,vi} from "vitest";
import {randomUUID} from "node:crypto";
import type {Server} from "node:http";
import {Pool} from "pg";
import {FallbackQuoteProvider} from "@dividend-radar/core/providers/quote";
import {createApp} from "./app.ts";

const url=process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("dated openings and audited ledger adjustments",()=>{
 const pool=new Pool({connectionString:url});const origin="http://127.0.0.1:3000";
 const emails=[0,1].map(()=>`opening-${randomUUID()}@example.test`);const users:string[]=[],cookies:string[]=[];
 let base:string,server:Server,stockId:string;
 const send=(path:string,method="GET",body?:unknown,user=0)=>fetch(`${base}${path}`,{method,headers:{origin,cookie:cookies[user]??"","content-type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const add=async(symbol:string)=>(await(await send("/api/watchlists/stocks","POST",{symbol})).json()).stock.id as string;
 const opening=(id=stockId)=>`/api/investments/positions/${id}/opening`;
 const initial=(revision=0)=>({requestId:randomUUID(),revision,shares:"100",averageCost:"10",openingAsOf:"2026-01-01",targetAmount:null,reason:"根据券商期初对账确认"});
 const entry=(kind:string,occurredOn:string,values:Record<string,string>,id=stockId)=>({requestId:randomUUID(),stockId:id,kind,occurredOn,...values});
 beforeAll(async()=>{
  vi.spyOn(FallbackQuoteProvider.prototype,"getQuote").mockImplementation(async symbol=>({symbol,name:"期初测试",price:10,source:"tencent",timestamp:new Date().toISOString()}));
  server=await new Promise<Server>(resolve=>{const s=createApp({pool,appOrigin:origin,sessionSecret:"opening-ledger-isolated-test-secret-32-plus",secureCookies:false}).listen(0,"127.0.0.1",()=>resolve(s));});
  const address=server.address();if(!address||typeof address==="string")throw new Error("No port");base=`http://127.0.0.1:${address.port}`;
  for(const email of emails){const credentials={email,password:"opening-ledger-test-123"};expect((await send("/api/auth/register","POST",credentials,2)).status).toBe(201);const login=await send("/api/auth/login","POST",credentials,2);cookies.push(login.headers.get("set-cookie")!.split(";")[0]);users.push((await login.json()).user.id);}
  stockId=await add("600016.SH");
 });
 afterAll(async()=>{vi.restoreAllMocks();await pool.query("delete from app_sessions where sess::jsonb->>'userId'=any($1::text[])",[users]);await pool.query("delete from profiles where id=any($1::uuid[])",[users]);await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();});
 it("sets an end-of-day opening with audit, ownership, optimistic revision and request reconciliation",async()=>{
  expect((await send(opening(),"GET",undefined,1)).status).toBe(404);
  const input=initial();expect((await send(opening(),"PATCH",input,1)).status).toBe(400);
  const saved=await send(opening(),"PATCH",input);expect(saved.status).toBe(200);
  expect((await saved.json()).opening).toMatchObject({shares:100,averageCost:10,openingAsOf:"2026-01-01",revision:1,needsDateVerification:false,sharesExact:"100.0000"});
  const duplicate=await send(opening(),"PATCH",input);expect(duplicate.status).toBe(200);expect((await duplicate.json()).duplicate).toBe(true);
  expect((await send(opening(),"PATCH",{...input,shares:"200"})).status).toBe(409);
  expect((await send(opening(),"PATCH",initial())).status).toBe(409);
  expect((await(await send(`/api/investments/requests/${input.requestId}?kind=opening`)).json()).status).toBe("completed");
  expect((await(await send(`/api/investments/requests/${input.requestId}?kind=opening`,"GET",undefined,1)).json()).status).toBe("unknown");
  expect((await pool.query("select count(*)::int as n from investment_opening_changes where user_id=$1 and request_id=$2",[users[0],input.requestId])).rows[0].n).toBe(1);
  const history=await(await send(`${opening()}/history`)).json();
  expect(history.changes[0]).toMatchObject({reason:input.reason,opening:{sharesExact:"100.0000",openingAsOf:"2026-01-01"}});
  expect((await(await send(`${opening()}/history`,"GET",undefined,1)).json()).changes).toEqual([]);
 });
 it("rejects records on or before the opening and replays stock actions and actual later dividend tax",async()=>{
  expect((await send("/api/investments/entries","POST",entry("buy","2026-01-01",{shares:"100",price:"12"}))).status).toBe(400);
  expect((await send("/api/investments/entries","POST",entry("buy","2025-12-31",{shares:"100",price:"12"}))).status).toBe(400);
  expect((await send("/api/investments/entries","POST",entry("buy","2026-01-02",{shares:"100",price:"12"}))).status).toBe(201);
  const adjustment=entry("share_adjustment","2026-01-03",{shares:"20",note:"十送一股及转增到账"});
  const adjusted=await send("/api/investments/entries","POST",adjustment);expect(adjusted.status).toBe(201);const adjustmentId=(await adjusted.json()).id;
  expect((await send("/api/investments/entries","POST",adjustment)).status).toBe(200);
  expect((await send("/api/investments/entries","POST",entry("sell","2026-01-04",{shares:"20",price:"12"}))).status).toBe(201);
  expect((await send("/api/investments/entries","POST",entry("dividend","2026-01-05",{amount:"100"}))).status).toBe(201);
  expect((await send("/api/investments/entries","POST",entry("dividend_tax","2026-01-06",{amount:"10",note:"券商实际补扣红利税"}))).status).toBe(201);
  const snapshot=await(await send("/api/investments")).json();const position=snapshot.positions.find((p:{stockId:string})=>p.stockId===stockId);
  expect(position).toMatchObject({shares:200,averageCost:10,sellAdjustedCost:9.8,netInvestment:1870,receivedDividends:90,grossReceivedDividends:100,dividendTax:10});
  expect((await(await send(`/api/investments/entries?kind=share_adjustment&stockId=${stockId}`)).json()).entries).toHaveLength(1);
  const corrected={entry:{...adjustment,requestId:randomUUID(),shares:"50"},reason:"核对实际转增股数"};
  expect((await send(`/api/investments/entries/${adjustmentId}/correct`,"POST",corrected)).status).toBe(201);
  expect((await(await send("/api/investments")).json()).positions.find((p:{stockId:string})=>p.stockId===stockId).shares).toBe(230);
  expect((await send(opening(),"PATCH",{...initial(1),openingAsOf:"2026-01-03"})).status).toBe(400);
  expect((await(await send(opening())).json()).opening.revision).toBe(1);
  expect((await send("/api/investments/entries","POST",entry("share_adjustment","2026-01-07",{shares:"5"}))).status).toBe(400);
 });
 it("rolls back an opening edit that would make existing sales oversell, and serializes concurrent revisions",async()=>{
  const other=await add("600017.SH");expect((await send(opening(other),"PATCH",initial())).status).toBe(200);
  expect((await send("/api/investments/entries","POST",entry("sell","2026-01-02",{shares:"100",price:"11"},other))).status).toBe(201);
  expect((await send(opening(other),"PATCH",{...initial(1),shares:"50"})).status).toBe(400);
  expect((await(await send(opening(other))).json()).opening).toMatchObject({shares:100,revision:1});
  const results=await Promise.all([send(opening(other),"PATCH",{...initial(1),shares:"101"}),send(opening(other),"PATCH",{...initial(1),shares:"102"})]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 });
 it("can reconcile a rejected opening and never applies that request later",async()=>{
  const stock=await add("600020.SH");
  const earlierRequest=initial(1);
  const path=`/api/investments/requests/${earlierRequest.requestId}?kind=opening`;
  expect((await(await send(path)).json()).status).toBe("unknown");
  const rejected=await send(opening(stock),"PATCH",earlierRequest);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({code:"opening_revision_conflict",writeResult:"rejected"});
  expect(await(await send(path)).json()).toMatchObject({status:"rejected",rejection:{code:"opening_revision_conflict"}});
  expect((await(await send(path,"GET",undefined,1)).json()).status).toBe("unknown");
  expect((await send(opening(stock),"PATCH",initial())).status).toBe(200);
  // The revision now matches, but a delayed copy of the rejected write cannot commit.
  expect((await send(opening(stock),"PATCH",earlierRequest)).status).toBe(409);
  expect((await(await send(opening(stock))).json()).opening.revision).toBe(1);
  expect((await send(opening(stock),"PATCH",initial(1))).status).toBe(200);
 });
 it("keeps legacy unknown dates visible and supports optional dated CSV openings",async()=>{
  const legacy=await add("600018.SH");
  const old=await send(`/api/portfolio/stocks/${legacy}/position`,"PUT",{shares:"50",averageCost:"9",targetAmount:null});expect(old.status).toBe(200);
  expect((await old.json()).position).toMatchObject({openingAsOf:null,needsDateVerification:true});
  expect((await send(`/api/portfolio/stocks/${legacy}/position`,"PUT",{shares:"60",averageCost:"9",targetAmount:null,revision:0})).status).toBe(409);
  expect((await(await send(opening(legacy))).json()).opening.shares).toBe(50);
  expect((await send("/api/investments/entries","POST",entry("buy","2026-01-02",{shares:"1",price:"9"},legacy))).status).toBe(201);
  const legacyOpening=(await(await send(opening(legacy))).json()).opening;
  expect(legacyOpening.needsDateVerification).toBe(true);
  expect((await send(opening(legacy),"PATCH",{...initial(legacyOpening.revision),shares:"50",averageCost:"9"})).status).toBe(200);
  const imported=await add("600019.SH");const csv="symbol,exchange,shares,averageCost,targetAmount,openingAsOf\n600019,SH,100,10,,2026-01-01\n";
  expect((await(await send("/api/investments/import/preview","POST",{csv})).json()).valid).toBe(true);
  expect((await send("/api/investments/import/commit","POST",{csv,requestId:randomUUID()})).status).toBe(200);
  expect((await(await send(opening(imported))).json()).opening).toMatchObject({openingAsOf:"2026-01-01",needsDateVerification:false});
 });
});
