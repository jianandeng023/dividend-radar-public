import { afterAll, afterEach, describe, expect, it } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresMonitorRepository } from "./monitor-repository.ts";
import type { AlertHistoryEntry, PersistedAlertState } from "@dividend-radar/core/monitor";

const databaseUrl = process.env.TEST_MONITOR_DATABASE_URL;
describe.skipIf(!databaseUrl)("daily approaching notifications", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const users: string[] = [], stocks: string[] = [];
  afterEach(async () => {
    await pool.query("delete from profiles where id=any($1::uuid[])", [users.splice(0)]);
    await pool.query("delete from stocks where id=any($1::uuid[])", [stocks.splice(0)]);
  });
  afterAll(async () => { await pool.end(); });

  async function fixture() {
    const userId = randomUUID(), stockId = randomUUID(); users.push(userId); stocks.push(stockId);
    await pool.query("insert into profiles(id,email) values($1,$2)", [userId, `${userId}@monitor.example.test`]);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','测试')", [stockId, String(randomInt(100000, 999999))]);
    await pool.query("insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,null)", [userId,stockId]);
    await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,0.5,now())", [userId,stockId]);
    const levels = await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一档',0.05,1000),($1,$2,'二档',0.05,1000) returning id", [userId,stockId]);
    await pool.query("insert into notification_channels(user_id,channel,target,min_level) values($1,'bark',$2,'approaching'),($1,'serverchan',$3,'triggered')", [userId,`bark-${userId}`,`serverchan-${userId}`]);
    return {userId, stockId, levelId:levels.rows[0].id as string, otherLevelId:levels.rows[1].id as string};
  }
  const expected = { targetYield: "0.05", targetAmount: "1000", sustainableDps: "0.5" };
  function state(f: Awaited<ReturnType<typeof fixture>>, levelId=f.levelId, value: "approaching" | "triggered" = "approaching"): PersistedAlertState {
    return { userId:f.userId, stockId:f.stockId, buyLevelId:levelId, state:value, lastYield:0.049, lastTriggeredAt:null, rearmedAt:null };
  }
  function history(f: Awaited<ReturnType<typeof fixture>>, at:string, kind:"approaching"|"triggered"="approaching", levelId=f.levelId): AlertHistoryEntry {
    return {userId:f.userId,stockId:f.stockId,buyLevelId:levelId,price:10,dividendYield:0.049,sustainableDps:0.5,notificationTitle:`测试${kind === "approaching" ? "接近" : "进入"}一档买入区`,message:"股票：测试",quoteSource:"tencent",triggeredAt:at,kind};
  }
  async function save(f: Awaited<ReturnType<typeof fixture>>, at:string, kind:"approaching"|"triggered"="approaching", levelId=f.levelId) {
    const client=await pool.connect();
    try {return await new PostgresMonitorRepository(client).saveAlertTransition(state(f,levelId,kind),history(f,at,kind,levelId),expected);}
    finally {client.release();}
  }
  async function count(f: Awaited<ReturnType<typeof fixture>>) {
    return (await pool.query("select notification_kind, count(*)::int as count from alert_history where user_id=$1 and stock_id=$2 group by notification_kind order by notification_kind",[f.userId,f.stockId])).rows;
  }
  it("suppresses a second same-day approach while updating state, but delivers triggered alerts independently", async () => {
    const f=await fixture();
    expect(await save(f,"2026-11-12T01:59:59Z")).toBe(true);
    expect(await save(f,"2026-11-12T02:42:32Z")).toEqual({saved:true,historyRecorded:false});
    expect((await pool.query("select state from alert_states where user_id=$1 and stock_id=$2",[f.userId,f.stockId])).rows[0].state).toBe("approaching");
    expect(await save(f,"2026-11-12T03:00:00Z","triggered")).toBe(true);
    expect(await count(f)).toEqual([{notification_kind:"approaching",count:1},{notification_kind:"triggered",count:1}]);
    const deliveries=await pool.query("select d.channel,h.notification_kind from notification_deliveries d join alert_history h on h.id=d.alert_history_id where h.user_id=$1 order by h.notification_kind,d.channel",[f.userId]);
    expect(deliveries.rows).toEqual([{channel:"bark",notification_kind:"approaching"},{channel:"bark",notification_kind:"triggered"},{channel:"serverchan",notification_kind:"triggered"}]);
  });
  it("uses Beijing midnight and separates different levels", async () => {
    const f=await fixture();
    expect(await save(f,"2026-11-11T15:59:59Z")).toBe(true);
    expect(await save(f,"2026-11-11T16:00:00Z")).toBe(true);
    expect(await save(f,"2026-11-11T16:30:00Z","approaching",f.otherLevelId)).toBe(true);
    expect(await count(f)).toEqual([{notification_kind:"approaching",count:3}]);
  });
  it("keeps another user's approach for the same stock independent", async () => {
    const f=await fixture(), otherUser=randomUUID(); users.push(otherUser);
    await pool.query("insert into profiles(id,email) values($1,$2)", [otherUser,`${otherUser}@monitor.example.test`]);
    await pool.query("insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,null)", [otherUser,f.stockId]);
    await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,0.5,now())", [otherUser,f.stockId]);
    const otherLevel=(await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一档',0.05,1000) returning id",[otherUser,f.stockId])).rows[0].id as string;
    const other={userId:otherUser,stockId:f.stockId,levelId:otherLevel,otherLevelId:otherLevel};
    expect(await save(f,"2026-11-12T01:59:59Z")).toBe(true);
    expect(await save(other,"2026-11-12T02:42:32Z")).toBe(true);
    expect(await count(f)).toEqual([{notification_kind:"approaching",count:1}]);
    expect(await count(other)).toEqual([{notification_kind:"approaching",count:1}]);
  });
  it("conservatively suppresses an unknown legacy event but not a known triggered event", async () => {
    const f=await fixture();
    await pool.query("insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source,triggered_at) values($1,$2,$3,10,0.05,0.5,'旧历史','tencent','2026-11-12T01:00:00Z')",[f.userId,f.stockId,f.levelId]);
    expect(await save(f,"2026-11-12T02:00:00Z")).toEqual({saved:true,historyRecorded:false});
    expect(await save(f,"2026-11-12T03:00:00Z","triggered")).toBe(true);
    await pool.query("delete from alert_history where user_id=$1 and notification_kind is null",[f.userId]);
    expect(await save(f,"2026-11-12T04:00:00Z")).toBe(true);
  });
  it("serializes concurrent workers so only one approach history and delivery is created", async () => {
    const f=await fixture();
    const results=await Promise.all([save(f,"2026-11-12T02:00:00Z"),save(f,"2026-11-12T02:00:01Z")]);
    expect(results.filter(result=>result===true)).toHaveLength(1);
    expect(results.filter(result=>typeof result==='object' && !result.historyRecorded)).toHaveLength(1);
    expect(await count(f)).toEqual([{notification_kind:"approaching",count:1}]);
    expect((await pool.query("select count(*)::int as count from notification_deliveries where user_id=$1",[f.userId])).rows[0].count).toBe(1);
  });
});
