import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createApp } from "./app.ts";
import { FallbackQuoteProvider } from "@dividend-radar/core/providers/quote";
import { EastmoneyDividendProvider } from "@dividend-radar/core/providers/dividend";
import { monitorDividendYield } from "@dividend-radar/core/monitor";
import { PostgresMonitorRepository } from "../../worker/src/monitor-repository.ts";
import { dispatchRefreshJobs } from "../../worker/src/refresh-job-dispatcher.ts";
import bcrypt from "bcryptjs";
import sharp from "sharp";

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("PostgreSQL authentication", () => {
  const email = `test-${randomUUID()}@example.com`;
  const otherEmail = `test-${randomUUID()}@example.com`;
  const origin = "http://127.0.0.1:3000";
  const password = "test-password-123";
  const pool = new Pool({ connectionString: databaseUrl });
  let server: Server;
  let baseUrl: string;
  let cookie: string;

  beforeAll(async () => {
    const app = createApp({ pool, appOrigin: origin, sessionSecret: "a-test-session-secret-with-more-than-32-bytes", secureCookies: false });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No server address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await pool.query("delete from app_users where email = any($1::text[])", [[email, otherEmail]]);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await pool.end();
  });

  it("registers, prevents duplicate accounts, creates and revokes sessions", async () => {
    const send = (path: string, body: unknown, requestOrigin = origin) => fetch(`${baseUrl}${path}`, {
      method: "POST", headers: { "content-type": "application/json", origin: requestOrigin }, body: JSON.stringify(body),
    });
    expect((await send("/api/auth/register", { email, password }, "http://other.example")).status).toBe(403);
    expect((await send("/api/auth/register", { email, password })).status).toBe(201);
    expect((await send("/api/auth/register", { email: email.toUpperCase(), password })).status).toBe(409);
    expect((await send("/api/auth/login", { email, password: "incorrect-password" })).status).toBe(401);
    await pool.query("update app_users set password_hash = $1 where email = $2", [await bcrypt.hash(password, 10), email]);
    const login = await send("/api/auth/login", { email, password });
    expect(login.status).toBe(200);
    const upgraded = await pool.query<{ password_hash: string }>("select password_hash from app_users where email = $1", [email]);
    expect(upgraded.rows[0].password_hash).toMatch(/^\$argon2id\$/);
    cookie = login.headers.get("set-cookie")!.split(";")[0];
    expect(cookie).toContain("dividend.sid=");
    const session = await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie } });
    expect(session.status).toBe(200);
    expect((await session.json()).user.email).toBe(email);
    const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: "POST", headers: { cookie, origin } });
    expect(logout.status).toBe(204);
    expect((await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie } })).status).toBe(401);
  });

  it("stores an account-scoped profile and validates avatar uploads", async () => {
    const firstEmail = `profile-${randomUUID()}@example.com`;
    const secondEmail = `profile-${randomUUID()}@example.com`;
    const send = (path: string, method: string, body?: unknown, requestCookie?: string, requestOrigin = origin) =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { "content-type": "application/json", origin: requestOrigin, ...(requestCookie ? { cookie: requestCookie } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    try {
      expect((await send("/api/auth/register", "POST", { email: firstEmail, password })).status).toBe(201);
      expect((await send("/api/auth/register", "POST", { email: secondEmail, password })).status).toBe(201);
      const firstLogin = await send("/api/auth/login", "POST", { email: firstEmail, password });
      const secondLogin = await send("/api/auth/login", "POST", { email: secondEmail, password });
      const firstUser = (await firstLogin.json()).user;
      const secondUser = (await secondLogin.json()).user;
      const firstCookie = firstLogin.headers.get("set-cookie")!.split(";")[0];
      const secondCookie = secondLogin.headers.get("set-cookie")!.split(";")[0];
      expect(firstUser).toMatchObject({ email: firstEmail, displayName: null, avatar: null });
      expect(secondUser).toMatchObject({ email: secondEmail, displayName: null, avatar: null });
      expect((await send("/api/profile", "PATCH", { displayName: "昵称" })).status).toBe(401);
      expect((await send("/api/profile", "PATCH", { displayName: "昵称" }, firstCookie, "http://evil.example")).status).toBe(403);
      expect((await send("/api/profile", "PATCH", { id: secondUser.id, displayName: "昵称" }, firstCookie)).status).toBe(400);
      expect((await send(`/api/profile/${secondUser.id}`, "GET", undefined, firstCookie)).status).toBe(404);
      const image = await sharp({ create: { width: 32, height: 16, channels: 3, background: "#f6d5d5" } }).png().toBuffer();
      const dataUrl = `data:image/png;base64,${image.toString("base64")}`;
      const saved = await send("/api/profile", "PATCH", { displayName: "  股息达人  ", avatar: dataUrl }, firstCookie);
      expect(saved.status).toBe(200);
      expect(saved.headers.get("cache-control")).toContain("no-store");
      const savedUser = (await saved.json()).user;
      expect(savedUser).toMatchObject({ id: firstUser.id, displayName: "股息达人" });
      expect(savedUser.avatar).toMatch(/^data:image\/webp;base64,/);
      const output = Buffer.from(savedUser.avatar.split(",")[1], "base64");
      expect(await sharp(output).metadata()).toMatchObject({ format: "webp", width: 256, height: 256 });
      expect((await (await send("/api/auth/session", "GET", undefined, firstCookie)).json()).user).toEqual(savedUser);
      expect((await (await send("/api/profile", "GET", undefined, secondCookie)).json()).user).toMatchObject({
        id: secondUser.id, displayName: null, avatar: null,
      });
      const renamed = await send("/api/profile", "PATCH", { displayName: "新名字" }, firstCookie);
      expect((await renamed.json()).user).toMatchObject({ displayName: "新名字", avatar: savedUser.avatar });
      const invalid = [
        "data:image/png;base64,bm90LWEtcG5n",
        `data:image/jpeg;base64,${image.toString("base64")}`,
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      ];
      for (const avatar of invalid) {
        expect((await send("/api/profile", "PATCH", { displayName: "不可保存", avatar }, firstCookie)).status).toBe(400);
      }
      const oversized = `data:image/png;base64,${Buffer.alloc(512 * 1024 + 1).toString("base64")}`;
      expect((await send("/api/profile", "PATCH", { avatar: oversized }, firstCookie)).status).toBe(400);
      expect((await send("/api/profile", "PATCH", { avatar: "x".repeat(720000) }, firstCookie)).status).toBe(413);
      expect((await (await send("/api/profile", "GET", undefined, firstCookie)).json()).user).toMatchObject({
        displayName: "新名字", avatar: savedUser.avatar,
      });
      const removed = await send("/api/profile", "PATCH", { displayName: "", avatar: null }, firstCookie);
      expect((await removed.json()).user).toMatchObject({ displayName: null, avatar: null });
    } finally {
      await pool.query("delete from profiles where email = any($1::text[])", [[firstEmail, secondEmail]]);
    }
  });

  it("isolates watchlist groups between accounts", async () => {
    const send = (path: string, body: unknown, requestCookie?: string, method = "POST") => fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", origin, ...(requestCookie ? { cookie: requestCookie } : {}) },
      body: JSON.stringify(body),
    });
    await send("/api/auth/register", { email: otherEmail, password });
    const firstLogin = await send("/api/auth/login", { email, password });
    const secondLogin = await send("/api/auth/login", { email: otherEmail, password });
    const firstCookie = firstLogin.headers.get("set-cookie")!.split(";")[0];
    const secondCookie = secondLogin.headers.get("set-cookie")!.split(";")[0];
    const created = await send("/api/watchlists", { name: "我的股票", sortOrder: 0 }, firstCookie);
    expect(created.status).toBe(201);
    const group = (await created.json()).group;
    const otherGroups = await fetch(`${baseUrl}/api/watchlists`, { headers: { cookie: secondCookie } });
    expect((await otherGroups.json()).groups).toEqual([]);
    expect((await send(`/api/watchlists/${group.id}`, { name: "修改" }, secondCookie, "PATCH")).status).toBe(404);
    expect((await send(`/api/watchlists/${group.id}`, { color: "#ABCDEF" }, secondCookie, "PATCH")).status).toBe(404);
    const changed = await send(`/api/watchlists/${group.id}`, { color: "#ABCDEF" }, firstCookie, "PATCH");
    expect(changed.status).toBe(200);
    expect((await changed.json()).group).toMatchObject({ name: "我的股票", color: "#abcdef" });
    expect((await send(`/api/watchlists/${group.id}`, { color: "#fff" }, firstCookie, "PATCH")).status).toBe(400);
    const concurrent = await Promise.all(["并发一", "并发二"].map((name) =>
      send("/api/watchlists", { name, sortOrder: 1 }, firstCookie),
    ));
    expect(concurrent.map((response) => response.status)).toEqual([201, 201]);
    const createdGroups = await Promise.all(concurrent.map(async (response) => (await response.json()).group));
    expect(createdGroups[0].color).not.toBe(createdGroups[1].color);
    for (const createdGroup of createdGroups) {
      expect((await fetch(`${baseUrl}/api/watchlists/${createdGroup.id}`, {
        method: "DELETE", headers: { cookie: firstCookie, origin },
      })).status).toBe(204);
    }
    const attemptedDelete = await fetch(`${baseUrl}/api/watchlists/${group.id}`, {
      method: "DELETE", headers: { cookie: secondCookie, origin },
    });
    expect(attemptedDelete.status).toBe(404);
    const ownGroups = await fetch(`${baseUrl}/api/watchlists`, { headers: { cookie: firstCookie } });
    expect((await ownGroups.json()).groups).toMatchObject([{ id: group.id, name: "我的股票", color: "#abcdef" }]);
  });

  it("adds and removes stocks without affecting another account", async () => {
    const quote = vi.spyOn(FallbackQuoteProvider.prototype, "getQuote").mockResolvedValue({
      symbol: "600000.SH", name: "测试股票", price: 10, source: "tencent", timestamp: "2026-01-01T00:00:00Z",
    });
    try {
      const send = (path: string, body: unknown, requestCookie?: string) => fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, ...(requestCookie ? { cookie: requestCookie } : {}) },
        body: JSON.stringify(body),
      });
      const firstLogin = await send("/api/auth/login", { email, password });
      const secondLogin = await send("/api/auth/login", { email: otherEmail, password });
      const firstCookie = firstLogin.headers.get("set-cookie")!.split(";")[0];
      const secondCookie = secondLogin.headers.get("set-cookie")!.split(";")[0];
      const firstUser = (await firstLogin.json()).user;
      const secondUser = (await secondLogin.json()).user;
      const added = await send("/api/watchlists/stocks", { symbol: "600000.SH", watchlistName: "我的股票" }, firstCookie);
      expect(added.status).toBe(201);
      const stockId = (await added.json()).stock.id;
      expect((await send("/api/watchlists/stocks", { symbol: "600000.SH", watchlistName: "其他股票" }, secondCookie)).status).toBe(201);
      await pool.query(
        "insert into dividend_profiles (user_id, stock_id, sustainable_dps) values ($1, $3, 1), ($2, $3, 2)",
        [firstUser.id, secondUser.id, stockId],
      );
      const dashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { cookie: firstCookie } });
      const dashboardData = await dashboard.json();
      expect(dashboardData.stocks).toHaveLength(1);
      expect(dashboardData.stocks[0]).toMatchObject({ id: stockId, group: "我的股票" });
      expect(Number(dashboardData.stocks[0].sustainableDps)).toBe(1);
      const write = (method: string, path: string, body: unknown, requestCookie: string) => fetch(`${baseUrl}${path}`, {
        method, headers: { "content-type": "application/json", cookie: requestCookie, origin }, body: JSON.stringify(body),
      });
      const levelPath = `/api/portfolio/stocks/${stockId}/levels`;
      const levelInput = { name: "一档", targetYield: "0.05", targetAmount: "10000", sortOrder: 0 };
      const levelResponse = await write("POST", levelPath, levelInput, firstCookie);
      expect(levelResponse.status).toBe(200);
      const level = (await levelResponse.json()).level;
      expect((await write("PUT", `${levelPath}/${level.id}`, levelInput, secondCookie)).status).toBe(404);
      expect((await write("PATCH", `${levelPath}/${level.id}/enabled`, { enabled: false }, secondCookie)).status).toBe(404);
      expect((await write("PATCH", `${levelPath}/${level.id}/enabled`, { enabled: false }, firstCookie)).status).toBe(204);
      // 手动 DPS 写入接口已移除；DPS 只能由分红刷新任务按最新数据自动生成。
      expect((await write("PUT", `/api/portfolio/stocks/${stockId}/dps`, { value: "1.5" }, firstCookie)).status).toBe(404);
      const secondDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { cookie: secondCookie } });
      expect(Number((await secondDashboard.json()).stocks[0].sustainableDps)).toBe(2);
      const year = new Date().getUTCFullYear();
      const dividends = vi.spyOn(EastmoneyDividendProvider.prototype, "getDividendEvents").mockImplementation(async () => {
        // A concurrent material baseline change must be reviewed before overwrite.
        await pool.query("update dividend_profiles set sustainable_dps = 9 where user_id = $1 and stock_id = $2", [firstUser.id, stockId]);
        return [year - 3, year - 2, year - 1, year].map((eventYear) => ({
          symbol: "600000.SH", perShare: "1", exDividendDate: `${eventYear}-01-01`, source: "eastmoney" as const,
        }));
      });
      try {
        const refresh = await send("/api/refresh/jobs", { kind: "dividends" }, firstCookie);
        expect(refresh.status).toBe(202);
        await refresh.json();
        expect(await dispatchRefreshJobs(pool)).toMatchObject({ done: 0, partial: 1, errors: 1 });
        const guarded = (await pool.query("select sustainable_dps,dps_refresh_error from dividend_profiles where user_id=$1 and stock_id=$2",[firstUser.id,stockId])).rows[0];
        expect(Number(guarded.sustainable_dps)).toBe(9);
        expect(guarded.dps_refresh_error).toContain("核验期间");
        // A subsequent refresh confirms the material change with a second fetch.
        const reviewed = await send("/api/refresh/jobs", { kind: "dividends" }, firstCookie);
        const { jobId } = await reviewed.json();
        expect(await dispatchRefreshJobs(pool)).toMatchObject({ done: 1, errors: 0 });
        const job = await fetch(`${baseUrl}/api/refresh/jobs/${jobId}`, { headers: { cookie: firstCookie } });
        expect(await job.json()).toMatchObject({ status: "done", result: { processed: 1 } });
        const firstDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { cookie: firstCookie } });
        const [refreshedStock] = (await firstDashboard.json()).stocks;
        expect(Number(refreshedStock.sustainableDps)).toBe(1);
        expect(refreshedStock.dpsNote).toEqual(expect.any(String));
        expect(refreshedStock.dpsUpdatedAt).toEqual(expect.any(String));
      } finally {
        dividends.mockRestore();
      }
      expect((await write("PATCH", `${levelPath}/${level.id}/enabled`, { enabled: true }, firstCookie)).status).toBe(204);
      const client = await pool.connect();
      try {
        const repository = new PostgresMonitorRepository(client);
        const marketQuote = { symbol: "600000.SH", name: "测试股票", price: 10, source: "tencent" as const, timestamp: new Date().toISOString() };
        const provider = { getQuote: vi.fn().mockResolvedValue(marketQuote), getQuotes: vi.fn().mockResolvedValue([marketQuote]) };
        // This integration verifies transactions, independently of wall-clock market hours.
        expect((await monitorDividendYield(repository, provider, undefined, { enforceDataQuality: false })).alertsRecorded).toBe(1);
        expect((await monitorDividendYield(repository, provider, undefined, { enforceDataQuality: false })).alertsRecorded).toBe(0);
        const state = { userId: firstUser.id, stockId, buyLevelId: level.id, state: "rearmed" as const, lastYield: 0.01, lastTriggeredAt: null, rearmedAt: new Date().toISOString() };
        const expected = { targetYield: "0.05", targetAmount: "10000", sustainableDps: "1" };
        const history = { userId: firstUser.id, stockId, buyLevelId: level.id, price: 10, dividendYield: 0.01, sustainableDps: 1, message: "测试", quoteSource: "tencent" as const, triggeredAt: new Date().toISOString() };
        await expect(repository.saveAlertTransition({ ...state, state: "invalid" as typeof state.state }, history, expected)).rejects.toThrow();
        const persisted = await client.query("select state from alert_states where user_id = $1 and buy_level_id = $2", [firstUser.id, level.id]);
        expect(persisted.rows[0].state).toBe("triggered");
        const savedHistory = await client.query("select count(*)::integer as count from alert_history where user_id = $1", [firstUser.id]);
        expect(savedHistory.rows[0].count).toBe(1);
        expect(await repository.saveAlertTransition(state, null, { ...expected, sustainableDps: "9" })).toBe(false);
      } finally {
        client.release();
      }
      const firstGroups = await fetch(`${baseUrl}/api/watchlists`, { headers: { cookie: firstCookie } });
      const firstGroup = (await firstGroups.json()).groups[0];
      expect(firstGroup.stockCount).toBe(1);
      expect(firstGroup.color).toBe("#abcdef");
      expect((await fetch(`${baseUrl}/api/watchlists/${firstGroup.id}`, { method: "DELETE", headers: { cookie: firstCookie, origin } })).status).toBe(204);
      expect((await fetch(`${baseUrl}/api/watchlists/stocks/${stockId}`, { method: "DELETE", headers: { cookie: firstCookie, origin } })).status).toBe(200);
      const secondGroups = await fetch(`${baseUrl}/api/watchlists`, { headers: { cookie: secondCookie } });
      expect((await secondGroups.json()).groups[0].stockCount).toBe(1);
    } finally {
      quote.mockRestore();
    }
  });
});
