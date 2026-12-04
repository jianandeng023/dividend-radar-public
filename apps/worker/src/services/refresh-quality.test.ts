import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { EastmoneyDividendProvider } from "@dividend-radar/core/providers/dividend";
import type { DividendEvent } from "@dividend-radar/core/dividend-data";
import { refreshDividends, type DividendDpsCache } from "./refresh.ts";

const databaseUrl = process.env.TEST_EVIDENCE_DATABASE_URL;
describe.skipIf(!databaseUrl)("material DPS review persistence and account isolation", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const users = [randomUUID(),randomUUID()]; const stockId=randomUUID();
  const symbol=String(650000+Math.floor(Math.random()*20000));
  const year=new Date().getUTCFullYear();
  const events=(amount:string):DividendEvent[]=>[year-3,year-2,year-1].map(y=>({symbol:`${symbol}.SH`,perShare:amount,exDividendDate:`${y}-06-01`,source:"eastmoney"}));
  const profiles=()=>pool.query("select user_id,sustainable_dps::text,dps_refresh_error,dps_note from dividend_profiles where stock_id=$1 order by user_id",[stockId]);
  beforeAll(async()=>{
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,$2,'SH','分红质量测试')",[stockId,symbol]);
    for(const user of users){
      await pool.query("insert into profiles(id,email) values($1,$2)",[user,`dps-quality-${user}@example.test`]);
      const group=await pool.query("insert into watchlists(user_id,name) values($1,'分红质量测试') returning id",[user]);
      await pool.query("insert into watchlist_stocks(user_id,watchlist_id,stock_id) values($1,$2,$3)",[user,group.rows[0].id,stockId]);
    }
  });
  beforeEach(async()=>{
    vi.restoreAllMocks();
    for(const [index,user] of users.entries())await pool.query(`insert into dividend_profiles(user_id,stock_id,sustainable_dps,dps_source,dps_note,dps_updated_at)
      values($1,$2,$3,'semi_automatic','原估算',now()) on conflict(user_id,stock_id) do update set sustainable_dps=excluded.sustainable_dps,dps_note='原估算',dps_refresh_error=null`,[user,stockId,index===0?'1':'5']);
    await pool.query("delete from dividend_estimate_changes where stock_id=$1",[stockId]);
    await pool.query("delete from dividend_events where stock_id=$1",[stockId]);
  });
  afterAll(async()=>{
    vi.restoreAllMocks();
    await pool.query("delete from profiles where id=any($1::uuid[])",[users]);
    await pool.query("delete from stocks where id=$1",[stockId]);
    await pool.end();
  });
  it("confirms a material source change before updating both user-scoped profiles",async()=>{
    const fetch=vi.spyOn(EastmoneyDividendProvider.prototype,"getDividendEvents").mockResolvedValue(events("2"));
    const cache:DividendDpsCache=new Map();
    expect(await refreshDividends(pool,users[0],cache)).toMatchObject({processed:1,errors:[]});
    let saved=await profiles();
    expect(Number(saved.rows.find(row=>row.user_id===users[0]).sustainable_dps)).toBe(2);
    expect(Number(saved.rows.find(row=>row.user_id===users[1]).sustainable_dps)).toBe(5);
    expect(await refreshDividends(pool,users[1],cache)).toMatchObject({processed:1,errors:[]});
    saved=await profiles();expect(saved.rows.every(row=>Number(row.sustainable_dps)===2&&row.dps_refresh_error===null&&row.dps_note.includes('非独立来源验证'))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await pool.query("select count(*)::int as n from dividend_estimate_changes where stock_id=$1",[stockId])).rows[0].n).toBe(2);
  });
  it("retains original values and evidence on conflicting repeated responses without inserting estimate changes",async()=>{
    const fetch=vi.spyOn(EastmoneyDividendProvider.prototype,"getDividendEvents").mockResolvedValueOnce(events("2")).mockResolvedValueOnce(events("3"));
    const cache:DividendDpsCache=new Map();
    expect(await refreshDividends(pool,users[0],cache)).toMatchObject({processed:0,skipped:1});
    expect(await refreshDividends(pool,users[1],cache)).toMatchObject({processed:0,skipped:1});
    const saved=await profiles();
    expect(Number(saved.rows.find(row=>row.user_id===users[0]).sustainable_dps)).toBe(1);
    expect(Number(saved.rows.find(row=>row.user_id===users[1]).sustainable_dps)).toBe(5);
    expect(saved.rows.every(row=>row.dps_refresh_error.includes('保留原估算'))).toBe(true);
    expect((await pool.query("select count(*)::int as n from dividend_estimate_changes where stock_id=$1",[stockId])).rows[0].n).toBe(0);
    expect((await pool.query("select count(*)::int as n from dividend_events where stock_id=$1",[stockId])).rows[0].n).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["first response", "second response"])("preserves evidence and pauses both accounts for same-day amounts in the %s", async (pass) => {
    const verified = events("1");
    for (const event of verified) {
      await pool.query("insert into dividend_events(stock_id,per_share,ex_dividend_date,source,source_url) values($1,$2,$3,'eastmoney','https://example.test/verified')",
        [stockId, event.perShare, event.exDividendDate]);
    }
    const readEvidence = () => pool.query("select id,per_share,is_current,source_url,fetched_at from dividend_events where stock_id=$1 order by id", [stockId]);
    const original = (await readEvidence()).rows;
    const candidate = events("2");
    const conflicting = [...candidate, { ...candidate[0], perShare: "3" }];
    const fetch = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockResolvedValue(conflicting);
    if (pass === "second response") fetch.mockResolvedValueOnce(candidate);
    const cache: DividendDpsCache = new Map();

    for (const user of users) {
      const result = await refreshDividends(pool, user, cache);
      expect(result).toMatchObject({ processed: 0, skipped: 1, errors: [{ symbol: `${symbol}.SH`, message: expect.stringContaining(candidate[0].exDividendDate) }] });
    }

    const saved = (await profiles()).rows;
    expect(Number(saved.find(row => row.user_id === users[0]).sustainable_dps)).toBe(1);
    expect(Number(saved.find(row => row.user_id === users[1]).sustainable_dps)).toBe(5);
    expect(saved.every(row => row.dps_refresh_error.includes("待核实") && row.dps_refresh_error.includes("暂停新提醒"))).toBe(true);
    expect((await readEvidence()).rows).toEqual(original);
    expect((await pool.query("select count(*)::int as n from dividend_estimate_changes where stock_id=$1", [stockId])).rows[0].n).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(pass === "first response" ? 1 : 2);

    fetch.mockResolvedValue(candidate);
    expect(await refreshDividends(pool, users[0], new Map())).toMatchObject({ processed: 1, errors: [] });
    expect((await profiles()).rows.find(row => row.user_id === users[0])).toMatchObject({ sustainable_dps: "2.00000000", dps_refresh_error: null });
  });

  it("keeps prior DPS when a confirmed re-fetch reports no recent dividends",async()=>{
    const fetch=vi.spyOn(EastmoneyDividendProvider.prototype,"getDividendEvents").mockResolvedValue([]);
    const result=await refreshDividends(pool,users[0]);
    expect(result).toMatchObject({processed:0,skipped:1});expect(fetch).toHaveBeenCalledTimes(2);
    const saved=await profiles();
    expect(Number(saved.rows.find(row=>row.user_id===users[0]).sustainable_dps)).toBe(1);
    expect(saved.rows.find(row=>row.user_id===users[0]).dps_refresh_error).toContain('暂停提醒');
    expect(saved.rows.find(row=>row.user_id===users[1]).dps_refresh_error).toBeNull();
  });
});
