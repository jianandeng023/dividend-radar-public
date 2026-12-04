import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./worker.mjs";

const browserOrigin = "https://radar.example.test";
const apiOrigin = "https://origin.example.test";
const env = { RADAR_API_ORIGIN: apiOrigin };

test("forwards API writes to the configured origin without caching session cookies", async (t) => {
  const sessionCookie = "dividend.sid=session; Path=/; HttpOnly; Secure; SameSite=Strict";
  const extraCookie = "extra=value; Expires=Fri, 01 Jan 2027 00:00:00 GMT";
  const fetcher = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, `${apiOrigin}/api/auth/login?source=watchlist`);
    assert.equal(options.method, "POST");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.get("origin"), browserOrigin);
    assert.equal(options.headers.get("authorization"), "Bearer example");
    assert.equal(options.headers.get("cookie"), "current=old");
    assert.equal(options.headers.get("content-type"), "application/json");
    assert.equal(options.headers.get("host"), null);
    assert.equal(options.headers.get("x-forwarded-for"), null);
    assert.equal(options.headers.get("ngrok-skip-browser-warning"), "1");
    assert.equal(await new Response(options.body).text(), '{"example":true}');

    const headers = new Headers({ "Cache-Control": "public, max-age=60" });
    headers.append("Set-Cookie", sessionCookie);
    headers.append("Set-Cookie", extraCookie);
    return Response.json({ ok: true }, { headers });
  });

  const response = await worker.fetch(new Request(`${browserOrigin}/api/auth/login?source=watchlist`, {
    method: "POST",
    headers: {
      origin: browserOrigin,
      authorization: "Bearer example",
      cookie: "current=old",
      "content-type": "application/json",
      host: "untrusted.example.test",
      "x-forwarded-for": "192.0.2.1",
    },
    body: '{"example":true}',
  }), env);

  assert.equal(fetcher.mock.callCount(), 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(response.headers.getSetCookie(), [sessionCookie, extraCookie]);
  assert.deepEqual(await response.json(), { ok: true });
});

test("preserves authentication rejection and rate-limit headers", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "请求来源无效" }, {
    status: 403,
    headers: { "RateLimit-Policy": '"20-in-15min"; q=20; w=900' },
  }));
  const response = await worker.fetch(new Request(`${browserOrigin}/api/auth/session`), env);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("ratelimit-policy"), '"20-in-15min"; q=20; w=900');
  assert.deepEqual(await response.json(), { error: "请求来源无效" });
});

test("does not forward static paths, invalid origins, or requests back to the Worker", async (t) => {
  const fetcher = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  assert.equal((await worker.fetch(new Request(`${browserOrigin}/missing.html`), env)).status, 404);
  const api = new Request(`${browserOrigin}/api/health`);
  for (const invalidOrigin of [
    undefined,
    "http://origin.example.test",
    "https://user:password@origin.example.test",
    "https://origin.example.test/path",
    "https://origin.example.test/?token=example",
    "https://origin.example.test/#private",
    browserOrigin,
  ]) {
    assert.equal((await worker.fetch(api, { RADAR_API_ORIGIN: invalidOrigin })).status, 502);
  }
  assert.equal(fetcher.mock.callCount(), 0);
});

test("contains upstream redirects and network failures", async (t) => {
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response("Redirect", {
    status: 307,
    headers: { Location: "https://elsewhere.example.test/" },
  }));
  const request = new Request(`${browserOrigin}/api/health`);
  const redirect = await worker.fetch(request, env);
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.get("location"), null);
  assert.equal(fetcher.mock.callCount(), 1);

  fetcher.mock.mockImplementation(async () => { throw new Error("origin offline"); });
  t.mock.method(console, "error", (event) => assert.deepEqual(event, { event: "radar_api_origin_unavailable" }));
  const unavailable = await worker.fetch(request, env);
  assert.equal(unavailable.status, 502);
  assert.equal(unavailable.headers.get("cache-control"), "private, no-store");
});
