import type { PoolClient } from "pg";
import type { AlertHistoryEntry, AlertStateRecord, MonitorRepository, MonitoredStock, PersistedAlertState } from "@dividend-radar/core/monitor";
import type { DecimalInput } from "@dividend-radar/core/dividend";
import type { Quote } from "@dividend-radar/core/providers/quote";
import { DPS_MAX_AGE_MS } from "@dividend-radar/core/market-data";

function key(userId: string, stockId: string): string {
  return `${userId}:${stockId}`;
}

export class PostgresMonitorRepository implements MonitorRepository {
  private readonly savedQuoteStockIds = new Set<string>();

  constructor(private readonly client: PoolClient) {}

  async listEnabledStocks(): Promise<MonitoredStock[]> {
    const stocks = await this.client.query(
      `select distinct w.user_id, s.id as stock_id, s.symbol, s.exchange, s.name, d.sustainable_dps, d.dps_updated_at, d.dps_refresh_error
         from watchlist_stocks w join stocks s on s.id = w.stock_id
         left join dividend_profiles d on d.user_id = w.user_id and d.stock_id = w.stock_id
        where w.enabled`,
    );
    const levels = await this.client.query(
      `select b.id, b.user_id, b.stock_id, b.name, b.target_yield, b.target_amount, b.sort_order, b.enabled
         from buy_levels b where exists (
           select 1 from watchlist_stocks w where w.user_id = b.user_id and w.stock_id = b.stock_id and w.enabled
         )`,
    );
    const states = await this.client.query(
      `select a.id, a.user_id, a.stock_id, a.buy_level_id, a.state, a.last_yield, a.last_triggered_at, a.rearmed_at
         from alert_states a where exists (
           select 1 from watchlist_stocks w where w.user_id = a.user_id and w.stock_id = a.stock_id and w.enabled
         )`,
    );
    const levelsByStock = new Map<string, MonitoredStock["buyLevels"]>();
    const statesByStock = new Map<string, AlertStateRecord[]>();
    for (const row of levels.rows) {
      const entries = [...(levelsByStock.get(key(row.user_id, row.stock_id)) ?? [])];
      entries.push({ id: row.id, name: row.name, targetYield: row.target_yield, targetAmount: row.target_amount, sortOrder: row.sort_order, enabled: row.enabled });
      levelsByStock.set(key(row.user_id, row.stock_id), entries);
    }
    for (const row of states.rows) {
      const entries = statesByStock.get(key(row.user_id, row.stock_id)) ?? [];
      entries.push({ id: row.id, userId: row.user_id, stockId: row.stock_id, buyLevelId: row.buy_level_id, state: row.state, lastYield: row.last_yield === null ? null : Number(row.last_yield), lastTriggeredAt: row.last_triggered_at?.toISOString() ?? null, rearmedAt: row.rearmed_at?.toISOString() ?? null });
      statesByStock.set(key(row.user_id, row.stock_id), entries);
    }
    return stocks.rows.map((row) => ({
      userId: row.user_id, stockId: row.stock_id, symbol: `${row.symbol}.${row.exchange}`, name: row.name,
      sustainableDps: row.sustainable_dps, buyLevels: levelsByStock.get(key(row.user_id, row.stock_id)) ?? [],
      dpsUpdatedAt: row.dps_updated_at?.toISOString() ?? null, dpsRefreshError: row.dps_refresh_error,
      alertStates: statesByStock.get(key(row.user_id, row.stock_id)) ?? [],
    }));
  }

  async saveQuoteSnapshot(stockId: string, quote: Quote): Promise<void> {
    // The same stock can appear once per user; one snapshot per cycle is enough.
    if (this.savedQuoteStockIds.has(stockId)) return;
    this.savedQuoteStockIds.add(stockId);
    await this.client.query("insert into quote_snapshots (stock_id, price, quote_source, quoted_at) values ($1, $2, $3, $4)", [stockId, quote.price, quote.source, quote.timestamp]);
  }

