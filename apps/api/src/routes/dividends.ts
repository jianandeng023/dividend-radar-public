import { Router } from "express";
import type { Pool } from "pg";

/** Market evidence is global, but every result is restricted to the session's stocks. */
export function dividendRoutes(pool: Pool) {
  const router = Router();
  router.get("/", async (req, res) => {
    const userId = req.session.userId!;
    const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const visible = `exists(select 1 from watchlist_stocks w where w.user_id = $1 and w.stock_id = s.id)
      or exists(select 1 from positions p where p.user_id = $1 and p.stock_id = s.id)`;
    const [events, changes, coverage] = await Promise.all([
      pool.query(
        `select e.id, s.id as "stockId", s.symbol || '.' || s.exchange as symbol, s.name,
           e.per_share::float8 as "perShare", e.ex_dividend_date::text as "exDividendDate",
           e.record_date::text as "recordDate", e.payment_date::text as "paymentDate", e.payment_date_source_url as "paymentDateSourceUrl", e.source, e.source_url as "sourceUrl",
           e.per_share > 0 and e.per_share < 'Infinity'::numeric and exists (
             select 1 from dividend_events candidate
              where candidate.stock_id = e.stock_id and candidate.ex_dividend_date = e.ex_dividend_date
                and candidate.is_current and candidate.per_share > 0 and candidate.per_share < 'Infinity'::numeric
                and candidate.per_share <> e.per_share
           ) as "amountConflict"
         from dividend_events e join stocks s on s.id = e.stock_id
         where e.is_current and (${visible}) order by e.ex_dividend_date desc, e.id limit 2000`, [userId],
      ),
      pool.query(
        `select c.id, s.id as "stockId", s.symbol || '.' || s.exchange as symbol, s.name,
           c.previous_dps::float8 as "previousDps", c.new_dps::float8 as "newDps", c.basis, c.note,
           c.changed_at as "changedAt"
         from dividend_estimate_changes c join stocks s on s.id = c.stock_id
         where c.user_id = $1 and (${visible}) order by c.changed_at desc limit 200`, [userId],
      ),
      pool.query(
        `select s.id as "stockId", s.symbol || '.' || s.exchange as symbol, s.name, d.dps_basis as basis,
           d.dps_note as note, coalesce(d.dps_years, '{}') as years, coalesce(d.dps_missing_years, '{}') as "missingYears",
           d.dps_updated_at as "updatedAt", d.dps_refresh_error as "refreshError",
           annual.records as "annualDividends", annual.conflict_years as "annualConflictYears"
         from stocks s left join dividend_profiles d on d.stock_id = s.id and d.user_id = $1
         left join lateral (
           select coalesce(jsonb_agg(jsonb_build_object(
             'year', totals.year, 'perShare', totals.per_share, 'eventCount', totals.event_count
           ) order by totals.year desc) filter (where not totals.has_conflict), '[]'::jsonb) as records,
             coalesce(array_agg(totals.year order by totals.year desc) filter (where totals.has_conflict), '{}') as conflict_years
           from (
             select extract(year from days.ex_dividend_date)::integer as year,
                    (sum(days.per_share) filter (where not days.has_conflict))::text as per_share,
                    count(*)::integer as event_count, bool_or(days.has_conflict) as has_conflict
               from (
                 select e.ex_dividend_date, min(e.per_share) as per_share, min(e.per_share) <> max(e.per_share) as has_conflict
                   from dividend_events e
                  where e.stock_id = s.id and e.is_current and e.ex_dividend_date <= $2::date
                    and e.per_share > 0 and e.per_share < 'Infinity'::numeric
                  group by e.ex_dividend_date
               ) days
              group by extract(year from days.ex_dividend_date)
           ) totals
         ) annual on true
         where (${visible}) order by s.symbol`, [userId, today],
      ),
    ]);
    res.set("Cache-Control", "private, no-store").json({
      events: events.rows,
      changes: changes.rows,
      coverage: coverage.rows,
      calendar: events.rows.filter((event) => [event.exDividendDate, event.recordDate, event.paymentDate]
        .some((date) => date && date >= today)).sort((left, right) => {
          const nextDate = (event: typeof left) => [event.exDividendDate, event.recordDate, event.paymentDate]
            .filter((date): date is string => Boolean(date && date >= today)).sort()[0] ?? "";
          return nextDate(left).localeCompare(nextDate(right));
        }),
    });
  });
  return router;
}
