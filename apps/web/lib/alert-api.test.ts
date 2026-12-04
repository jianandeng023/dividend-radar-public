import { afterEach, describe, expect, it, vi } from "vitest";
import { markAlertHistoryRead } from "./alert-api";

afterEach(() => vi.unstubAllGlobals());

describe("markAlertHistoryRead", () => {
  it("accepts a successful empty response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(markAlertHistoryRead("alert-1")).resolves.toBeUndefined();
  });

  it("returns the server error when the update is rejected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "提醒不存在" }, { status: 404 })));
    await expect(markAlertHistoryRead("alert-1")).rejects.toThrow("提醒不存在");
  });
});
