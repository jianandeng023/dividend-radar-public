import type { Pool, PoolClient } from "pg";
import { EastmoneyDividendProvider } from "@dividend-radar/core/providers/dividend";
import { FallbackQuoteProvider, SinaQuoteProvider, TencentQuoteProvider } from "@dividend-radar/core/providers/quote";
import { DividendAmountConflictError, resolveAutomaticDps, roundDps } from "@dividend-radar/core/dividend-data";
import type { DividendEvent } from "@dividend-radar/core/dividend-data";
import { dividendEvidenceSignature, requiresDpsConfirmation } from "@dividend-radar/core/dividend-quality";

type Stock = { id: string; symbol: string; exchange: "SH" | "SZ"; name: string | null };

type CachedDps = {
  automatic: ReturnType<typeof resolveAutomaticDps>;
  error: string | null;
  events?: DividendEvent[];
  confirmed?: boolean;
};

/** Shared across users inside one worker cycle: a stock is fetched only once. */
export type DividendDpsCache = Map<string, CachedDps>;
export type DividendEventFetcher = (
  symbol: string,
) => Promise<Awaited<ReturnType<EastmoneyDividendProvider["getDividendEvents"]>>>;

function conflictRefreshError(error: DividendAmountConflictError): string {
  return `${error.message}，待核实。保留已有估算和明细，暂停新提醒`;
}

async function listStocks(pool: Pool, userId?: string): Promise<Stock[]> {
  if (userId) {
    const result = await pool.query<Stock>(
      `select s.id, s.symbol, s.exchange, s.name from stocks s
       where exists(select 1 from watchlist_stocks w where w.stock_id = s.id and w.user_id = $1 and w.enabled)
          or exists(select 1 from positions p where p.stock_id = s.id and p.user_id = $1)`, [userId],
    );
    return result.rows;
  }
  const result = await pool.query<Stock>(
    `select s.id, s.symbol, s.exchange, s.name from stocks s
     where exists(select 1 from watchlist_stocks w where w.stock_id = s.id and w.enabled)
        or exists(select 1 from positions p where p.stock_id = s.id)`,
  );
  return result.rows;
}

export async function refreshQuotes(pool: Pool, userId?: string, holdingsOnly = false) {
  const stocks = holdingsOnly ? (await pool.query<Stock>(
    `select s.id, s.symbol, s.exchange, s.name from stocks s
      where exists(select 1 from positions p where p.stock_id = s.id)
        and not exists(select 1 from watchlist_stocks w where w.stock_id = s.id and w.enabled)`,
  )).rows : await listStocks(pool, userId);
  if (!stocks.length) return { processed: 0, quotes: [] };
  const provider = new FallbackQuoteProvider(new TencentQuoteProvider(), new SinaQuoteProvider());
  const stockBySymbol = new Map(stocks.map((stock) => [`${stock.symbol}.${stock.exchange}`, stock]));
  const quotes = await provider.getQuotes([...stockBySymbol.keys()]);
  if (!quotes.length) throw new Error("本次未获取到行情");
  if (quotes.some((quote) => !stockBySymbol.has(quote.symbol))) throw new Error("行情数据包含未知股票");
  const quotedSymbols = new Set(quotes.map((quote) => quote.symbol));
  const errors = [...stockBySymbol.keys()]
    .filter((symbol) => !quotedSymbols.has(symbol))
    .map((symbol) => ({ symbol, message: "行情暂不可用" }));
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const quote of quotes) {
      await client.query("insert into quote_snapshots (stock_id, price, quote_source, quoted_at) values ($1, $2, $3, $4)",
        [stockBySymbol.get(quote.symbol)!.id, quote.price, quote.source, quote.timestamp]);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return { processed: quotes.length, quotes, ...(errors.length ? { errors } : {}) };
}

/** Injectable fetcher keeps the cross-user cache testable without network or DB. */
export async function resolveDps(
  symbol: string,
  fetchEvents: DividendEventFetcher,
  now: Date,
  cache?: DividendDpsCache,
): Promise<ReturnType<typeof resolveAutomaticDps>> {
  const hit = cache?.get(symbol);
  if (hit) {
    if (hit.error) throw new Error(hit.error);
    return hit.automatic;
  }
  try {
    const events = await fetchEvents(symbol);
    const automatic = resolveAutomaticDps(events, now);
    cache?.set(symbol, { automatic, error: null, events });
    return automatic;
  } catch (error) {
    const failure = error instanceof DividendAmountConflictError ? new Error(conflictRefreshError(error), { cause: error }) : error;
    cache?.set(symbol, { automatic: null, error: failure instanceof Error ? failure.message : "获取分红失败" });
    throw failure;
  }
}

