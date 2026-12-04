import type { Pool } from "pg";
import { DISMISSED_DELIVERY_REASON, type NotificationProvider } from "@dividend-radar/core/notifications";
import { deliverySkipReason, resolveDeliveryOutcome } from "./delivery-policy.ts";

export interface DeliveryProviderFactory {
  (channel: string, target: string): NotificationProvider | null;
}

interface ClaimedDelivery {
  id: string;
  channel: string;
  target: string;
  payload: { title: string; body: string; group?: string };
  attempts: number;
  max_attempts: number;
  user_id: string;
  channel_id: string | null;
  alert_history_id: string;
}

export interface DispatchResult {
  claimed: number;
  sent: number;
  failed: number;
  dead: number;
  skipped: number;
}

export interface DispatchOptions {
  batchSize?: number;
  staleSendingMinutes?: number;
}

export async function dispatchPendingDeliveries(
  pool: Pool,
  factory: DeliveryProviderFactory,
  options: DispatchOptions = {},
): Promise<DispatchResult> {
  const result: DispatchResult = { claimed: 0, sent: 0, failed: 0, dead: 0, skipped: 0 };
  const client = await pool.connect();
  try {
    await client.query(
      `update public.notification_deliveries
          set status = 'failed', next_attempt_at = now(), updated_at = now()
        where status = 'sending' and updated_at < now() - ($1::int * interval '1 minute')`,
      [options.staleSendingMinutes ?? 10],
    );

    await client.query("begin");
    let claimed: ClaimedDelivery[] = [];
    try {
      const rows = await client.query<ClaimedDelivery>(
        `select id, channel, target, payload, attempts, max_attempts, user_id, channel_id, alert_history_id
           from public.notification_deliveries
          where (status = 'pending' or status = 'failed') and next_attempt_at <= now()
          order by created_at
          limit $1
          for update skip locked`,
        [options.batchSize ?? 20],
      );
      claimed = rows.rows;
      if (claimed.length > 0) {
        await client.query(
          `update public.notification_deliveries
              set status = 'sending', attempts = attempts + 1, updated_at = now()
            where id = any($1::uuid[])`,
          [claimed.map((row) => row.id)],
        );
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }

    result.claimed = claimed.length;

    for (const row of claimed) {
      const attempts = row.attempts + 1;
      await client.query("begin");
      try {
        // Serialize cancellation with provider invocation. Lock history before
        // delivery (same order as resolve), and keep the short provider timeout
        // inside this transaction so a completed ignore cannot race a later send.
        await client.query("select id from alert_history where id = $1 and user_id = $2 for update", [row.alert_history_id, row.user_id]);
        // A delivery can have been claimed before a user unfollowed the stock or
        // paused its plan. Recheck immediately before invoking an external sender.
        const eligibility = await client.query<{
          active: boolean; watched: boolean; plan_active: boolean; triggered_at: Date; resolution: string;
        }>(
          `select h.triggered_at, h.resolution, exists(
             select 1 from notification_channels c
             where c.id = $1 and c.user_id = $2 and c.enabled and c.channel = $3 and c.target = $4
           ) as active, exists(
             select 1 from watchlist_stocks w
             where w.user_id = $2 and w.stock_id = h.stock_id and w.enabled
           ) as watched, exists(
             select 1 from buy_levels l
             where l.id = h.buy_level_id and l.user_id = $2 and l.stock_id = h.stock_id and l.enabled
           ) as plan_active
           from alert_history h join notification_deliveries d
             on d.alert_history_id = h.id and d.user_id = h.user_id
           where h.id = $5 and h.user_id = $2 and d.id = $6
             and d.status = 'sending' and d.attempts = $7
           for update of d`,
          [row.channel_id, row.user_id, row.channel, row.target, row.alert_history_id, row.id, attempts],
        );
        const current = eligibility.rows[0];
        const skipReason = !current ? "原提醒已不存在或投递已取消，停止投递"
          : current.resolution === "dismissed" ? DISMISSED_DELIVERY_REASON
          : !current.watched ? "股票已取消自选，停止买入提醒投递"
          : !current.plan_active ? "买入档位已暂停或删除，停止旧提醒投递"
          : deliverySkipReason(current.active, current.triggered_at);
        if (skipReason) {
          await client.query(
            "update notification_deliveries set status = 'skipped', last_error = $2, updated_at = now() where id = $1 and user_id = $3 and status = 'sending' and attempts = $4",
            [row.id, skipReason, row.user_id, attempts],
          );
          result.skipped += 1;
          await client.query("commit");
          continue;
        }
        let provider: NotificationProvider | null = null;
        try {
          provider = factory(row.channel, row.target);
        } catch {
          provider = null;
        }

        let error: string | null = null;
        if (provider) {
          try {
            await provider.send({
              title: row.payload.title,
              body: row.payload.body,
              group: row.payload.group,
            });
          } catch (sendError) {
            error = sendError instanceof Error ? sendError.message : "未知投递错误";
          }
        }

        const outcome = resolveDeliveryOutcome({
          attempts,
          maxAttempts: row.max_attempts,
          providerAvailable: provider !== null,
          error,
        });
        const delayMinutes = outcome.status === "failed" ? outcome.delayMinutes : null;

        const saved = await client.query(
          `update public.notification_deliveries
              set status = $2,
                  last_error = $3,
                  sent_at = case when $2 = 'sent' then now() else sent_at end,
                  next_attempt_at = case
                    when $4::int is null then next_attempt_at
                    else now() + ($4::int * interval '1 minute')
                  end,
                  updated_at = now()
            where id = $1 and user_id = $5 and status = 'sending' and attempts = $6`,
          [row.id, outcome.status, outcome.lastError, delayMinutes, row.user_id, attempts],
        );
        if (saved.rowCount) result[outcome.status] += 1;
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
  } finally {
    client.release();
  }

  return result;
}
