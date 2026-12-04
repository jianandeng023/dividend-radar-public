import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import { DISMISSED_DELIVERY_REASON } from "@dividend-radar/core/notifications";
import { Pool } from "pg";
import { dispatchPendingDeliveries } from "./delivery-dispatcher.ts";

// Dispatchers claim the whole queue. Use a separate migrated test database so
// this suite never consumes notification fixtures from parallel API tests.
const databaseUrl = process.env.TEST_DELIVERY_DATABASE_URL;
describe.skipIf(!databaseUrl)("notification dispatcher lifecycle eligibility", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const users: string[] = [];
  const stocks: string[] = [];
  let sequence = 0;

  afterEach(async () => {
    await pool.query("delete from profiles where id = any($1::uuid[])", [users.splice(0)]);
    await pool.query("delete from stocks where id = any($1::uuid[])", [stocks.splice(0)]);
    sequence = 0;
  });
  afterAll(async () => { await pool.end(); });

  async function fixture(options: { watched?: boolean; planActive?: boolean; ungrouped?: boolean; status?: string } = {}) {
    const userId = randomUUID();
    users.push(userId);
    await pool.query("insert into profiles(id,email) values($1,$2)", [userId, `${userId}@dispatcher.example.test`]);
    const stockId = randomUUID();
    stocks.push(stockId);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','投递测试')", [stockId, String(randomInt(100000, 999999))]);
    const group = await pool.query("insert into watchlists(user_id,name,color) values($1,'测试分组','#f1d5df') returning id", [userId]);
    if (options.watched !== false) {
      await pool.query("insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,$3)", [userId, stockId, options.ungrouped ? null : group.rows[0].id]);
    }
    await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps) values($1,$2,0.5)", [userId, stockId]);
    const level = await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount,enabled) values($1,$2,'一级',0.05,1000,$3) returning id", [userId, stockId, options.planActive !== false]);
    const channel = await pool.query("insert into notification_channels(user_id,channel,target) values($1,'bark',$2) returning id", [userId, `device-${userId}`]);
    const history = await pool.query("insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source) values($1,$2,$3,10,0.05,0.5,'测试买入提醒','tencent') returning id", [userId, stockId, level.rows[0].id]);
    const delivery = await pool.query(`insert into notification_deliveries(user_id,alert_history_id,channel_id,channel,target,payload,status,created_at)
      values($1,$2,$3,'bark',$4,$5::jsonb,$6,now() - interval '1 hour' + ($7::int * interval '1 second')) returning id`,
    [userId, history.rows[0].id, channel.rows[0].id, `device-${userId}`, JSON.stringify({ title: "买入提醒", body: stockId }), options.status ?? "pending", sequence++]);
    return { userId, stockId, groupId: group.rows[0].id as string, levelId: level.rows[0].id as string, channelId: channel.rows[0].id as string, historyId: history.rows[0].id as string, deliveryId: delivery.rows[0].id as string };
  }

  async function stored(id: string) {
    return (await pool.query("select status,attempts,last_error from notification_deliveries where id=$1", [id])).rows[0];
  }

  it("sends active plans even when the stock has no group", async () => {
    const f = await fixture({ ungrouped: true });
    const send = vi.fn(async () => {});
    expect(await dispatchPendingDeliveries(pool, () => ({ send }))).toEqual({ claimed: 1, sent: 1, failed: 0, dead: 0, skipped: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await stored(f.deliveryId)).toMatchObject({ status: "sent", attempts: 1, last_error: null });
  });

  it("does not treat another user's follow as the recipient's follow", async () => {
    const owner = await fixture({ watched: false });
    const other = await fixture();
    await pool.query("insert into watchlist_stocks(user_id,stock_id,watchlist_id) values($1,$2,$3)", [other.userId, owner.stockId, other.groupId]);
    // Keep the other user's own delivery out of this dispatch.
    await pool.query("update notification_deliveries set next_attempt_at=now()+interval '1 hour' where id=$1", [other.deliveryId]);
    const send = vi.fn(async () => {});
    expect((await dispatchPendingDeliveries(pool, () => ({ send }))).skipped).toBe(1);
    expect(send).not.toHaveBeenCalled();
    expect((await stored(owner.deliveryId)).last_error).toContain("取消自选");
  });

  it("skips a failed retry when its plan was paused or deleted", async () => {
    const paused = await fixture({ status: "failed", planActive: false });
    const deleted = await fixture();
    await pool.query("delete from buy_levels where id=$1", [deleted.levelId]);
    const send = vi.fn(async () => {});
    expect((await dispatchPendingDeliveries(pool, () => ({ send }))).skipped).toBe(2);
    expect(send).not.toHaveBeenCalled();
    expect((await stored(paused.deliveryId)).last_error).toContain("买入档位");
    expect((await stored(deleted.deliveryId)).last_error).toContain("买入档位");
  });

  it("rechecks stocks after the batch was claimed", async () => {
    const first = await fixture();
    const second = await fixture();
    const send = vi.fn(async () => {
      await pool.query("delete from watchlist_stocks where user_id=$1 and stock_id=$2", [second.userId, second.stockId]);
    });
    expect(await dispatchPendingDeliveries(pool, () => ({ send }))).toMatchObject({ claimed: 2, sent: 1, skipped: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await stored(first.deliveryId)).status).toBe("sent");
    expect((await stored(second.deliveryId)).last_error).toContain("取消自选");
  });

  it("preserves cancellation performed after claiming instead of sending or overwriting it", async () => {
    await fixture();
    const second = await fixture();
    const send = vi.fn(async () => {
      await pool.query("update notification_deliveries set status='skipped',last_error='用户取消投递' where id=$1", [second.deliveryId]);
    });
    expect(await dispatchPendingDeliveries(pool, () => ({ send }))).toMatchObject({ claimed: 2, sent: 1, skipped: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await stored(second.deliveryId)).toMatchObject({ status: "skipped", last_error: "用户取消投递" });
  });

  it("skips ignored historical events even when their old queue rows were not cancelled", async () => {
    const f = await fixture({ status: "failed" });
    await pool.query("update alert_history set resolution='dismissed' where id=$1",[f.historyId]);
    const send = vi.fn(async () => {});
    expect(await dispatchPendingDeliveries(pool, () => ({send}))).toMatchObject({claimed:1,sent:0,skipped:1});
    expect(send).not.toHaveBeenCalled();
    expect(await stored(f.deliveryId)).toMatchObject({status:"skipped",last_error:DISMISSED_DELIVERY_REASON});
    expect((await pool.query("select resolution from alert_history where id=$1",[f.historyId])).rows[0].resolution).toBe("dismissed");
  });

  it("rechecks ignore after a batch is claimed and keeps a later undo from reviving the push", async () => {
    await fixture();
    const second = await fixture();
    const send = vi.fn(async () => {
      await pool.query("update alert_history set resolution='dismissed' where id=$1",[second.historyId]);
    });
    expect(await dispatchPendingDeliveries(pool, () => ({send}))).toMatchObject({claimed:2,sent:1,skipped:1});
    expect(send).toHaveBeenCalledTimes(1);
    expect(await stored(second.deliveryId)).toMatchObject({status:"skipped",last_error:DISMISSED_DELIVERY_REASON});
    await pool.query("update alert_history set resolution='pending' where id=$1",[second.historyId]);
    expect((await dispatchPendingDeliveries(pool, () => ({send}))).claimed).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("serializes an in-flight provider send with ignore and retains its true sent outcome", async () => {
    const f = await fixture();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => {entered=resolve;});
    const pending = new Promise<void>(resolve => {release=resolve;});
    const sender = dispatchPendingDeliveries(pool, () => ({send: async () => {entered(); await pending;}}));
    const client = await pool.connect();
    try {
      await started;
      await client.query("begin");
      await client.query("set local lock_timeout='100ms'");
      await expect(client.query("update alert_history set resolution='dismissed' where id=$1",[f.historyId]))
        .rejects.toMatchObject({code:"55P03"});
      await client.query("rollback");
      release();
      expect((await sender).sent).toBe(1);
      await client.query("begin");
      await client.query("update alert_history set resolution='dismissed' where id=$1",[f.historyId]);
      await client.query("update notification_deliveries set status='skipped',last_error=$2 where alert_history_id=$1 and status <> 'sent'",[f.historyId,DISMISSED_DELIVERY_REASON]);
      await client.query("commit");
      expect(await stored(f.deliveryId)).toMatchObject({status:"sent",last_error:null});
    } finally {
      release();
      await client.query("rollback");
      await sender;
      client.release();
    }
  });

  it("keeps channel and signal-age guards for a watched active plan", async () => {
    const disabled = await fixture();
    const expired = await fixture();
    await pool.query("update notification_channels set enabled=false where id=$1", [disabled.channelId]);
    await pool.query("update alert_history set triggered_at=now()-interval '2 days' where id=$1", [expired.historyId]);
    const send = vi.fn(async () => {});
    expect((await dispatchPendingDeliveries(pool, () => ({ send }))).skipped).toBe(2);
    expect(send).not.toHaveBeenCalled();
    expect((await stored(disabled.deliveryId)).last_error).toContain("通知渠道");
    expect((await stored(expired.deliveryId)).last_error).toContain("24小时");
  });

  it("stops subsequent retries after unfollowing without sending a second time", async () => {
    const f = await fixture();
    const send = vi.fn(async () => { throw new Error("temporary provider failure"); });
    expect((await dispatchPendingDeliveries(pool, () => ({ send }))).failed).toBe(1);
    await pool.query("delete from watchlist_stocks where user_id=$1 and stock_id=$2", [f.userId, f.stockId]);
    await pool.query("update notification_deliveries set next_attempt_at=now() where id=$1", [f.deliveryId]);
    expect((await dispatchPendingDeliveries(pool, () => ({ send }))).skipped).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await stored(f.deliveryId)).status).toBe("skipped");
  });
});
