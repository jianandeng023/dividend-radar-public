import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { Pool } from "pg";
import { dividendRoutes } from "./routes/dividends.ts";
import { refreshDividends, refreshQuotes } from "../../worker/src/services/refresh.ts";
import { dispatchPendingDeliveries } from "../../worker/src/delivery-dispatcher.ts";
import { EastmoneyDividendProvider } from "@dividend-radar/core/providers/dividend";
import { FallbackQuoteProvider } from "@dividend-radar/core/providers/quote";

// The dispatcher deliberately claims the global queue. Use a dedicated test DB
// so parallel authentication tests cannot have their queued notifications sent.
const databaseUrl = process.env.TEST_EVIDENCE_DATABASE_URL;
describe.skipIf(!databaseUrl)("dividend evidence and delivery safeguards", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const users = [randomUUID(), randomUUID()];
  const stockIds = [randomUUID(), randomUUID()];
  const code = String(680000 + Math.floor(Math.random() * 9000));
  const secondCode = String(Number(code) + 1);
  let server: Server;
  let base: string;

  beforeAll(async () => {
    for (const user of users) {
      await pool.query("insert into profiles(id,email) values($1,$2)", [user, `evidence-${user}@example.test`]);
    }
    for (const [index, id] of stockIds.entries()) {
      await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH',$3)", [id, index === 0 ? code : secondCode, `证据测试${index}`]);
      const group = await pool.query("insert into watchlists(user_id,name) values($1,'证据测试') returning id", [users[index]]);
      await pool.query("insert into watchlist_stocks(user_id,watchlist_id,stock_id) values($1,$2,$3)", [users[index], group.rows[0].id, id]);
    }
    const app = express();
    app.use((req, _res, next) => {
      (req as unknown as { session: { userId: string } }).session = { userId: req.headers["x-test-account"] === "second" ? users[1] : users[0] };
      next();
    });
    app.use("/api/dividends", dividendRoutes(pool));
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await pool.query("delete from profiles where id=any($1::uuid[])", [users]);
    await pool.query("delete from stocks where id=any($1::uuid[])", [stockIds]);
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  it("stores original events, exposes only owned stocks and records actual estimate changes once", async () => {
    const year = new Date().getUTCFullYear();
    let amount = "1";
    const future = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const source = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockImplementation(async (symbol) => [
      ...[year - 3, year - 2, year - 1].map((eventYear) => ({ symbol, perShare: amount, exDividendDate: `${eventYear}-06-01`, source: "eastmoney" as const })),
      { symbol, perShare: "0.5", exDividendDate: future, source: "eastmoney" as const, paymentDate: future },
    ]);
    try {
      expect(await refreshDividends(pool, users[0])).toMatchObject({ processed: 1, errors: [] });
      expect(await refreshDividends(pool, users[0])).toMatchObject({ processed: 1 });
      const first = await (await fetch(`${base}/api/dividends`)).json();
      expect(first.events).toHaveLength(4);
      expect(first.changes).toHaveLength(1);
      expect(first.coverage[0]).toMatchObject({ basis: "three_year_average", missingYears: [] });
      expect(first.coverage[0].annualDividends).toEqual(
        [year - 1, year - 2, year - 3].map((eventYear) => ({ year: eventYear, perShare: "1.00000000", eventCount: 1 })),
      );
      expect(first.calendar[0]).toMatchObject({ exDividendDate: future, paymentDate: future });
      const other = await (await fetch(`${base}/api/dividends`, { headers: { "x-test-account": "second" } })).json();
      expect(other.events).toEqual([]);
      expect(other.changes).toEqual([]);
      expect(other.coverage).toHaveLength(1);
      expect(other.coverage[0].annualDividends).toEqual([]);
      amount = "0.6";
      await refreshDividends(pool, users[0]);
      const changed = await (await fetch(`${base}/api/dividends`)).json();
      expect(changed.changes[0]).toMatchObject({ previousDps: 1, newDps: 0.6 });
      expect(changed.changes).toHaveLength(2);
      expect(changed.events).toHaveLength(4);
      expect(changed.coverage[0].annualDividends).toEqual(
        [year - 1, year - 2, year - 3].map((eventYear) => ({ year: eventYear, perShare: "0.60000000", eventCount: 1 })),
      );
    } finally { source.mockRestore(); }
  });

  it("backfills payment dates on existing events, exposes provenance and retains them if a later response omits dates", async () => {
    const year = new Date().getUTCFullYear();
    let withPayment = false;
    const sourceUrl = "https://data.eastmoney.com/gsrl/nbjb.html";
    const source = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockImplementation(async (symbol) =>
      [year - 3, year - 2, year - 1].map((eventYear) => ({ symbol, perShare: "0.6", exDividendDate: `${eventYear}-06-01`, source: "eastmoney" as const,
        ...(withPayment ? { paymentDate: `${eventYear}-06-08`, paymentDateSourceUrl: sourceUrl } : {}),
      })),
    );
    try {
      await refreshDividends(pool, users[0]);
      const before = await pool.query("select id from dividend_events where stock_id=$1 and is_current order by id", [stockIds[0]]);
      withPayment = true;
      expect(await refreshDividends(pool, users[0])).toMatchObject({ processed: 1, errors: [] });
      const saved = await pool.query("select id,payment_date::text,payment_date_source_url from dividend_events where stock_id=$1 and is_current order by id", [stockIds[0]]);
      expect(saved.rows.map((row) => row.id)).toEqual(before.rows.map((row) => row.id));
      expect(saved.rows).toHaveLength(3);
      expect(saved.rows.every((row) => row.payment_date.endsWith("-06-08") && row.payment_date_source_url === sourceUrl)).toBe(true);
      const response = await (await fetch(`${base}/api/dividends`)).json();
      expect(response.events.every((event: {paymentDateSourceUrl:string}) => event.paymentDateSourceUrl === sourceUrl)).toBe(true);
      withPayment = false;
      await refreshDividends(pool, users[0]);
      const retained = await pool.query("select id,payment_date::text,payment_date_source_url from dividend_events where stock_id=$1 and is_current order by id", [stockIds[0]]);
      expect(retained.rows).toEqual(saved.rows);
      const dps = await pool.query("select sustainable_dps::text from dividend_profiles where user_id=$1 and stock_id=$2", [users[0],stockIds[0]]);
      expect(Number(dps.rows[0].sustainable_dps)).toBe(0.6);
    } finally { source.mockRestore(); }
  });

  it("sums annual per-share amounts exactly from all current implemented events, beyond the detail page limit", async () => {
    const year = new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCFullYear() - 2;
    await pool.query(
      `insert into dividend_events(stock_id,per_share,ex_dividend_date,source,source_url,is_current)
       values ($1,0.10000001,$2,'eastmoney','https://example.test/dividend',true),
              ($1,0.100000010,$2,'same-disclosure','https://example.test/dividend',true),
              ($1,0,$2,'eastmoney','https://example.test/dividend',true),
              ($1,0.20000002,$3,'eastmoney','https://example.test/dividend',true),
              ($1,9.99,$2,'eastmoney','https://example.test/dividend',false),
              ($1,25.00,'2999-06-01','eastmoney','https://example.test/dividend',true)`,
      [stockIds[0], `${year}-01-01`, `${year}-12-01`],
    );
    // More evidence than the detail list's 2,000-row limit must still be summed.
    await pool.query(
      `insert into dividend_events(stock_id,per_share,ex_dividend_date,source,source_url)
       select $1,n::numeric/100000000,date '1900-01-01'+(n-1),'eastmoney','https://example.test/dividend'
         from generate_series(1,2001) n`, [stockIds[0]],
    );
    const response = await (await fetch(`${base}/api/dividends`)).json();
    expect(response.events).toHaveLength(2000);
    const annual = response.coverage[0].annualDividends;
    expect(annual.find((item: { year: number }) => item.year === year)).toEqual({ year, perShare: "0.90000003", eventCount: 3 });
    expect(annual.find((item: { year: number }) => item.year === 1900)).toEqual({ year: 1900, perShare: "0.00066795", eventCount: 365 });
    expect(annual.some((item: { year: number }) => item.year === 2999)).toBe(false);
    const other = await (await fetch(`${base}/api/dividends`, { headers: { "x-test-account": "second" } })).json();
    expect(other.coverage[0].annualDividends).toEqual([]);
  });

  it("marks existing same-day amounts as candidates and withholds the entire affected annual total", async () => {
    const year = new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCFullYear() - 2;
    const conflictDay = `${year}-01-01`;
    await pool.query(`insert into dividend_events(stock_id,per_share,ex_dividend_date,source,source_url)
      values ($1,0.1,$2,'eastmoney','https://example.test/conflict'),
             ($1,0.3,$2,'eastmoney','https://example.test/conflict'),
             ($1,0.2,$3,'eastmoney','https://example.test/dividend'),
             ($1,0.6,$4,'eastmoney','https://example.test/dividend')`, [stockIds[1], conflictDay, `${year}-06-01`, `${year - 1}-06-01`]);
    const response = await (await fetch(`${base}/api/dividends`, { headers: { "x-test-account": "second" } })).json();
    const coverage = response.coverage[0];

    expect(coverage.annualConflictYears).toEqual([year]);
    expect(coverage.annualDividends.some((item: {year: number}) => item.year === year)).toBe(false);
    expect(coverage.annualDividends).toContainEqual({ year: year - 1, perShare: "0.60000000", eventCount: 1 });
    const candidates = response.events.filter((event: {exDividendDate: string; perShare: number}) => event.exDividendDate === conflictDay && event.perShare > 0);
    expect(candidates).toHaveLength(2);
    expect(candidates.every((event: {amountConflict: boolean}) => event.amountConflict)).toBe(true);
  });

  it("keeps old estimates visibly unverified on source failure and refreshes holdings after unfollow", async () => {
    const source = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockRejectedValue(new Error("模拟断源"));
    try {
      expect(await refreshDividends(pool, users[0])).toMatchObject({ processed: 0, skipped: 1 });
      const profile = await pool.query("select sustainable_dps,dps_refresh_error from dividend_profiles where user_id=$1 and stock_id=$2", [users[0], stockIds[0]]);
      expect(Number(profile.rows[0].sustainable_dps)).toBe(0.6);
      expect(profile.rows[0].dps_refresh_error).toBe("模拟断源");
    } finally { source.mockRestore(); }
    await pool.query("insert into positions(user_id,stock_id,shares) values($1,$2,100)", [users[0], stockIds[0]]);
    await pool.query("delete from watchlist_stocks where user_id=$1", [users[0]]);
    const quotes = vi.spyOn(FallbackQuoteProvider.prototype, "getQuotes").mockResolvedValue([
      { symbol: `${code}.SH`, price: 10, source: "tencent", timestamp: new Date().toISOString() },
    ]);
    try {
      expect(await refreshQuotes(pool, users[0])).toMatchObject({ processed: 1 });
      const response = await (await fetch(`${base}/api/dividends`)).json();
      expect(response.events.length).toBeGreaterThan(0);
    } finally { quotes.mockRestore(); }
  });

  it("does not send queued notifications for disabled channels or expired signals", async () => {
    // The preceding scenario cancelled this user's follow. Restore an active
    // stock and plan so this scenario isolates channel and signal-age guards.
    await pool.query(`insert into watchlist_stocks(user_id,stock_id,watchlist_id)
      select $1,$2,id from watchlists where user_id=$1 and name='证据测试'
      on conflict(user_id,watchlist_id,stock_id) do update set enabled=true`, [users[0], stockIds[0]]);
    const level = await pool.query(`insert into buy_levels(user_id,stock_id,name,target_yield,target_amount)
      values($1,$2,'投递测试档位',0.05,1000) returning id`, [users[0], stockIds[0]]);
    const send = vi.fn(async () => {});
    const ids: string[] = [];
    for (const [index, active] of [false, true, true].entries()) {
      const channel = await pool.query("insert into notification_channels(user_id,channel,target,enabled) values($1,'bark',$2,$3) returning id", [users[0], `test-evidence-${index}`, active]);
      const history = await pool.query(
        "insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source,triggered_at) values($1,$2,$3,10,0.05,0.5,'test','tencent',$4) returning id",
        [users[0], stockIds[0], level.rows[0].id, new Date(Date.now() - (index === 1 ? 25 * 3_600_000 : 1000))],
      );
      const delivery = await pool.query("insert into notification_deliveries(user_id,alert_history_id,channel_id,channel,target,payload) values($1,$2,$3,'bark',$4,$5) returning id", [users[0], history.rows[0].id, channel.rows[0].id, `test-evidence-${index}`, { title: "test", body: "test" }]);
      ids.push(delivery.rows[0].id);
    }
    await dispatchPendingDeliveries(pool, () => ({ send }));
    expect(send).toHaveBeenCalledTimes(1);
    const results = await pool.query("select status from notification_deliveries where id=any($1::uuid[])", [ids]);
    expect(results.rows.filter((row) => row.status === "skipped")).toHaveLength(2);
    expect(results.rows.filter((row) => row.status === "sent")).toHaveLength(1);
  });

  it("retains old evidence and marks estimates unavailable when a company stopped paying", async () => {
    const source = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockResolvedValue([
      { symbol: `${secondCode}.SH`, perShare: "1", exDividendDate: "2001-06-01", source: "eastmoney" },
    ]);
    try {
      expect(await refreshDividends(pool, users[1])).toMatchObject({ processed: 0, skipped: 1 });
      const response = await (await fetch(`${base}/api/dividends`, { headers: { "x-test-account": "second" } })).json();
      expect(response.events).toHaveLength(1);
      expect(response.coverage[0].refreshError).toContain("暂停提醒");
      expect(response.changes).toHaveLength(0);
    } finally { source.mockRestore(); }
  });
});
