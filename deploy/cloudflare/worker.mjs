import { parseApiOrigin } from "./api-origin.mjs";

const apiRequestHeaders = ["accept", "authorization", "content-type", "cookie", "origin"];
const privateCacheControl = "private, no-store";

function originUnavailable() {
  return Response.json({ error: "服务暂时不可用，请稍后重试" }, {
    status: 502,
    headers: { "Cache-Control": privateCacheControl },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return new Response("Not found", { status: 404 });
    }

    const upstream = parseApiOrigin(env.RADAR_API_ORIGIN);
    if (!upstream || upstream.origin === url.origin) return originUnavailable();

    try {
      upstream.pathname = url.pathname;
      upstream.search = url.search;

      const headers = new Headers();
      for (const name of apiRequestHeaders) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      headers.set("ngrok-skip-browser-warning", "1");

      const response = await fetch(upstream, {
        method: request.method,
        body: request.body,
        headers,
        cache: "no-store",
        redirect: "manual",
      });

      if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
        await response.body?.cancel();
        return originUnavailable();
      }

      const apiResponse = new Response(response.body, response);
      apiResponse.headers.set("Cache-Control", privateCacheControl);
      return apiResponse;
    } catch {
      console.error({ event: "radar_api_origin_unavailable" });
      return originUnavailable();
    }
  },
};