  async saveAlertTransition(
    state: PersistedAlertState,
    history: AlertHistoryEntry | null,
    expected: { targetYield: DecimalInput; targetAmount: DecimalInput; sustainableDps: DecimalInput },
  ): Promise<boolean | { saved: boolean; historyRecorded: boolean }> {
    await this.client.query("begin");
    try {
      const current = await this.client.query(
        `select l.id from buy_levels l join dividend_profiles d on d.user_id = l.user_id and d.stock_id = l.stock_id
          where l.id = $1 and l.user_id = $2 and l.stock_id = $3 and l.enabled
            and l.target_yield = $4 and l.target_amount = $5 and d.sustainable_dps = $6
            and d.dps_refresh_error is null and d.dps_updated_at <= now() + interval '1 minute'
            and d.dps_updated_at >= now() - ($7::bigint * interval '1 millisecond')
            and exists (select 1 from watchlist_stocks w where w.user_id = l.user_id and w.stock_id = l.stock_id and w.enabled)
          for update of l, d`,
        [state.buyLevelId, state.userId, state.stockId, String(expected.targetYield), String(expected.targetAmount), String(expected.sustainableDps), DPS_MAX_AGE_MS],
      );
      if (!current.rowCount) {
        await this.client.query("rollback");
        return false;
      }
      const membership = await this.client.query(
        "select id from watchlist_stocks where user_id = $1 and stock_id = $2 and enabled for update",
        [state.userId, state.stockId],
      );
      if (!membership.rowCount) {
        await this.client.query("rollback");
        return false;
      }
      // The level row is locked above, so concurrent workers serialize the
      // lookup and insertion for this user/stock/level in the same transaction.
      const kind = history?.kind ?? (history?.notificationTitle?.includes("接近") ? "approaching" : "triggered");
      let suppressed = false;
      if (history && kind === "approaching") {
        const existing = await this.client.query(
          `select 1 from alert_history
           where user_id=$1 and stock_id=$2 and buy_level_id=$3
             and (notification_kind='approaching' or notification_kind is null)
             and triggered_at >= (($4::timestamptz at time zone 'Asia/Shanghai')::date::timestamp at time zone 'Asia/Shanghai')
             and triggered_at < ((($4::timestamptz at time zone 'Asia/Shanghai')::date + 1)::timestamp at time zone 'Asia/Shanghai')
           limit 1`,
          [history.userId, history.stockId, history.buyLevelId, history.triggeredAt],
        );
        // Unknown legacy kinds are conservatively considered already notified
        // for that day; this never suppresses a triggered alert.
        suppressed = Boolean(existing.rowCount);
      }
      if (history && !suppressed) {
        const inserted = await this.client.query<{ id: string; message: string }>(
          `insert into alert_history (user_id, stock_id, buy_level_id, price, dividend_yield, sustainable_dps, message, quote_source, triggered_at, notification_kind)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           returning id, message`,
          [history.userId, history.stockId, history.buyLevelId, history.price, history.dividendYield, history.sustainableDps, history.message, history.quoteSource, history.triggeredAt, kind],
        );
        const alertHistoryId = inserted.rows[0]?.id;
        if (alertHistoryId) {
          // Same transaction as the alert history row: a crash can never leave a
          // triggered alert without an outbound delivery record.
          const channels = await this.client.query<{ id: string; channel: string; target: string; min_level: string }>(
            `select id, channel, target, min_level from notification_channels
              where user_id = $1 and enabled`,
            [history.userId],
          );
          for (const channel of channels.rows) {
            if (kind === "approaching" && channel.min_level === "triggered") continue;
            const payload = JSON.stringify({
              title: (channel.channel === "serverchan" && history.notificationTitle) || "股息雷达买入提醒",
              body: inserted.rows[0].message,
              group: "Dividend Radar",
            });
            await this.client.query(
              `insert into notification_deliveries (user_id, alert_history_id, channel_id, channel, target, payload)
               values ($1, $2, $3, $4, $5, $6::jsonb)
               on conflict (alert_history_id, channel, target) do nothing`,
              [history.userId, alertHistoryId, channel.id, channel.channel, channel.target, payload],
            );
          }
        }
      }
      await this.client.query(
        `insert into alert_states (user_id, stock_id, buy_level_id, state, last_yield, last_triggered_at, rearmed_at)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (user_id, stock_id, buy_level_id) do update set
           state = excluded.state, last_yield = excluded.last_yield,
           last_triggered_at = excluded.last_triggered_at, rearmed_at = excluded.rearmed_at`,
        [state.userId, state.stockId, state.buyLevelId, state.state, state.lastYield, state.lastTriggeredAt, state.rearmedAt],
      );
      await this.client.query("commit");
      return suppressed ? { saved: true, historyRecorded: false } : true;
    } catch (error) {
      await this.client.query("rollback");
      throw error;
    }
  }
}