/** Re-fetch the same source for a material change. This is not independent-source verification. */
export async function confirmDpsChange(
  symbol: string,
  previousDps: string | null,
  automatic: ReturnType<typeof resolveAutomaticDps>,
  fetchEvents: DividendEventFetcher,
  now: Date,
  cache: DividendDpsCache,
): Promise<{ automatic: ReturnType<typeof resolveAutomaticDps>; confirmed: boolean }> {
  if (!requiresDpsConfirmation(previousDps, automatic)) return { automatic, confirmed: false };
  const cached = cache.get(symbol);
  if (!cached?.events) throw new Error("分红估算变化待核验，保留原估算并暂停提醒");
  if (cached.error) throw new Error(cached.error);
  if (!cached.confirmed) {
    try {
      const events = await fetchEvents(symbol);
      const next = resolveAutomaticDps(events, now);
      if (dividendEvidenceSignature(events, next) !== dividendEvidenceSignature(cached.events, automatic)) {
        throw new Error("两次分红数据不一致");
      }
      cached.confirmed = true;
      cached.events = events;
    } catch (error) {
      // An inconsistent source must not overwrite any user's estimate during
      // this worker cycle, even if a later user has a different baseline.
      cached.error = error instanceof DividendAmountConflictError
        ? conflictRefreshError(error)
        : "分红估算明显变动，但同源二次获取失败或数据不一致；保留原估算，暂停新提醒，等待下次刷新核验";
      throw new Error(cached.error);
    }
  }
  return { automatic: automatic ? { ...automatic, note: `${automatic.note}；明显变动已通过同一数据源二次获取核对（非独立来源验证）` } : null, confirmed: true };
}

async function persistDividendEvents(client: PoolClient, stock: Stock, events: DividendEvent[]) {
  if (events.length) {
    // Retain corrected source values for audit without showing/summing
    // superseded amounts as additional dividend payments.
    await client.query("update dividend_events set is_current = false where stock_id = $1 and source = 'eastmoney'", [stock.id]);
  }
  for (const event of events) {
    await client.query(
      `insert into dividend_events (stock_id, per_share, ex_dividend_date, record_date, payment_date, source, source_url, payment_date_source_url)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (stock_id, ex_dividend_date, per_share, source) do update set
         record_date = coalesce(excluded.record_date, dividend_events.record_date),
         payment_date = coalesce(excluded.payment_date, dividend_events.payment_date),
         payment_date_source_url = case when excluded.payment_date is null then dividend_events.payment_date_source_url else excluded.payment_date_source_url end,
         fetched_at = now(), is_current = true`,
      [stock.id, String(event.perShare), event.exDividendDate.slice(0, 10), event.recordDate?.slice(0, 10) ?? null,
        event.paymentDate?.slice(0, 10) ?? null, event.source,
        event.sourceUrl ?? `https://data.eastmoney.com/yjfp/detail/${stock.symbol}.html`,
        event.paymentDateSourceUrl ?? (event.paymentDate ? event.sourceUrl ?? `https://data.eastmoney.com/yjfp/detail/${stock.symbol}.html` : null)],
    );
  }
}

