import { Router } from "express";
import type { Pool } from "pg";
import { dashboardRowsSchema } from "@dividend-radar/contracts";
import { calculateLedger, type LedgerEntry } from "@dividend-radar/core/ledger";
import { buildDashboardView } from "../services/dashboard-view.ts";

export function dashboardRoutes(pool: Pool) {
  const router = Router();
  router.get("/", async (req, res) => {
    const userId = req.session.userId;
    const client = await pool.connect();
    try {
      await client.query("begin isolation level repeatable read read only");
      const membershipResult = await client.query(
        "select stock_id, watchlist_id from watchlist_stocks where user_id = $1 and enabled order by sort_order, id", [userId],
      );
      const memberships = membershipResult.rows;
      const history = await client.query(
        "select id, stock_id, buy_level_id, notification_kind, price, dividend_yield, sustainable_dps, message, quote_source, triggered_at, read_at, resolution, resolution_note, resolved_at, snoozed_until from alert_history where user_id = $1 order by triggered_at desc, id desc limit 50",
        [userId],
      );
      const counts = await client.query<{ unread: number; pending: number }>(
        `select (select count(*) from alert_history where user_id = $1 and read_at is null and resolution <> 'dismissed')::integer as unread,
                (select count(*) from alert_history where user_id = $1 and resolution in ('pending', 'later'))::integer as pending`,
        [userId],
      );
      const stockIds = [...new Set(memberships.map((membership) => membership.stock_id))];
      const historyStockIds = [...new Set([...stockIds, ...history.rows.map((item) => item.stock_id)])];
      const stocks = await client.query(
        "select id, symbol, exchange, name from stocks where id = any($1::uuid[])",
        [historyStockIds],
      );
      const historyData = {
        history: history.rows,
        unreadCount: counts.rows[0].unread,
        pendingCount: counts.rows[0].pending,
      };
      let rows: unknown;

      if (memberships.length === 0) {
        rows = {
          memberships: [], stocks: stocks.rows, watchlists: [], profiles: [], positions: [],
          levels: [], snapshots: [], alertStates: [], ...historyData,
        };
      } else {
        const watchlistIds = [...new Set(memberships.map((membership) => membership.watchlist_id).filter(Boolean))];
        const watchlists = await client.query("select id, name from watchlists where user_id = $1 and id = any($2::uuid[])", [userId, watchlistIds]);
        const profiles = await client.query("select stock_id, auto_dps, sustainable_dps, dps_note, dps_updated_at, dps_refresh_error from dividend_profiles where user_id = $1 and stock_id = any($2::uuid[])", [userId, stockIds]);
        const positions = await client.query(`select p.stock_id, p.shares::text, p.average_cost::text, p.target_amount::text,
          case when a.stock_id is null then p.shares else a.opening_shares end::text as opening_shares,
          case when a.stock_id is null then p.average_cost else a.opening_average_cost end::text as opening_average_cost
          from positions p left join investment_accounts a on a.user_id=p.user_id and a.stock_id=p.stock_id
          where p.user_id = $1 and p.stock_id = any($2::uuid[])`, [userId, stockIds]);
        const entries = await client.query(`select stock_id,kind,shares::text,price::text,fee::text,amount::text
          from investment_entries where user_id=$1 and stock_id=any($2::uuid[]) and voided_at is null
          order by occurred_on,sequence_at,created_at,id`, [userId, stockIds]);
        const entriesByStock = new Map<string, LedgerEntry[]>();
        for (const entry of entries.rows) {
          const records = entriesByStock.get(entry.stock_id) ?? [];
          records.push(entry);
          entriesByStock.set(entry.stock_id, records);
        }
        for (const position of positions.rows) {
          const balance = calculateLedger({shares: position.opening_shares, averageCost: position.opening_average_cost}, entriesByStock.get(position.stock_id) ?? []);
          position.net_investment = balance.netInvestment;
          position.diluted_cost = balance.dilutedCost;
          position.sell_adjusted_cost = balance.sellAdjustedCost;
        }
        const levels = await client.query("select id, stock_id, name, target_yield, target_amount, sort_order, enabled from buy_levels where user_id = $1 and stock_id = any($2::uuid[])", [userId, stockIds]);
        const snapshots = await client.query("select distinct on (stock_id) stock_id, price, quote_source, quoted_at from quote_snapshots where stock_id = any($1::uuid[]) order by stock_id, quoted_at desc, id desc", [stockIds]);
        const alertStates = await client.query("select stock_id, buy_level_id, state, last_yield::float8, last_triggered_at, rearmed_at from alert_states where user_id = $1 and stock_id = any($2::uuid[])", [userId, stockIds]);
        rows = {
          memberships,
          stocks: stocks.rows,
          watchlists: watchlists.rows,
          profiles: profiles.rows,
          positions: positions.rows,
          levels: levels.rows,
          snapshots: snapshots.rows,
          alertStates: alertStates.rows,
          ...historyData,
        };
      }
      await client.query("commit");

      // pg returns numeric as string and timestamptz as Date; normalise before
      // validating against the shared zod contract.
      const parsed = dashboardRowsSchema.parse(JSON.parse(JSON.stringify(rows)));
      res.json(buildDashboardView(parsed));
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });
  return router;
}
