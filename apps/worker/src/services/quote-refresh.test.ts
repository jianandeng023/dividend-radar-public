import { randomInt, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { refreshQuotes } from "./refresh.ts";

const databaseUrl = process.env.TEST_EVIDENCE_DATABASE_URL;

describe.skipIf(!databaseUrl)("manual quote refresh", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const userId = randomUUID();
  const healthyId = randomUUID();
  const missingId = randomUUID();
  const firstCode = randomInt(665000, 674998);
  const healthyCode = String(firstCode);
  const missingCode = String(firstCode + 1);

  beforeAll(async () => {
    await pool.query("insert into profiles(id,email) values ($1,$2)", [userId, `quote-${userId}@example.test`]);
    await pool.query("insert into stocks(id,symbol,exchange) values ($1,$2,'SH'),($3,$4,'SH')", [healthyId, healthyCode, missingId, missingCode]);
    const group = await pool.query("insert into watchlists(user_id,name) values ($1,'行情测试') returning id", [userId]);
    await pool.query("insert into watchlist_stocks(user_id,watchlist_id,stock_id) values ($1,$2,$3),($1,$2,$4)", [userId, group.rows[0].id, healthyId, missingId]);
    await pool.query("insert into quote_snapshots(stock_id,price,quote_source,quoted_at) values ($1,12,'sina','2026-11-18T15:00:00+08:00')", [missingId]);
  });

  afterAll(async () => {
    try {
      await pool.query("delete from profiles where id=$1", [userId]);
      await pool.query("delete from stocks where id=any($1::uuid[])", [[healthyId, missingId]]);
    } finally { await pool.end(); }
  });

  it("persists available quotes and reports missing stocks without overwriting their last snapshot", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T10:00:30+08:00"));
    const fields = Array<string>(31).fill("");
    fields[3] = "18.25";
    fields[4] = "18.10";
    fields[30] = "20261119100000";
    const fetchQuotes = vi.fn(async (url: string) => new Response(url.startsWith("https://qt.gtimg.cn/")
      ? `v_sh${healthyCode}="${fields.join("~")}";`
      : ""));
    vi.stubGlobal("fetch", fetchQuotes);

    try {
      const result = await refreshQuotes(pool, userId);

      expect(result).toMatchObject({
        processed: 1,
        quotes: [{ symbol: `${healthyCode}.SH`, price: 18.25, source: "tencent" }],
        errors: [{ symbol: `${missingCode}.SH`, message: "行情暂不可用" }],
      });
      expect(fetchQuotes).toHaveBeenCalledWith(`https://hq.sinajs.cn/list=sh${missingCode}`, expect.any(Object));
      const snapshots = await pool.query(
        "select stock_id,price::float8,quote_source from quote_snapshots where stock_id=any($1::uuid[])",
        [[healthyId, missingId]],
      );
      expect(snapshots.rows).toHaveLength(2);
      expect(snapshots.rows).toEqual(expect.arrayContaining([
        { stock_id: healthyId, price: 18.25, quote_source: "tencent" },
        { stock_id: missingId, price: 12, quote_source: "sina" },
      ]));
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
