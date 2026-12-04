import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatchlistGroup, deleteWatchlistGroup, listWatchlistGroups, searchWatchlistStocks } from "./watchlist-api";

afterEach(() => vi.unstubAllGlobals());

describe("watchlist API", () => {
  it("loads groups returned by the server", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ groups: [{ id: "group-1", name: "核心收息", sortOrder: 0, stockCount: 2, color: "#e8cbd5" }] })));
    await expect(listWatchlistGroups()).resolves.toEqual([{ id: "group-1", name: "核心收息", sortOrder: 0, stockCount: 2, color: "#e8cbd5" }]);
  });

  it("surfaces server validation and ownership errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "分组名称或排序无效" }, { status: 400 })));
    await expect(createWatchlistGroup(" ", 0)).rejects.toThrow("分组名称或排序无效");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "分组不存在" }, { status: 404 })));
    await expect(deleteWatchlistGroup({ id: "group-1", name: "核心收息", sortOrder: 0, stockCount: 1, color: "#e8cbd5" })).rejects.toThrow("分组不存在");
  });

  it("encodes stock search queries", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ stocks: [] }));
    vi.stubGlobal("fetch", fetcher);
    await searchWatchlistStocks("浦发 & 银行");
    expect(fetcher.mock.calls[0][0]).toBe("/api/watchlists/stocks/search?query=%E6%B5%A6%E5%8F%91%20%26%20%E9%93%B6%E8%A1%8C");
  });
});
