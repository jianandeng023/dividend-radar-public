import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { Pool } from "pg";
import { notificationRoutes } from "./notifications.ts";

describe("notification routes", () => {
  let server: Server;
  let baseUrl: string;
  let query: Mock<(sql?: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>>;

  beforeAll(async () => {
    query = vi.fn(async (_sql?: string, _values?: unknown[]) => ({ rows: [], rowCount: 0 }));
    const pool = { query, connect: async () => ({
      query: (sql: string, values?: unknown[]) => /^(begin|commit|rollback)$/.test(sql)
        ? Promise.resolve({ rows: [], rowCount: 0 }) : query(sql, values),
      release: () => {},
    }) } as unknown as Pool;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { session: { userId: string } }).session = { userId: "user-1" };
      next();
    });
    app.use("/api/notifications", notificationRoutes(pool, (_req, _res, next) => next()));
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No server address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  it("scopes channel and delivery queries to the session user", async () => {
    const channels = await fetch(`${baseUrl}/api/notifications/channels`);
    expect(channels.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("user_id = $1"), ["user-1"]);

    const deliveries = await fetch(`${baseUrl}/api/notifications/deliveries`);
    expect(deliveries.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("user_id = $1"), ["user-1", null, null, 21]);
    expect(await deliveries.json()).toEqual({deliveries:[],nextCursor:null});
  });

  it("validates delivery filtering and pagination before querying", async () => {
    query.mockClear();
    for (const path of ["?status=unknown","?cursor=not-a-uuid","?status=all&status=failed"]) {
      expect((await fetch(`${baseUrl}/api/notifications/deliveries${path}`)).status).toBe(400);
    }
    expect(query).not.toHaveBeenCalled();
    const response=await fetch(`${baseUrl}/api/notifications/deliveries?status=attention`);
    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledWith(expect.any(String),["user-1",["failed","dead","skipped"],null,21]);
  });

  it("rejects malformed channel payloads before touching the database", async () => {
    query.mockClear();
    const response = await fetch(`${baseUrl}/api/notifications/channels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "unknown", target: "x" }),
    });
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("accepts a Turbo key for the current account and rejects an incompatible key", async () => {
    query.mockClear();
    const create = (target: string) => fetch(`${baseUrl}/api/notifications/channels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel: "serverchan", target }),
    });
    expect((await create("sctp123tWrongVersion")).status).toBe(400);
    expect(query).not.toHaveBeenCalled();

    expect((await create("  SCT-test-key  ")).status).toBe(201);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("insert into notification_channels"), [
      "user-1", "serverchan", "SCT-test-key", true, "triggered",
    ]);
  });

  it("rejects invalid channel ids", async () => {
    query.mockClear();
    const response = await fetch(`${baseUrl}/api/notifications/channels/not-a-uuid`, { method: "DELETE" });
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("resolves a reminder for the session user and returns the new state", async () => {
    query.mockClear();
    query.mockResolvedValueOnce({
      rows: [{ id: "11111111-1111-4111-8111-111111111111", resolution: "executed", resolutionNote: null, resolvedAt: "2026-11-06T00:00:00.000Z" }],
      rowCount: 1,
    });
    const response = await fetch(`${baseUrl}/api/notifications/alerts/11111111-1111-4111-8111-111111111111/resolve`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolution: "executed" }),
    });
    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("where id = $1 and user_id = $2"),
      ["11111111-1111-4111-8111-111111111111", "user-1", "executed", null, null, false, false],
    );
    const body = await response.json();
    expect(body.alert.resolution).toBe("executed");
  });

  it("rejects invalid resolution payloads and unknown reminders", async () => {
    query.mockClear();
    const bad = await fetch(`${baseUrl}/api/notifications/alerts/11111111-1111-4111-8111-111111111111/resolve`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolution: "done" }),
    });
    expect(bad.status).toBe(400);
    expect(query).not.toHaveBeenCalled();

    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const missing = await fetch(`${baseUrl}/api/notifications/alerts/11111111-1111-4111-8111-111111111111/resolve`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolution: "dismissed" }),
    });
    expect(missing.status).toBe(404);
  });
});
