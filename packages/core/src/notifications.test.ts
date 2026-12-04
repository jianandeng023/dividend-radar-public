import { describe, expect, it, vi } from "vitest";
import {
  BarkNotificationProvider,
  NotificationProviderError,
  ServerChanNotificationProvider,
  type NotificationFetcher,
} from "./notifications.ts";

function fetchOnce(body: string, status = 200): NotificationFetcher {
  return vi.fn(async () => new Response(body, { status }));
}

describe("Bark notification provider", () => {
  it("sends a JSON payload to the configured Bark endpoint", async () => {
    const fetcher = fetchOnce(JSON.stringify({ code: 200, message: "success" }));
    const provider = new BarkNotificationProvider("test-device-key", {
      baseUrl: "https://bark.example.test/",
      fetcher,
    });

    await provider.send({
      title: "中国电信进入一级买入区",
      body: "当前股息率 5.02%",
      level: "active",
      group: "Dividend Radar",
      url: "https://radar.example.test/stocks/601728",
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetcher).mock.calls[0];
    expect(url).toBe("https://bark.example.test/test-device-key");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual({
      title: "中国电信进入一级买入区",
      body: "当前股息率 5.02%",
      level: "active",
      group: "Dividend Radar",
      url: "https://radar.example.test/stocks/601728",
    });
  });

  it("rejects an HTTP failure without exposing the device key", async () => {
    const deviceKey = "private-device-key";
    const provider = new BarkNotificationProvider(deviceKey, { fetcher: fetchOnce("", 503) });

    const error = await provider.send({ title: "title", body: "body" }).catch((caught) => caught);

    expect(error).toBeInstanceOf(NotificationProviderError);
    expect(String(error)).not.toContain(deviceKey);
    expect(String(error)).toContain("HTTP 503");
  });

  it("rejects a Bark application-level error even when HTTP succeeds", async () => {
    const provider = new BarkNotificationProvider("test-device-key", {
      fetcher: fetchOnce(JSON.stringify({ code: 400, message: "bad device key" })),
    });

    await expect(provider.send({ title: "title", body: "body" })).rejects.toThrow("code 400");
  });

  it("rejects invalid configuration and empty notification content", async () => {
    expect(() => new BarkNotificationProvider("", { fetcher: fetchOnce("") })).toThrow(
      "device key must not be empty",
    );
    expect(() => new BarkNotificationProvider("test-device-key", { baseUrl: "file:///tmp" })).toThrow(
      "baseUrl must use HTTP or HTTPS",
    );

    const provider = new BarkNotificationProvider("test-device-key", { fetcher: fetchOnce("") });
    await expect(provider.send({ title: " ", body: "body" })).rejects.toThrow("title must not be empty");
    await expect(provider.send({ title: "title", body: " " })).rejects.toThrow("body must not be empty");
  });

  it("converts an aborted request into an explicit provider error", async () => {
    const fetcher: NotificationFetcher = vi.fn(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const provider = new BarkNotificationProvider("test-device-key", { fetcher, timeoutMs: 5 });

    await expect(provider.send({ title: "title", body: "body" })).rejects.toThrow("request failed");
  });
});

describe("Server酱 Turbo notification provider", () => {
  it("uses the fixed HTTPS endpoint and sends a single-line title within the service limit", async () => {
    const fetcher = fetchOnce(JSON.stringify({ code: 0 }));
    const provider = new ServerChanNotificationProvider(" SCT-testKey ", fetcher);
    const longTitle = "中国平安进入\n一级买入区".repeat(5);

    await provider.send({ title: longTitle, body: "当前股息率：5.02%" });

    const [url, request] = vi.mocked(fetcher).mock.calls[0];
    expect(url).toBe("https://sctapi.ftqq.com/SCT-testKey.send");
    expect(request).toMatchObject({ method: "POST", redirect: "error" });
    expect(Object.fromEntries(request?.body as URLSearchParams)).toEqual({
      title: longTitle.replace(/\n/g, " ").slice(0, 32),
      desp: "当前股息率：5.02%",
    });
  });

  it("requires a Turbo key and an explicit success code without surfacing credentials", async () => {
    expect(() => new ServerChanNotificationProvider("sctp123tsecret")).toThrow("SendKey 格式无效");
    const key = "SCT-privateKey";
    const message = { title: "股息雷达", body: "达标测试" };
    const rejected = new ServerChanNotificationProvider(key, fetchOnce(JSON.stringify({ code: 400, message: key })));
    const malformed = new ServerChanNotificationProvider(key, fetchOnce("{}"));
    const unavailable = new ServerChanNotificationProvider(key, fetchOnce(key, 503));

    await expect(rejected.send(message)).rejects.toThrow(/^Server酱拒绝投递（代码 400）$/);
    await expect(malformed.send(message)).rejects.toThrow("响应无效");
    await expect(unavailable.send(message)).rejects.toThrow(/^Server酱返回 HTTP 503$/);
  });
});
