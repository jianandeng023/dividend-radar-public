import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import type {Server} from 'node:http';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {createApp} from './app.ts';

const databaseUrl=process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('bulk watchlist grouping',()=>{
 const pool=new Pool({connectionString:databaseUrl});
 const origin='http://127.0.0.1:3000', users:string[]=[],cookies:string[]=[],stockIds:string[]=[];
 let server:Server,baseUrl:string,counter=0;
 const send=(path:string,method='GET',body?:unknown,cookie=cookies[0],requestOrigin=origin)=>fetch(`${baseUrl}/api${path}`,{
  method,headers:{'content-type':'application/json',origin:requestOrigin,...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 beforeAll(async()=>{
  const app=createApp({pool,appOrigin:origin,sessionSecret:'bulk-watchlist-test-secret-more-than-32-bytes',secureCookies:false});
  server=await new Promise<Server>(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const address=server.address();if(!address||typeof address==='string')throw new Error('No port');baseUrl=`http://127.0.0.1:${address.port}`;
  for(let i=0;i<2;i++) { const email=`bulk-${randomUUID()}@example.test`,password='test-password-123';
   expect((await send('/auth/register','POST',{email,password},'')).status).toBe(201);
   const login=await send('/auth/login','POST',{email,password},'');users.push((await login.json()).user.id);cookies.push(login.headers.get('set-cookie')!.split(';')[0]); }
 });
 afterAll(async()=>{
  await pool.query("delete from app_sessions where sess::jsonb->>'userId'=any($1::text[])",[users]);
  await pool.query('delete from profiles where id=any($1::uuid[])',[users]);
  await pool.query('delete from stocks where id=any($1::uuid[])',[stockIds]);
  await new Promise<void>(resolve=>server.close(()=>resolve()));await pool.end();
 });
 async function fixture() {
  const n=++counter,ids=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];stockIds.push(...ids);
  const source=randomUUID(),target=randomUUID(),other=randomUUID();
  for(const [id,name] of [[source,`source${n}`],[target,`target${n}`],[other,`other${n}`]]) await pool.query("insert into watchlists(id,user_id,name,color) values($1,$2,$3,'#aabbcc')",[id,users[0],name]);
  for(let i=0;i<ids.length;i++) await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SZ','批量测试')",[ids[i],String(670000+n*10+i)]);
  const add=async(stockId:string,groupId:string|null)=>pool.query('insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,$3)',[users[0],stockId,groupId]);
  await add(ids[0],source);await add(ids[0],other);await add(ids[1],null);await add(ids[2],source);await add(ids[2],target);await add(ids[3],target);
  await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,1,now())",[users[0],ids[0]]);
  await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一档',0.05,1000)",[users[0],ids[0]]);
  await pool.query('insert into positions(user_id,stock_id,shares,average_cost) values($1,$2,300,10)',[users[0],ids[0]]);
  return {ids,source,target,other};
 }
 const batch=(body:unknown,cookie=cookies[0])=>send('/watchlists/stocks/bulk-group','POST',body,cookie);
 const undo=(token:string,cookie=cookies[0])=>send(`/watchlists/bulk-actions/${token}/undo`,'POST',{},cookie);
 const members=async(id:string)=>(await pool.query('select watchlist_id,enabled from watchlist_stocks where user_id=$1 and stock_id=$2 order by watchlist_id nulls first',[users[0],id])).rows;
 it('adds across groups and ungrouped, skips existing targets, preserves assets and can undo atomically',async()=>{
  const f=await fixture(), before=await Promise.all(f.ids.map(members));
  const response=await batch({stockIds:f.ids,destinationGroupId:f.target,mode:'add'});expect(response.status).toBe(200);
  const data=await response.json();expect(data).toMatchObject({selected:4,changed:2,alreadyInTarget:2});expect(Date.parse(data.undo.expiresAt)).toBeGreaterThan(Date.now());
  expect((await members(f.ids[0])).map(m=>m.watchlist_id).sort()).toEqual([f.source,f.other,f.target].sort());
  expect(await members(f.ids[1])).toEqual([{watchlist_id:f.target,enabled:true}]);
  expect((await pool.query('select shares::int as shares from positions where user_id=$1 and stock_id=$2',[users[0],f.ids[0]])).rows[0].shares).toBe(300);
  expect((await pool.query('select enabled from buy_levels where user_id=$1 and stock_id=$2',[users[0],f.ids[0]])).rows[0].enabled).toBe(true);
  expect((await undo(data.undo.token,cookies[1])).status).toBe(404);
  expect((await send(`/watchlists/bulk-actions/${data.undo.token}/undo`,'POST',{},cookies[0],'https://evil.test')).status).toBe(403);
  expect((await undo(data.undo.token)).status).toBe(200);expect((await undo(data.undo.token)).status).toBe(404);
  expect(await Promise.all(f.ids.map(members))).toEqual(before);
 });
 it('moves only the specified source, including stocks already present in the target',async()=>{
  const f=await fixture(),before=await Promise.all(f.ids.map(members));
  const response=await batch({stockIds:[f.ids[0],f.ids[2]],destinationGroupId:f.target,mode:'move',sourceGroupId:f.source});expect(response.status).toBe(200);
  const data=await response.json();expect(data).toMatchObject({selected:2,changed:2,alreadyInTarget:1});
  expect((await members(f.ids[0])).map(m=>m.watchlist_id).sort()).toEqual([f.other,f.target].sort());
  expect(await members(f.ids[2])).toEqual([{watchlist_id:f.target,enabled:true}]);
  const dashboard = await (await send('/dashboard')).json();
  for (const id of [f.ids[0], f.ids[2]]) {
   const groups = dashboard.stocks.find((stock:{id:string})=>stock.id===id).groupIds;
   expect(groups).toContain(f.target);
   expect(groups).not.toContain(f.source);
  }
  expect((await undo(data.undo.token)).status).toBe(200);expect(await Promise.all(f.ids.map(members))).toEqual(before);
  const restoredDashboard = await (await send('/dashboard')).json();
  for (const id of [f.ids[0], f.ids[2]]) expect(restoredDashboard.stocks.find((stock:{id:string})=>stock.id===id).groupIds).toContain(f.source);
  const ungrouped=await batch({stockIds:[f.ids[1]],destinationGroupId:f.target,mode:'move',sourceGroupId:null});expect(ungrouped.status).toBe(200);
  expect(await members(f.ids[1])).toEqual([{watchlist_id:f.target,enabled:true}]);expect((await undo((await ungrouped.json()).undo.token)).status).toBe(200);
 });
 it('replaces all source groups while preserving already-only-target items and restores all changed rows',async()=>{
  const f=await fixture(),before=await Promise.all(f.ids.map(members));
  const response=await batch({stockIds:f.ids,destinationGroupId:f.target,mode:'replace'});expect(response.status).toBe(200);
  const data=await response.json();expect(data).toMatchObject({selected:4,changed:3,alreadyInTarget:2});
  for(const id of f.ids)expect(await members(id)).toEqual([{watchlist_id:f.target,enabled:true}]);
  const dashboard=await(await send('/dashboard')).json();
  for(const id of f.ids)expect(dashboard.stocks.find((stock:{id:string})=>stock.id===id).groupIds).toEqual([f.target]);
  await pool.query('update buy_levels set enabled=false where user_id=$1 and stock_id=$2',[users[0],f.ids[0]]);
  expect((await undo(data.undo.token)).status).toBe(200);expect(await Promise.all(f.ids.map(members))).toEqual(before);
  expect((await pool.query('select enabled from buy_levels where user_id=$1 and stock_id=$2',[users[0],f.ids[0]])).rows[0].enabled).toBe(false);
 });
 it('rejects stale undo without partially restoring any stocks and rejects expired tokens',async()=>{
  const f=await fixture();let result=await(await batch({stockIds:[f.ids[0],f.ids[1]],destinationGroupId:f.target,mode:'replace'})).json();
  await send(`/watchlists/stocks/${f.ids[0]}/follow`,'POST',{watchlistId:f.other});
  const before=await Promise.all([f.ids[0],f.ids[1]].map(members));expect((await undo(result.undo.token)).status).toBe(409);
  expect(await Promise.all([f.ids[0],f.ids[1]].map(members))).toEqual(before);
  result=await(await batch({stockIds:[f.ids[0]],destinationGroupId:f.target,mode:'replace'})).json();
  await pool.query("update watchlist_bulk_undo_actions set expires_at=now()-interval '1 second' where id=$1",[result.undo.token]);expect((await undo(result.undo.token)).status).toBe(410);
 });
 it('rejects undo when a removed source group was deleted after the batch',async()=>{
  const f=await fixture();const response=await batch({stockIds:[f.ids[0]],destinationGroupId:f.target,mode:'replace'});
  const {undo:token}=await response.json();
  expect((await send(`/watchlists/${f.source}`,'DELETE')).status).toBe(204);
  const before=await members(f.ids[0]);expect((await undo(token.token)).status).toBe(409);
  expect(await members(f.ids[0])).toEqual(before);
 });
 it('rejects invalid, foreign, stale and oversized selections without changes',async()=>{
  const f=await fixture(),before=await Promise.all(f.ids.map(members));
  expect((await batch({stockIds:[f.ids[0],f.ids[0]],destinationGroupId:f.target,mode:'add'})).status).toBe(400);
  expect((await batch({stockIds:Array.from({length:201},()=>randomUUID()),destinationGroupId:f.target,mode:'add'})).status).toBe(400);
  expect((await batch({stockIds:[f.ids[0]],destinationGroupId:f.target,mode:'move'})).status).toBe(400);
  expect((await batch({stockIds:[f.ids[0]],destinationGroupId:f.source,mode:'move',sourceGroupId:f.source})).status).toBe(400);
  expect((await batch({stockIds:[f.ids[0],f.ids[1]],destinationGroupId:f.target,mode:'move',sourceGroupId:f.source})).status).toBe(409);
  expect((await batch({stockIds:[f.ids[0],randomUUID()],destinationGroupId:f.target,mode:'add'})).status).toBe(409);
  expect((await batch({stockIds:[f.ids[0]],destinationGroupId:f.target,mode:'add'},cookies[1])).status).toBe(404);
  const foreignGroup=randomUUID();await pool.query("insert into watchlists(id,user_id,name,color) values($1,$2,$3,'#aabbcc')",[foreignGroup,users[1],`foreign${counter}`]);
  expect((await batch({stockIds:[f.ids[0]],destinationGroupId:foreignGroup,mode:'add'},cookies[1])).status).toBe(409);
  expect(await Promise.all(f.ids.map(members))).toEqual(before);
 });
 it('serializes competing additions and reports already-present items without an undo token',async()=>{
  const f=await fixture(),body={stockIds:[f.ids[0]],destinationGroupId:f.target,mode:'add'};
  const responses=await Promise.all([batch(body),batch(body)]);expect(responses.map(r=>r.status)).toEqual([200,200]);
  const bodies=await Promise.all(responses.map(r=>r.json()));expect(bodies.map(x=>x.changed).sort()).toEqual([0,1]);
  expect(bodies.find(x=>x.changed===0)).toEqual({selected:1,changed:0,alreadyInTarget:1});
  expect((await members(f.ids[0])).filter(m=>m.watchlist_id===f.target)).toHaveLength(1);
 });
});
