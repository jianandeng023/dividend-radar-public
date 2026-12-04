import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import {
  alertHistoryScopeSchema,
  createNotificationChannelSchema,
  deliveryFilterSchema,
  notificationSettingsSchema,
  resolveAlertSchema,
  serverChanSendKeySchema,
  testNotificationSchema,
  uuidSchema,
} from "@dividend-radar/contracts";
import { DISMISSED_DELIVERY_REASON } from "@dividend-radar/core/notifications";
import { createNotificationProvider } from "@dividend-radar/core/notification-providers";
import { deliveryPresentation, type DeliveryEligibility } from "../services/delivery-presentation.ts";

interface DeliveryDetail extends Omit<DeliveryEligibility, "providerAvailable"> {
  id: string; channel: string; target: string;
  createdAt: Date; [key: string]: unknown;
}
const DELIVERY_DETAILS = `select d.id, d.channel, d.target, d.status, d.attempts, d.max_attempts as "maxAttempts",
  d.last_error as "lastError", d.next_attempt_at as "nextAttemptAt", d.sent_at as "sentAt", d.created_at as "createdAt",
  h.id as "alertHistoryId", coalesce(s.name, s.symbol) as "stockName", l.name as "levelName",
  h.resolution, h.triggered_at as "triggeredAt",
  exists(select 1 from notification_channels c where c.id=d.channel_id and c.user_id=d.user_id
    and c.enabled and c.channel=d.channel and c.target=d.target) as "channelActive",
  exists(select 1 from watchlist_stocks w where w.user_id=d.user_id and w.stock_id=h.stock_id and w.enabled) as watched,
  coalesce(l.enabled,false) as "planActive"
  from notification_deliveries d join alert_history h on h.id=d.alert_history_id and h.user_id=d.user_id
  join stocks s on s.id=h.stock_id
  left join buy_levels l on l.id=h.buy_level_id and l.user_id=d.user_id and l.stock_id=h.stock_id`;
const presentDelivery = (row: DeliveryDetail) => {
  const { resolution, triggeredAt, channelActive, watched, planActive, ...delivery } = row;
  return { ...delivery, ...deliveryPresentation({ ...row,
    providerAvailable: createNotificationProvider(row.channel, row.target, process.env.BARK_DEVICE_KEY) !== null }) };
};