export async function refreshDividends(pool: Pool, userId: string, cache?: DividendDpsCache) {
  const stocks = await listStocks(pool, userId);
  const provider = new EastmoneyDividendProvider();
  const fetchEvents: DividendEventFetcher = (symbol) => provider.getDividendEvents(symbol);
  const now = new Date();
  const workingCache = cache ?? new Map();
  const result = { processed: 0, skipped: 0, stocks: [] as Array<Record<string, unknown>>, errors: [] as Array<{ symbol: string; message: string }> };
  for (const stock of stocks) {
    const symbol = `${stock.symbol}.${stock.exchange}`;
    try {
      const priorBaseline = await pool.query("select sustainable_dps from dividend_profiles where user_id = $1 and stock_id = $2", [userId, stock.id]);
      const candidate = await resolveDps(symbol, fetchEvents, now, workingCache);
      const review = await confirmDpsChange(symbol, priorBaseline.rows[0]?.sustainable_dps ?? null, candidate, fetchEvents, now, workingCache);
      const automatic = review.automatic;
      const sourceEvents = workingCache.get(symbol)?.events ?? [];
      if (!automatic || automatic.sustainable.lte(0)) {
        // A company that stopped paying still has useful historical evidence.
        const evidence = await pool.connect();
        try {
          await evidence.query("begin");
          await persistDividendEvents(evidence, stock, sourceEvents);
          await evidence.query("commit");
        } catch (error) {
          await evidence.query("rollback");
          throw error;
        } finally { evidence.release(); }
        throw new Error(!automatic ? "近三年及近12个月缺少有效分红记录，暂停提醒；历史记录不代表当前分红" : "历史分红低于当前计算精度，暂停股息率提醒");
      }
      const autoDps = automatic.trailing ? roundDps(automatic.trailing.value).toString() : null;
      const client = await pool.connect();
      let savedDps: string;
      try {
        await client.query("begin");
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`dividend:${userId}:${stock.id}`]);
        const prior = await client.query("select sustainable_dps, dps_basis from dividend_profiles where user_id = $1 and stock_id = $2 for update", [userId, stock.id]);
        // A concurrent refresh may have changed the baseline while external
        // verification was running. Never make an unreviewed large overwrite.
        if (requiresDpsConfirmation(prior.rows[0]?.sustainable_dps ?? null, automatic) && !review.confirmed) {
          throw new Error("核验期间分红估算已变化，保留当前估算并暂停新提醒，请重新刷新");
        }
        const saved = await client.query(
          `insert into dividend_profiles (user_id, stock_id, auto_dps, sustainable_dps, dps_source, dps_note, dps_updated_at,
             dps_basis, dps_years, dps_missing_years, dps_attempted_at)
           select $1, $2, $3, $4, 'semi_automatic', $5, $6, $7, $8, $9, $6
            where exists (select 1 from watchlist_stocks where user_id = $1 and stock_id = $2 and enabled)
               or exists (select 1 from positions where user_id = $1 and stock_id = $2)
           on conflict (user_id, stock_id) do update set
             auto_dps = excluded.auto_dps, sustainable_dps = excluded.sustainable_dps,
             dps_source = excluded.dps_source, dps_note = excluded.dps_note, dps_updated_at = excluded.dps_updated_at,
             dps_basis = excluded.dps_basis, dps_years = excluded.dps_years, dps_missing_years = excluded.dps_missing_years,
             dps_refresh_error = null, dps_attempted_at = excluded.dps_attempted_at
           returning sustainable_dps`,
          [userId, stock.id, autoDps, automatic.sustainable.toString(), automatic.note, now.toISOString(), automatic.basis, automatic.years, automatic.missingYears],
        );
        if (!saved.rowCount) throw new Error("股票已从自选和持仓中移除");
        savedDps = saved.rows[0].sustainable_dps;
        await persistDividendEvents(client, stock, sourceEvents);
        const previous = prior.rows[0];
        if (!previous || previous.sustainable_dps === null || !automatic.sustainable.eq(previous.sustainable_dps) || previous.dps_basis !== automatic.basis) {
          await client.query(
            `insert into dividend_estimate_changes (user_id, stock_id, previous_dps, new_dps, basis, note)
             values ($1,$2,$3,$4,$5,$6)`,
            [userId, stock.id, previous?.sustainable_dps ?? null, savedDps, automatic.basis, automatic.note],
          );
        }
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
      result.processed++;
      result.stocks.push({
        symbol,
        name: stock.name ?? symbol,
        autoDps: autoDps === null ? null : Number(autoDps),
        sustainableDps: Number(savedDps),
        eventCount: automatic.trailing?.eventCount ?? 0,
        historicalYears: automatic.historical ? `${automatic.historical.startYear}-${automatic.historical.endYear}` : "",
        periodStart: automatic.trailing?.periodStart ?? null,
        periodEnd: automatic.trailing?.periodEnd ?? null,
        basis: automatic.basis,
        dpsNote: automatic.note,
        updatedAt: now.toISOString(),
      });
    } catch (error) {
      result.skipped++;
      const message = error instanceof Error ? error.message : "刷新分红失败";
      result.errors.push({ symbol, message });
      await pool.query(`insert into dividend_profiles (user_id,stock_id,dps_source,dps_refresh_error,dps_attempted_at)
        select $1,$2,'semi_automatic',$3,$4
          where exists(select 1 from watchlist_stocks where user_id=$1 and stock_id=$2 and enabled)
             or exists(select 1 from positions where user_id=$1 and stock_id=$2)
        on conflict(user_id,stock_id) do update set dps_refresh_error=excluded.dps_refresh_error,dps_attempted_at=excluded.dps_attempted_at`,
        [userId, stock.id, message, now.toISOString()]);
    }
  }
  return result;
}
