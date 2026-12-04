import {afterAll,beforeAll,describe,expect,it} from "vitest";
import type {Server} from "node:http";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {createApp} from "./app.ts";

const databaseUrl=process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("watchlist removal and recovery",()=>{
  const pool=new Pool({connectionString:databaseUrl});
  const origin="http://127.0.0.1:3000";
  const users:string[]=[],cookies:string[]=[],stockIds:string[]=[];
  let server:Server,baseUrl:string,counter=0;
  const send=(path:string,method="GET",body?:unknown,cookie=cookies[0],requestOrigin=origin)=>fetch(`${baseUrl}/api${path}`,{
    method,headers:{"content-type":"application/json",origin:requestOrigin,...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  beforeAll(async()=>{
    const app=createApp({pool,appOrigin:origin,sessionSecret:"watchlist-recovery-test-secret-more-than-32-bytes",secureCookies:false});
    server=await new Promise<Server>(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
    const address=server.address();if(!address||typeof address==="string")throw new Error("No port");baseUrl=`http://127.0.0.1:${address.port}`;
    for(let i=0;i<2;i++){
      const email=`watchlist-${randomUUID()}@example.test`,password="watchlist-password-123";
      expect((await send("/auth/register","POST",{email,password},"")).status).toBe(201);
      const login=await send("/auth/login","POST",{email,password},"");users.push((await login.json()).user.id);cookies.push(login.headers.get("set-cookie")!.split(";")[0]);
    }
  });
  afterAll(async()=>{
    await pool.query("delete from app_sessions where sess::jsonb->>'userId'=any($1::text[])",[users]);
    await pool.query("delete from profiles where id=any($1::uuid[])",[users]);
    await pool.query("delete from stocks where id=any($1::uuid[])",[stockIds]);
    await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
  });
  async function fixture(){
    const n=++counter,stockId=randomUUID(),groupId=randomUUID(),otherGroup=randomUUID();stockIds.push(stockId);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','移除测试')",[stockId,String(699000+n)]);
    await pool.query("insert into watchlists(id,user_id,name,color) values($1,$2,$3,'#abcabc'),($4,$2,$5,'#fedcba')",[groupId,users[0],`分类${n}`,otherGroup,`其他${n}`]);
    await pool.query("insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,$3)",[users[0],stockId,groupId]);
    await pool.query("insert into dividend_profiles(user_id,stock_id) values($1,$2)",[users[0],stockId]);
    const levels=await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount,enabled) values($1,$2,'启用',0.05,1000,true),($1,$2,'暂停',0.06,1000,false) returning id,enabled",[users[0],stockId]);
    await pool.query("insert into investment_accounts(user_id,stock_id,opening_shares,opening_average_cost) values($1,$2,300,10)",[users[0],stockId]);
    await pool.query("insert into positions(user_id,stock_id,shares,average_cost) values($1,$2,300,10)",[users[0],stockId]);
    return {stockId,groupId,otherGroup,levels:levels.rows};
  }
  const groupsPath=(stockId:string,groupId:string)=>`/watchlists/stocks/${stockId}/groups/${groupId}`;
  const undoPath=(token:string)=>`/watchlists/actions/${token}/undo`;
  it("removes the final group, retains monitoring and holdings, exports ungrouped stocks, and supports one-use user-scoped undo",async()=>{
    const f=await fixture();
    expect((await send(groupsPath(f.stockId,f.groupId),"DELETE",undefined,cookies[1])).status).toBe(404);
    const removed=await send(groupsPath(f.stockId,f.groupId),"DELETE");expect(removed.status).toBe(200);const {undo}=await removed.json();
    expect(Date.parse(undo.expiresAt)).toBeGreaterThan(Date.now());
    const dashboard=await(await send("/dashboard")).json();expect(dashboard.stocks.find((s:{id:string})=>s.id===f.stockId)).toMatchObject({group:"未分组",groupIds:[],position:{shares:300}});
    expect((await send("/investments/export?kind=watchlist")).status).toBe(200);
    expect(await(await send("/investments/export?kind=watchlist")).text()).toContain('"未分组"');
    expect((await pool.query("select enabled from buy_levels where stock_id=$1 order by name",[f.stockId])).rows.map(r=>r.enabled).sort()).toEqual([false,true]);
    expect((await send(undoPath(undo.token),"POST",{},cookies[1])).status).toBe(404);
    expect((await send(undoPath(undo.token),"POST",{},cookies[0],"https://invalid.test")).status).toBe(403);
    expect((await send(undoPath(undo.token),"POST",{})).status).toBe(200);
    expect((await send(undoPath(undo.token),"POST",{})).status).toBe(404);
    expect((await pool.query("select watchlist_id from watchlist_stocks where user_id=$1 and stock_id=$2",[users[0],f.stockId])).rows).toEqual([{watchlist_id:f.groupId}]);
  });
  it("unfollows without destroying ledger data, skips pending retries, restores plan states on undo and leaves sent history intact",async()=>{
    const f=await fixture();
    const trade=await send("/investments/entries","POST",{requestId:randomUUID(),stockId:f.stockId,kind:"dividend",occurredOn:"2026-01-01",amount:"30"});expect(trade.status).toBe(201);
    const history=await pool.query("insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source) values($1,$2,$3,10,0.05,0.5,'买入提醒','tencent') returning id",[users[0],f.stockId,f.levels.find(l=>l.enabled).id]);
    for(const status of ["pending","failed","sent"])await pool.query("insert into notification_deliveries(user_id,alert_history_id,channel,target,payload,status) values($1,$2,'bark',$3,'{}',$4)",[users[0],history.rows[0].id,status,status]);
    const removed=await send(`/watchlists/stocks/${f.stockId}`,"DELETE");expect(removed.status).toBe(200);const {undo}=await removed.json();
    const view=await(await send("/investments")).json();expect(view.positions.find((p:{stockId:string})=>p.stockId===f.stockId)).toMatchObject({shares:300,watched:false,receivedDividends:30,dilutedCost:9.9});
    expect(view.entries.some((e:{stockId:string})=>e.stockId===f.stockId)).toBe(true);
    expect((await pool.query("select status from notification_deliveries where alert_history_id=$1 order by target",[history.rows[0].id])).rows.map(r=>r.status)).toEqual(["skipped","skipped","sent"]);
    expect((await pool.query("select enabled from buy_levels where stock_id=$1",[f.stockId])).rows.every(r=>!r.enabled)).toBe(true);
    expect((await send(undoPath(undo.token),"POST",{})).status).toBe(200);
    expect((await pool.query("select id,enabled from buy_levels where stock_id=$1 order by id",[f.stockId])).rows).toEqual([...f.levels].sort((a,b)=>a.id.localeCompare(b.id)));
    expect((await pool.query("select status from notification_deliveries where alert_history_id=$1 and target='pending'",[history.rows[0].id])).rows[0].status).toBe("skipped");
  });
  it("re-follows only the chosen group without restarting paused plans and cannot adopt another user's stock",async()=>{
    const f=await fixture();
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.groupId},cookies[1])).status).toBe(404);
    const removed=await(await send(`/watchlists/stocks/${f.stockId}`,"DELETE")).json();
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.otherGroup})).status).toBe(200);
    expect((await pool.query("select watchlist_id from watchlist_stocks where user_id=$1 and stock_id=$2",[users[0],f.stockId])).rows).toEqual([{watchlist_id:f.otherGroup}]);
    expect((await pool.query("select enabled from buy_levels where stock_id=$1",[f.stockId])).rows.every(r=>!r.enabled)).toBe(true);
    expect((await send(undoPath(removed.undo.token),"POST",{})).status).toBe(409);
  });
  it("supports ungrouped follows and joining a group without creating duplicate ungrouped rows",async()=>{
    const f=await fixture();await send(`/watchlists/stocks/${f.stockId}`,"DELETE");
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{})).status).toBe(200);
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{})).status).toBe(200);
    expect((await pool.query("select watchlist_id from watchlist_stocks where stock_id=$1",[f.stockId])).rows).toEqual([{watchlist_id:null}]);
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.otherGroup})).status).toBe(200);
    expect((await pool.query("select watchlist_id from watchlist_stocks where stock_id=$1",[f.stockId])).rows).toEqual([{watchlist_id:f.otherGroup}]);
  });
  it("rejects expired undo, removed source groups and later plan edits without overwriting newer changes",async()=>{
    const f=await fixture();
    let result=await(await send(groupsPath(f.stockId,f.groupId),"DELETE")).json();
    await pool.query("update watchlist_undo_actions set expires_at=now()-interval '1 second' where id=$1",[result.undo.token]);
    expect((await send(undoPath(result.undo.token),"POST",{})).status).toBe(410);
    await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.groupId});
    result=await(await send(groupsPath(f.stockId,f.groupId),"DELETE")).json();
    expect((await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{})).status).toBe(200);
    expect((await send(undoPath(result.undo.token),"POST",{})).status).toBe(409);
    await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.groupId});
    result=await(await send(groupsPath(f.stockId,f.groupId),"DELETE")).json();
    expect((await send(`/portfolio/stocks/${f.stockId}/levels/${f.levels.find(l=>l.enabled).id}/enabled`,"PATCH",{enabled:false})).status).toBe(204);
    expect((await send(undoPath(result.undo.token),"POST",{})).status).toBe(409);
    await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.groupId});
    result=await(await send(groupsPath(f.stockId,f.groupId),"DELETE")).json();
    expect((await send(`/watchlists/${f.groupId}`,"DELETE")).status).toBe(204);
    expect((await send(undoPath(result.undo.token),"POST",{})).status).toBe(409);
  });
  it("serializes simultaneous removals and stale plan toggles with unfollow",async()=>{
    const f=await fixture();
    await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.otherGroup});
    const removals=await Promise.all([send(groupsPath(f.stockId,f.groupId),"DELETE"),send(groupsPath(f.stockId,f.otherGroup),"DELETE")]);
    expect(removals.map(r=>r.status)).toEqual([200,200]);
    expect((await pool.query("select watchlist_id from watchlist_stocks where stock_id=$1",[f.stockId])).rows).toEqual([{watchlist_id:null}]);
    const levelId=f.levels.find(l=>l.enabled).id;
    const competing=await Promise.all([
      send(`/watchlists/stocks/${f.stockId}`,"DELETE"),
      send(`/portfolio/stocks/${f.stockId}/levels/${levelId}/enabled`,"PATCH",{enabled:true})
    ]);
    expect(competing[0].status).toBe(200);
    expect([204,404]).toContain(competing[1].status);
    expect((await pool.query("select enabled from buy_levels where stock_id=$1",[f.stockId])).rows.every(r=>!r.enabled)).toBe(true);
    expect((await send(`/portfolio/stocks/${f.stockId}/levels/${levelId}/enabled`,"PATCH",{enabled:true})).status).toBe(404);
  });
  it("deletes a populated group while retaining ungrouped and other-group follows, plans and investments",async()=>{
    const f=await fixture();
    await send(`/watchlists/stocks/${f.stockId}/follow`,"POST",{watchlistId:f.otherGroup});
    expect((await send(`/watchlists/${f.groupId}`,"DELETE",undefined,cookies[1])).status).toBe(404);
    expect((await send(`/watchlists/${f.groupId}`,"DELETE")).status).toBe(204);
    expect((await pool.query("select watchlist_id from watchlist_stocks where stock_id=$1",[f.stockId])).rows).toEqual([{watchlist_id:f.otherGroup}]);
    expect((await send(`/watchlists/${f.otherGroup}`,"DELETE")).status).toBe(204);
    expect((await pool.query("select watchlist_id from watchlist_stocks where stock_id=$1",[f.stockId])).rows).toEqual([{watchlist_id:null}]);
    expect((await pool.query("select count(*)::int as count from buy_levels where stock_id=$1 and enabled",[f.stockId])).rows[0].count).toBe(1);
    expect((await pool.query("select shares::float8 from positions where stock_id=$1",[f.stockId])).rows[0].shares).toBe(300);
  });
});
