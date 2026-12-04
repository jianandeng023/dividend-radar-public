import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { FallbackQuoteProvider } from "@dividend-radar/core/providers/quote";
import { createApp } from "./app.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("position management", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const origin = "http://127.0.0.1:3000";
  const emails = [`position-${randomUUID()}@example.com`, `position-${randomUUID()}@example.com`];
  const password = "test-password-123";
  let server: Server;
  let baseUrl: string;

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
    vi.restoreAllMocks();
    await pool.query("delete from profiles where email = any($1::text[])", [emails]);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await pool.end();
  });

  it("saves, updates, reads and deletes only the current user's watchlist position", async () => {
    vi.spyOn(FallbackQuoteProvider.prototype, "getQuote").mockResolvedValue({
      symbol: "600000.SH", name: "测试股票", price: 10, source: "tencent", timestamp: "2026-01-01T00:00:00Z",
    });
    const send = (path: string, method: string, body?: unknown, cookie?: string, requestOrigin = origin) => fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", origin: requestOrigin, ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const cookies: string[] = [];
    for (const email of emails) {
      expect((await send("/api/auth/register", "POST", { email, password })).status).toBe(201);
      const login = await send("/api/auth/login", "POST", { email, password });
      expect(login.status).toBe(200);
      cookies.push(login.headers.get("set-cookie")!.split(";")[0]);
    }
    const firstStock = await send("/api/watchlists/stocks", "POST", { symbol: "600000.SH" }, cookies[0]);
    expect(firstStock.status).toBe(201);
    const stockId = (await firstStock.json()).stock.id;
    const endpoint = `/api/portfolio/stocks/${stockId}/position`;
    const initial = { shares: "100.25", averageCost: "12.34567890", targetAmount: "2500.50" };

    expect((await send(endpoint, "PUT", initial)).status).toBe(401);
    expect((await send(endpoint, "PUT", initial, cookies[0], "http://evil.example")).status).toBe(403);
    expect((await send(endpoint, "PUT", initial, cookies[1])).status).toBe(404);
    for (const invalid of [
      { ...initial, shares: "-1" }, { ...initial, shares: "0.00001" },
      { ...initial, averageCost: "1.123456789" }, { ...initial, targetAmount: "1.234" },
      { ...initial, shares: "1000000000000" }, { ...initial, userId: randomUUID() },
    ]) expect((await send(endpoint, "PUT", invalid, cookies[0])).status).toBe(400);

    const saved = await send(endpoint, "PUT", initial, cookies[0]);
    expect(saved.status).toBe(200);
    expect((await saved.json()).position).toEqual({ shares: 100.25, averageCost: 12.3456789, targetAmount: 2500.5, openingAsOf: null, needsDateVerification: true });
    const dashboard = await send("/api/dashboard", "GET", undefined, cookies[0]);
    expect((await dashboard.json()).stocks[0].position).toMatchObject({ shares: 100.25, averageCost: 12.3456789, targetAmount: 2500.5, dilutedCost: 12.3456789, sellAdjustedCost: 12.3456789 });

    expect((await send("/api/watchlists/stocks", "POST", { symbol: "600000.SH" }, cookies[1])).status).toBe(201);
    const other = await send(endpoint, "PUT", { shares: "50", averageCost: null, targetAmount: null }, cookies[1]);
    expect(other.status).toBe(200);
    const updated = await send(endpoint, "PUT", { shares: "200", averageCost: null, targetAmount: "0" }, cookies[0]);
    expect((await updated.json()).position).toEqual({ shares: 200, averageCost: null, targetAmount: 0, openingAsOf: null, needsDateVerification: true });
    expect((await send(endpoint, "DELETE", undefined, cookies[0])).status).toBe(204);
    expect((await send(endpoint, "DELETE", undefined, cookies[0])).status).toBe(404);
    const otherDashboard = await send("/api/dashboard", "GET", undefined, cookies[1]);
    expect((await otherDashboard.json()).stocks[0].position).toEqual({ shares: 50, averageCost: null, targetAmount: null, netInvestment: null, dilutedCost: null, sellAdjustedCost: null });

    expect((await send(endpoint, "PUT", initial, cookies[0])).status).toBe(200);
    // Unfollowing preserves a concurrently saved opening balance.
    const [removal, concurrentSave] = await Promise.all([
      send(`/api/watchlists/stocks/${stockId}`, "DELETE", undefined, cookies[0]),
      send(endpoint, "PUT", initial, cookies[0]),
    ]);
    expect(removal.status).toBe(200);
    expect([200, 404]).toContain(concurrentSave.status);
    const afterRemoval = await send("/api/dashboard", "GET", undefined, cookies[0]);
    expect((await afterRemoval.json()).stocks).toEqual([]);
    const orphan = await pool.query(
      "select count(*)::int as count from positions p join profiles u on p.user_id = u.id where u.email = $1 and p.stock_id = $2",
      [emails[0], stockId],
    );
    expect(orphan.rows[0].count).toBe(1);
  });
});