export function notificationRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();

  router.get("/channels", async (req, res) => {
    const result = await pool.query(
      `select id, channel, target, enabled, min_level as "minLevel", created_at as "createdAt", tested_at as "testedAt", confirmed_at as "confirmedAt"
         from notification_channels where user_id = $1 order by created_at`,
      [req.session.userId],
    );
    res.json({ channels: result.rows });
  });

  router.post("/channels", requireOrigin, async (req, res) => {
    const parsed = createNotificationChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "渠道信息无效" });
      return;
    }
    if (parsed.data.channel !== "bark" && parsed.data.channel !== "serverchan") {
      res.status(422).json({ error: "目前支持添加微信和 Bark（iOS）渠道" });
      return;
    }
    if (parsed.data.channel === "serverchan" && !serverChanSendKeySchema.safeParse(parsed.data.target).success) {
      res.status(400).json({ error: "请填写以 SCT 开头的 Server酱 Turbo SendKey" });
      return;
    }
    try {
      const result = await pool.query(
        `insert into notification_channels (user_id, channel, target, enabled, min_level)
         values ($1, $2, $3, $4, $5)
         returning id, channel, target, enabled, min_level as "minLevel", created_at as "createdAt", tested_at as "testedAt", confirmed_at as "confirmedAt"`,
        [req.session.userId, parsed.data.channel, parsed.data.target, parsed.data.enabled, parsed.data.minLevel],
      );
      res.status(201).json({ channel: result.rows[0] });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "该渠道已存在" });
        return;
      }
      throw error;
    }
  });

  router.delete("/channels/:id", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: "渠道信息无效" });
      return;
    }
    const result = await pool.query(
      "delete from notification_channels where id = $1 and user_id = $2",
      [req.params.id, req.session.userId],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: "渠道不存在" });
      return;
    }
    res.status(204).end();
  });


  router.patch("/channels/:id", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: "渠道信息无效" });
      return;
    }
    const parsed = notificationSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "渠道设置无效" });
      return;
    }
    const result = await pool.query(
      `update notification_channels
          set enabled = coalesce($3, enabled), min_level = coalesce($4, min_level)
        where id = $1 and user_id = $2
        returning id, channel, target, enabled, min_level as "minLevel", created_at as "createdAt", tested_at as "testedAt", confirmed_at as "confirmedAt"`,
      [req.params.id, req.session.userId, parsed.data.enabled ?? null, parsed.data.minLevel ?? null],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: "渠道不存在" });
      return;
    }
    res.json({ channel: result.rows[0] });
  });

  router.post("/test", requireOrigin, async (req, res) => {
    const parsed = testNotificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "测试渠道信息无效" });
      return;
    }
    const provider = createNotificationProvider(
      parsed.data.channel,
      parsed.data.target,
      process.env.BARK_DEVICE_KEY,
    );
    if (!provider) {
      res.status(422).json({ error: "该渠道尚未实现或缺少凭据，暂时无法发送测试提醒" });
      return;
    }
    try {
      await provider.send({
        title: "股息雷达 · 测试提醒",
        body: "收到这条消息，说明关闭网页后也能收到买入提醒。",
        group: "Dividend Radar",
      });
      await pool.query("update notification_channels set tested_at = now(), confirmed_at = null where user_id = $1 and channel = $2 and target = $3", [req.session.userId, parsed.data.channel, parsed.data.target]);
      res.json({ ok: true, channel: parsed.data.channel });
    } catch {
      res.status(502).json({ error: parsed.data.channel === "serverchan"
        ? "微信测试发送失败，请检查 SendKey、Server酱额度和服务器连接。"
        : "测试提醒发送失败，请检查 Bark 设备密钥和服务器连接后重试。" });
    }
  });

  router.post("/channels/:id/confirm", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) { res.status(400).json({ error: "渠道信息无效" }); return; }
    const saved = await pool.query("update notification_channels set confirmed_at = now() where id = $1 and user_id = $2 and enabled and tested_at is not null returning id", [req.params.id, req.session.userId]);
    if (!saved.rowCount) { res.status(409).json({ error: "请先启用渠道并发送测试提醒，再确认手机收到" }); return; }
    res.status(204).end();
  });

  router.post("/deliveries/:id/retry", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) { res.status(400).json({ error: "投递信息无效" }); return; }
    const client = await pool.connect();
    try {
      await client.query("begin");
      // Match ignore/dispatcher lock order: history first, then delivery.
      await client.query(`select h.id from alert_history h where h.user_id=$2 and h.id=(
        select alert_history_id from notification_deliveries where id=$1 and user_id=$2) for update`, [req.params.id, req.session.userId]);
      const details = await client.query<DeliveryDetail>(`${DELIVERY_DETAILS} where d.id=$1 and d.user_id=$2 for update of d`, [req.params.id, req.session.userId]);
      const delivery = details.rows[0] && presentDelivery(details.rows[0]);
      if (!delivery?.canRetry) {
        await client.query("rollback");
        res.status(409).json({ error: delivery?.retryUnavailableReason ?? "记录不存在或不可重试，请刷新投递记录" }); return;
      }
      await client.query(`update notification_deliveries set status='pending', attempts=0,
        next_attempt_at=now(), updated_at=now(), last_error=null where id=$1 and user_id=$2`, [req.params.id, req.session.userId]);
      await client.query("commit");
      res.status(204).end();
    } catch (error) { await client.query("rollback"); throw error; }
    finally { client.release(); }
  });

  router.get("/deliveries", async (req, res) => {
    const filter = deliveryFilterSchema.safeParse(req.query.status ?? "all");
    const cursor = uuidSchema.nullable().safeParse(req.query.cursor ?? null);
    if (!filter.success || !cursor.success) { res.status(400).json({error:"投递记录筛选或翻页参数无效"}); return; }
    const statuses = filter.data === "all" ? null : filter.data === "attention" ? ["failed", "dead", "skipped"] : [filter.data];
    const pageSize = 20;
    const result = await pool.query<DeliveryDetail>(`${DELIVERY_DETAILS}
      where d.user_id = $1 and ($2::text[] is null or d.status=any($2::text[]))
        and ($3::uuid is null or (d.created_at,d.id)<(
          select anchor.created_at,anchor.id from notification_deliveries anchor where anchor.user_id=$1 and anchor.id=$3))
      order by d.created_at desc,d.id desc limit $4`, [req.session.userId, statuses, cursor.data, pageSize + 1]);
    const page = result.rows.slice(0, pageSize);
    res.set("Cache-Control", "private, no-store").json({ deliveries: page.map(presentDelivery), nextCursor: result.rows.length > pageSize ? page.at(-1)!.id : null });
  });

  router.get("/alerts", async (req, res) => {
    const scope = alertHistoryScopeSchema.safeParse(req.query.scope ?? "history");
    const cursor = uuidSchema.nullable().safeParse(req.query.cursor ?? null);
    if (!scope.success || !cursor.success) {
      res.status(400).json({ error: "提醒列表筛选或翻页参数无效" });
      return;
    }
    const pageSize = 20;
    const resolutions = {
      pending: ["pending", "later"],
      history: null,
      review: ["executed"],
    }[scope.data];
    const result = await pool.query(
      `select h.id, h.stock_id as "stockId", coalesce(s.name, s.symbol) as "stockName", s.symbol,
              l.name as "levelName", h.notification_kind as "notificationKind", h.price::float8, h.dividend_yield::float8 as "dividendYield",
              h.sustainable_dps::float8 as "sustainableDps", h.message, h.quote_source as "quoteSource",
              h.triggered_at as "triggeredAt", h.read_at as "readAt", h.resolution,
              h.resolution_note as "resolutionNote", h.resolved_at as "resolvedAt", h.snoozed_until as "snoozedUntil"
         from alert_history h
         join stocks s on s.id = h.stock_id
         left join buy_levels l on l.id = h.buy_level_id and l.user_id = h.user_id and l.stock_id = h.stock_id
        where h.user_id = $1 and h.resolution <> 'dismissed'
          and ($2::text[] is null or h.resolution = any($2::text[]))
          and ($3::uuid is null or (h.triggered_at, h.id) < (
            select anchor.triggered_at, anchor.id from alert_history anchor
             where anchor.user_id = $1 and anchor.id = $3
          ))
        order by h.triggered_at desc, h.id desc
        limit $4`,
      [req.session.userId, resolutions, cursor.data, pageSize + 1],
    );
    const history = result.rows.slice(0, pageSize);
    res.json({ history, nextCursor: result.rows.length > pageSize ? history.at(-1)!.id : null });
  });

  router.patch("/alerts/:id/resolve", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: "提醒信息无效" });
      return;
    }
    const parsed = resolveAlertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "处理方式无效" });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      // This update locks the history row, matching the dispatcher's per-alert
      // send lock. A send already handed to its provider finishes first; an
      // ignore that wins the lock prevents every later send of this event.
      const result = await client.query(
        `update alert_history
            set resolution = $3,
                resolution_note = case when $6::boolean then $4 else resolution_note end,
                snoozed_until = case when $3::text <> 'later' then null
                  when $7::boolean then $5::timestamptz else snoozed_until end,
                resolved_at = case when $3::text = 'pending' then null else now() end
          where id = $1 and user_id = $2
          returning id, resolution, resolution_note as "resolutionNote", resolved_at as "resolvedAt", snoozed_until as "snoozedUntil"`,
        [req.params.id, req.session.userId, parsed.data.resolution, parsed.data.note || null, parsed.data.snoozedUntil ?? null,
          parsed.data.note !== undefined, parsed.data.snoozedUntil !== undefined],
      );
      if (!result.rowCount) {
        await client.query("rollback");
        res.status(404).json({ error: "提醒不存在" });
        return;
      }
      if (parsed.data.resolution === "dismissed") {
        await client.query(
          `update notification_deliveries set status = 'skipped', last_error = $3, updated_at = now()
            where alert_history_id = $1 and user_id = $2
              and status in ('pending', 'failed', 'sending', 'dead', 'skipped')`,
          [req.params.id, req.session.userId, DISMISSED_DELIVERY_REASON],
        );
      }
      await client.query("commit");
      res.json({ alert: result.rows[0] });
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });

  return router;
}
