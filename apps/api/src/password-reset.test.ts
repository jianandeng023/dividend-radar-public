import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createApp } from "./app.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("password reset", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const origin = "http://127.0.0.1:3000";
  const firstEmail = `reset-${randomUUID()}@example.test`;
  const secondEmail = `reset-${randomUUID()}@example.test`;
  const password = "original-password-123";
  const newPassword = "replacement-password-456";
  const mailer = { send: vi.fn(async (_to: string, _url: string) => {}) };
  const users: string[] = [];
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp({
      pool, appOrigin: origin, sessionSecret: "password-reset-test-secret-32-bytes", secureCookies: false,
      passwordResetMailer: mailer,
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No server address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await pool.query("delete from app_sessions where sess::jsonb ->> 'userId' = any($1::text[])", [users]);
    await pool.query("delete from profiles where id = any($1::uuid[])", [users]);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await pool.end();
  });

  const send = (path: string, body: unknown, cookie?: string, requestOrigin = origin) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: requestOrigin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  it("sends a single-use link, changes only the intended account, and revokes old sessions", async () => {
    for (const email of [firstEmail, secondEmail]) {
      expect((await send("/api/auth/register", { email, password })).status).toBe(201);
    }
    const login = (email: string, value = password) => send("/api/auth/login", { email, password: value });
    const firstLogin = await login(firstEmail);
    const otherLogin = await login(secondEmail);
    const firstUser = (await firstLogin.json()).user;
    const otherUser = (await otherLogin.json()).user;
    users.push(firstUser.id, otherUser.id);
    const firstCookie = firstLogin.headers.get("set-cookie")!.split(";")[0];
    const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0];
    const previousSessions = await pool.query("select sid, sess, expire from app_sessions where sess::jsonb ->> 'userId' = $1", [firstUser.id]);
    expect(previousSessions.rowCount).toBe(1);

    const request = (email: string, requestOrigin = origin) =>
      send("/api/auth/password-reset/request", { email }, undefined, requestOrigin);
    expect((await request(firstEmail, "http://evil.example")).status).toBe(403);
    const unknown = await request(`unknown-${randomUUID()}@example.test`);
    const known = await request(firstEmail);
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(await unknown.json()).toEqual(await known.json());
    await vi.waitFor(() => expect(mailer.send).toHaveBeenCalledTimes(1));
    const [recipient, link] = mailer.send.mock.calls[0];
    expect(recipient).toBe(firstEmail);
    const url = new URL(link);
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe("/reset-password");
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await pool.query("select token_hash from password_reset_tokens where user_id = $1", [firstUser.id]);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].token_hash).not.toContain(token);

    expect((await request(firstEmail)).status).toBe(202);
    await vi.waitFor(async () => {
      const tokens = await pool.query("select count(*)::int as count from password_reset_tokens where user_id = $1", [firstUser.id]);
      expect(tokens.rows[0].count).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mailer.send).toHaveBeenCalledTimes(1);

    const confirm = () => send("/api/auth/password-reset/confirm", { token, password: newPassword });
    const confirmations = await Promise.all([confirm(), confirm()]);
    expect(confirmations.map((response) => response.status).sort()).toEqual([200, 400]);
    expect((await confirm()).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie: firstCookie } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie: otherCookie } })).status).toBe(200);
    expect((await login(firstEmail)).status).toBe(401);
    expect((await login(firstEmail, newPassword)).status).toBe(200);

    const stale = previousSessions.rows[0];
    await pool.query("insert into app_sessions (sid, sess, expire) values ($1, $2, $3)", [stale.sid, stale.sess, stale.expire]);
    expect((await fetch(`${baseUrl}/api/auth/session`, { headers: { cookie: firstCookie } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/watchlists`, { headers: { cookie: firstCookie } })).status).toBe(401);

    const expiredToken = randomBytes(32).toString("base64url");
    await pool.query(
      "insert into password_reset_tokens (user_id, token_hash, expires_at) values ($1, $2, now() - interval '1 second')",
      [firstUser.id, createHash("sha256").update(expiredToken).digest("hex")],
    );
    expect((await send("/api/auth/password-reset/confirm", { token: expiredToken, password: newPassword })).status).toBe(400);
    expect((await send("/api/auth/password-reset/confirm", { token, password: "short" })).status).toBe(400);
  });

  it("reports unavailable email configuration consistently", async () => {
    const app = createApp({ pool, appOrigin: origin, sessionSecret: "password-reset-test-secret-32-bytes", secureCookies: false });
    const unavailable = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      const address = unavailable.address();
      if (!address || typeof address === "string") throw new Error("No server address");
      const request = (email: string) => fetch(`http://127.0.0.1:${address.port}/api/auth/password-reset/request`, {
        method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email }),
      });
      const [known, unknown] = await Promise.all([request(firstEmail), request("unknown@example.test")]);
      expect(known.status).toBe(503);
      expect(unknown.status).toBe(503);
      expect(await known.json()).toEqual(await unknown.json());
    } finally {
      await new Promise<void>((resolve, reject) => unavailable.close((error) => error ? reject(error) : resolve()));
    }
  });
});
