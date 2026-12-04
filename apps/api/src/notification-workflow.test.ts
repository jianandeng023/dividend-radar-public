import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { Pool } from "pg";
import { DISMISSED_DELIVERY_REASON } from "@dividend-radar/core/notifications";
import { createApp } from "./app.ts";
import { PostgresMonitorRepository } from "../../worker/src/monitor-repository.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("notification receipt and task workflow", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const origin = "http://127.0.0.1:3000";
  const emails = [0, 1].map(() => `workflow-${randomUUID()}@example.com`);
  let server: Server;
  let base: string;
  const cookies: string[] = [];
  const users: string[] = [];
  const send = (path: string, method: string, body: unknown, user = 0) => fetch(`${base}/api/notifications${path}`, {
    method, headers: { origin, cookie: cookies[user], "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  beforeAll(async () => {
    server = createApp({ pool, appOrigin: origin, sessionSecret: "test-notification-workflow-secret-32-plus", secureCookies: false }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.on("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    base = `http://127.0.0.1:${address.port}`;
    for (const email of emails) {
      const body = JSON.stringify({ email, password: "test-workflow-123" });
      await fetch(`${base}/api/auth/register`, { method: "POST", headers: { origin, "content-type": "application/json" }, body });
      const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body });
      cookies.push(login.headers.get("set-cookie")!.split(";")[0]);
      users.push((await login.json()).user.id);
    }
  });
  afterAll(async () => {
    await pool.query("delete from profiles where email = any($1::text[])", [emails]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });
  it("requires an accepted test and the owning account before recording phone confirmation", async () => {
    const created = await send("/channels", "POST", { channel: "bark", target: "test-device", minLevel: "triggered" });
    const id = (await created.json()).channel.id;
    expect((await send(`/channels/${id}/confirm`, "POST", {})).status).toBe(409);
    await pool.query("update notification_channels set tested_at = now() where id = $1", [id]);
    expect((await send(`/channels/${id}/confirm`, "POST", {}, 1)).status).toBe(409);
    expect((await send(`/channels/${id}/confirm`, "POST", {})).status).toBe(204);
    const channels = (await (await send("/channels", "GET", undefined)).json()).channels;
    expect(channels[0].confirmedAt).toBeTruthy();
    expect((await (await send("/channels", "GET", undefined, 1)).json()).channels).toEqual([]);
  });
  it("retries only an owned recent failed signal with an enabled channel", async () => {
    const channel = await pool.query("select id from notification_channels where user_id=$1 limit 1", [users[0]]);
    const stock = await pool.query("insert into stocks(symbol,exchange,name) values('999997','SH','重试测试') on conflict(symbol,exchange) do update set name=excluded.name returning id");
    await pool.query("insert into watchlist_stocks(user_id,stock_id) values($1,$2)",[users[0],stock.rows[0].id]);
    await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,0.5,now())",[users[0],stock.rows[0].id]);
    const level=await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'重试档位',0.05,1000) returning id",[users[0],stock.rows[0].id]);
    const h = await pool.query("insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source) values($1,$2,$3,10,0.05,0.5,'retry','tencent') returning id", [users[0], stock.rows[0].id,level.rows[0].id]);
    const d = await pool.query("insert into notification_deliveries(user_id,alert_history_id,channel_id,channel,target,payload,status) values($1,$2,$3,'bark','test-device','{}','dead') returning id", [users[0], h.rows[0].id, channel.rows[0].id]);
    const path = `/deliveries/${d.rows[0].id}/retry`;
    expect((await send(path, "POST", {}, 1)).status).toBe(409);
    await pool.query("update notification_channels set enabled=false where id=$1", [channel.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(409);
    await pool.query("update notification_channels set enabled=true where id=$1", [channel.rows[0].id]);
    await pool.query("update alert_history set triggered_at=now()-interval '2 days' where id=$1", [h.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(409);
    await pool.query("update alert_history set triggered_at=now() where id=$1", [h.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(204);
    const saved = await pool.query("select status,attempts from notification_deliveries where id=$1", [d.rows[0].id]);
    expect(saved.rows[0]).toEqual({status:"pending",attempts:0});

    // A deduplicated approach must never be resurrected as a manual retry.
    await pool.query("update notification_deliveries set status='skipped',last_error='同一档位今日已安排接近提醒' where id=$1", [d.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(409);
    expect((await pool.query("select status,last_error from notification_deliveries where id=$1", [d.rows[0].id])).rows[0])
      .toEqual({status:"skipped",last_error:"同一档位今日已安排接近提醒"});
    // Unrelated skipped deliveries (for example, a previously disabled channel) retain the existing retry flow.
    await pool.query("update notification_deliveries set status='skipped',last_error='渠道已停用' where id=$1", [d.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(204);
    await pool.query("update notification_deliveries set status='failed',last_error='发送失败' where id=$1", [d.rows[0].id]);
    expect((await send(path, "POST", {})).status).toBe(204);
  });
  it("paginates and filters delivery history by account and uses the same retry policy as the action", async () => {
    const stockId=randomUUID();
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','投递分页')",[stockId,String(randomInt(900000,999000))]);
    try {
      const channel=await pool.query("insert into notification_channels(user_id,channel,target) values($1,'bark','pagination-device') returning id",[users[1]]);
      await pool.query("insert into watchlist_stocks(user_id,stock_id) values($1,$2)",[users[1],stockId]);
      await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,0.5,now())",[users[1],stockId]);
      const level=await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一级',0.05,1000) returning id",[users[1],stockId]);
      const inserted=await pool.query(`with reminders as (
        insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source)
        select $1,$2,$3,10,0.05,0.5,n::text,'tencent' from generate_series(1,47) n returning id,message
        ) insert into notification_deliveries(user_id,alert_history_id,channel_id,channel,target,payload,status,last_error,created_at)
        select $1,h.id,$4,'bark','pagination-device','{}',
          (array['sent','failed','dead','skipped','pending','sending'])[1+h.message::int%6],
          case when h.message::int=3 then $5 when h.message::int=9 then '同一档位今日已安排接近提醒' when h.message::int=15 then '股票已取消自选，停止买入提醒投递' else null end,
          now() - ((h.message::int/3)::int * interval '1 second') from reminders h returning id`,[users[1],stockId,level.rows[0].id,channel.rows[0].id,DISMISSED_DELIVERY_REASON]);
      const page=async(status="all",cursor?:string,user=1)=>{
        const response=await send(`/deliveries?status=${status}${cursor?`&cursor=${cursor}`:""}`,"GET",undefined,user);
        expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toContain("no-store");return response.json();
      };
      const first=await page(),second=await page("all",first.nextCursor),third=await page("all",second.nextCursor);
      expect(first.deliveries).toHaveLength(20);expect(second.deliveries).toHaveLength(20);expect(third.deliveries).toHaveLength(7);expect(third.nextCursor).toBeNull();
      const all=[...first.deliveries,...second.deliveries,...third.deliveries];
      expect(new Set(all.map((d:{id:string})=>d.id)).size).toBe(47);
      expect(all.some((d:{reasonCode:string,statusLabel:string,canRetry:boolean})=>d.reasonCode==="dismissed"&&d.statusLabel==="已忽略取消"&&!d.canRetry)).toBe(true);
      const attention=await page("attention");
      expect(attention.deliveries.every((d:{status:string})=>["failed","dead","skipped"].includes(d.status))).toBe(true);
      const failed=await page("dead");
      expect(failed.deliveries.every((d:{status:string,canRetry:boolean})=>d.status==="dead"&&d.canRetry)).toBe(true);
      const retryId=failed.deliveries[0].id;
      expect((await send(`/deliveries/${retryId}/retry`,"POST",{},0)).status).toBe(409);
      expect((await send(`/deliveries/${retryId}/retry`,"POST",{},1)).status).toBe(204);
      expect((await page()).deliveries.find((d:{id:string})=>d.id===retryId)).toMatchObject({status:"pending",canRetry:false});
      const foreign=await page("all",first.nextCursor,0);expect(foreign.deliveries).toEqual([]);
      const other=await page("all",undefined,0);expect(other.deliveries.every((d:{id:string})=>!inserted.rows.some(row=>row.id===d.id))).toBe(true);
      for (const reason of [DISMISSED_DELIVERY_REASON,"同一档位今日已安排接近提醒","股票已取消自选，停止买入提醒投递","买入档位已暂停或删除，停止旧提醒投递","通知渠道已暂停、删除或变更，取消旧投递"]) {
        await pool.query("update notification_deliveries set status='skipped',last_error=$2 where id=$1",[retryId,reason]);
        expect((await send(`/deliveries/${retryId}/retry`,"POST",{},1)).status).toBe(409);
      }
      await pool.query("update notification_deliveries set status='dead',last_error=null where id=$1",[retryId]);
      await pool.query("update buy_levels set enabled=false where id=$1",[level.rows[0].id]);
      expect((await page("dead")).deliveries.every((d:{canRetry:boolean,reasonCode:string})=>!d.canRetry&&d.reasonCode==="plan_paused")).toBe(true);
      expect((await send(`/deliveries/${retryId}/retry`,"POST",{},1)).status).toBe(409);
    } finally { await pool.query("delete from stocks where id=$1",[stockId]); }
  });
  it("stores a note and planned time independently from read state and clears it on return to pending", async () => {
    const stock = await pool.query("insert into stocks(symbol,exchange,name) values('999998','SH','流程测试') on conflict(symbol,exchange) do update set name=excluded.name returning id");
    const history = await pool.query(`insert into alert_history(user_id,stock_id,price,dividend_yield,sustainable_dps,message,quote_source) values($1,$2,10,0.05,0.5,'测试信号','tencent') returning id`, [users[0], stock.rows[0].id]);
    const id = history.rows[0].id;
    const due = "2026-12-01T02:00:00.000Z";
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "later", note: "等待资金", snoozedUntil: due }, 1)).status).toBe(404);
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "later", note: "等待资金", snoozedUntil: due })).status).toBe(200);
    const feed = (await (await send("/alerts?scope=pending", "GET", undefined)).json()).history;
    expect(feed[0]).toMatchObject({ resolution: "later", resolutionNote: "等待资金", snoozedUntil: due, readAt: null });
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "later", note: "仅修改备注" })).status).toBe(200);
    const retained = await pool.query("select snoozed_until, resolution_note from alert_history where id=$1", [id]);
    expect(retained.rows[0].snoozed_until.toISOString()).toBe(due);
    expect(retained.rows[0].resolution_note).toBe("仅修改备注");
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "later", snoozedUntil: null })).status).toBe(200);
    const cleared = await pool.query("select snoozed_until, resolution_note from alert_history where id=$1", [id]);
    expect(cleared.rows[0]).toEqual({ snoozed_until: null, resolution_note: "仅修改备注" });
    // Undo from an originally empty note must explicitly clear the edited text.
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "later", note: "", snoozedUntil: due })).status).toBe(200);
    const undone = await pool.query("select snoozed_until, resolution_note from alert_history where id=$1", [id]);
    expect(undone.rows[0].resolution_note).toBeNull();
    expect(undone.rows[0].snoozed_until.toISOString()).toBe(due);
    expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "pending" })).status).toBe(200);
    const saved = await pool.query("select snoozed_until from alert_history where id=$1", [id]);
    expect(saved.rows[0].snoozed_until).toBeNull();
  });
  it("cancels all unsent deliveries atomically on ignore, preserving sent records and preventing revival", async () => {
    const stockId = randomUUID();
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','忽略队列测试')", [stockId, String(randomInt(900000,999000))]);
    try {
      const history = await pool.query(`insert into alert_history(user_id,stock_id,price,dividend_yield,sustainable_dps,message,quote_source)
        values($1,$2,10,0.05,0.5,'测试','tencent') returning id`, [users[0], stockId]);
      const id = history.rows[0].id;
      const channel = await pool.query("select id,target from notification_channels where user_id=$1 limit 1", [users[0]]);
      const statuses = ["pending", "failed", "sending", "dead", "skipped", "sent"];
      const deliveryIds: string[] = [];
      for (const status of statuses) {
        const delivery = await pool.query(`insert into notification_deliveries(user_id,alert_history_id,channel_id,channel,target,payload,status,attempts)
          values($1,$2,$3,'bark',$4,'{}',$5,2) returning id`, [users[0],id,channel.rows[0].id,`${channel.rows[0].target}-${status}`,status]);
        deliveryIds.push(delivery.rows[0].id);
      }
      expect((await send(`/alerts/${id}/resolve`, "PATCH", {resolution:"dismissed"}, 1)).status).toBe(404);
      expect((await pool.query("select status from notification_deliveries where id=$1",[deliveryIds[0]])).rows[0].status).toBe("pending");
      expect((await send(`/alerts/${id}/resolve`, "PATCH", {resolution:"dismissed"})).status).toBe(200);
      for (let i = 0; i < statuses.length; i++) {
        const d = (await pool.query("select status,last_error,attempts from notification_deliveries where id=$1",[deliveryIds[i]])).rows[0];
        expect(d).toEqual({status:statuses[i] === "sent" ? "sent" : "skipped",last_error:statuses[i] === "sent" ? null : DISMISSED_DELIVERY_REASON,attempts:2});
      }
      expect((await send(`/alerts/${id}/resolve`, "PATCH", {resolution:"pending"})).status).toBe(200);
      // Match the channel so only the permanent cancellation guard blocks retry.
      await pool.query("update notification_deliveries set target=$2 where id=$1",[deliveryIds[0],channel.rows[0].target]);
      expect((await send(`/deliveries/${deliveryIds[0]}/retry`,"POST",{})).status).toBe(409);
      expect((await pool.query("select status from notification_deliveries where id=$1",[deliveryIds[0]])).rows[0].status).toBe("skipped");
      expect((await pool.query("select resolution from alert_history where id=$1",[id])).rows[0].resolution).toBe("pending");
    } finally { await pool.query("delete from stocks where id=$1",[stockId]); }
  });
  it("excludes ignored alerts before pagination, preserves undo and keeps accounts isolated", async () => {
    const stock = await pool.query("insert into stocks(symbol,exchange,name) values($1,'SH','分页测试') returning id", [String(randomInt(900000, 999000))]);
    const stockId = stock.rows[0].id;
    try {
      await pool.query(`insert into alert_history(user_id,stock_id,price,dividend_yield,sustainable_dps,message,quote_source,triggered_at,resolution)
        select $1,$2,10,0.05,0.5,'分页测试','tencent',now() + n * interval '1 second',
               case when n % 3 = 0 then 'dismissed' when n % 3 = 1 then 'executed' else 'pending' end
          from generate_series(1,45) n`, [users[1], stockId]);
      const page = async (scope: string, cursor?: string) => {
        const response = await send(`/alerts?scope=${scope}${cursor ? `&cursor=${cursor}` : ""}`, "GET", undefined, 1);
        expect(response.status).toBe(200);
        return response.json();
      };
      const first = await page("history");
      const second = await page("history", first.nextCursor);
      expect(first.history).toHaveLength(20);
      expect(second.history).toHaveLength(10);
      expect(second.nextCursor).toBeNull();
      const all = [...first.history, ...second.history];
      expect(new Set(all.map((item) => item.id)).size).toBe(30);
      expect(all.every((item) => item.resolution !== "dismissed")).toBe(true);
      const review = await page("review");
      expect(review.history).toHaveLength(15);
      expect(review.history.every((item: {resolution: string}) => item.resolution === "executed")).toBe(true);
      expect((await page("pending")).history).toHaveLength(15);
      const dashboard = async () => (await fetch(`${base}/api/dashboard`, { headers: { cookie: cookies[1] } })).json();
      expect(await dashboard()).toMatchObject({ unreadCount: 30, pendingCount: 15 });

      const anchor = first.history.at(-1);
      const path = `/alerts/${anchor.id}/resolve`;
      expect((await send(path, "PATCH", { resolution: "dismissed" }, 0)).status).toBe(404);
      expect((await send(path, "PATCH", { resolution: "dismissed" }, 1)).status).toBe(200);
      // An already-issued cursor remains valid even if its anchor was ignored.
      expect((await page("history", first.nextCursor)).history).toHaveLength(10);
      const refreshed = await page("history");
      expect(refreshed.history).toHaveLength(20);
      expect(refreshed.history.some((item: {id: string}) => item.id === anchor.id)).toBe(false);
      expect((await dashboard()).unreadCount).toBe(29);
      expect((await dashboard()).history.some((item: {id: string}) => item.id === anchor.id)).toBe(true);
      expect((await pool.query("select resolution, read_at from alert_history where id=$1", [anchor.id])).rows[0])
        .toEqual({ resolution: "dismissed", read_at: null });
      expect((await send(path, "PATCH", { resolution: anchor.resolution }, 1)).status).toBe(200);
      expect((await dashboard()).unreadCount).toBe(30);
      expect((await page("history")).history.some((item: {id: string}) => item.id === anchor.id)).toBe(true);
      const other = await (await send("/alerts?scope=history", "GET", undefined, 0)).json();
      expect(other.history.some((item: {id: string}) => all.some((owned) => owned.id === item.id))).toBe(false);
    } finally {
      await pool.query("delete from stocks where id=$1", [stockId]);
    }
  });
  it("keeps an ignored approach signal for same-day deduplication and restores it on undo", async () => {
    const stock = await pool.query("insert into stocks(symbol,exchange,name) values($1,'SH','去重测试') returning id", [String(randomInt(900000, 999000))]);
    const stockId = stock.rows[0].id;
    try {
      await pool.query("insert into watchlist_stocks(user_id,stock_id) values($1,$2)", [users[1], stockId]);
      await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_updated_at) values($1,$2,0.5,now())", [users[1], stockId]);
      const level = await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一级',0.05,1000) returning id", [users[1], stockId]);
      const buyLevelId = level.rows[0].id;
      const triggeredAt = new Date().toISOString();
      const history = { userId: users[1], stockId, buyLevelId, kind: "approaching" as const, price: 10, dividendYield: 0.049, sustainableDps: 0.5, message: "接近测试", quoteSource: "tencent" as const, triggeredAt };
      const inserted = await pool.query(`insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source,notification_kind,triggered_at)
        values($1,$2,$3,10,0.049,0.5,'接近测试','tencent','approaching',$4) returning id`, [users[1], stockId, buyLevelId, triggeredAt]);
      const id = inserted.rows[0].id;
      expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "dismissed" }, 1)).status).toBe(200);
      for (const scope of ["history", "review", "pending"]) {
        const result = await (await send(`/alerts?scope=${scope}`, "GET", undefined, 1)).json();
        expect(result.history.some((item: {id: string}) => item.id === id)).toBe(false);
      }
      const client = await pool.connect();
      try {
        const repository = new PostgresMonitorRepository(client);
        const state = { userId: users[1], stockId, buyLevelId, state: "approaching" as const, lastYield: 0.049, lastTriggeredAt: null, rearmedAt: null };
        expect(await repository.saveAlertTransition(state, history, { targetYield: "0.05", targetAmount: "1000", sustainableDps: "0.5" }))
          .toEqual({ saved: true, historyRecorded: false });
      } finally {
        client.release();
      }
      const stored = await pool.query("select id,resolution,read_at from alert_history where user_id=$1 and stock_id=$2", [users[1], stockId]);
      expect(stored.rows).toEqual([{ id, resolution: "dismissed", read_at: null }]);
      expect((await send(`/alerts/${id}/resolve`, "PATCH", { resolution: "pending" }, 1)).status).toBe(200);
      const pending = await (await send("/alerts?scope=pending", "GET", undefined, 1)).json();
      expect(pending.history.some((item: {id: string; resolution: string}) => item.id === id && item.resolution === "pending")).toBe(true);
    } finally {
      await pool.query("delete from stocks where id=$1", [stockId]);
    }
  });
});
