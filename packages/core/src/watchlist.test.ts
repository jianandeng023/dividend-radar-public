import { describe, expect, it } from "vitest";
import { parseWatchlistCommand } from "./watchlist.ts";

describe("watchlist commands", () => {
  it("normalizes an add command and applies the default watchlist", () => {
    expect(parseWatchlistCommand({ action: "add", symbol: " 600519 " })).toEqual({
      action: "add",
      symbol: "600519",
      watchlistName: "默认自选",
    });
  });

  it("preserves a custom watchlist name", () => {
    expect(parseWatchlistCommand({ action: "add", symbol: "000333.SZ", watchlistName: "核心收息" })).toEqual({
      action: "add",
      symbol: "000333.SZ",
      watchlistName: "核心收息",
    });
  });

  it("parses a remove command", () => {
    expect(parseWatchlistCommand({ action: "remove", stockId: "stock-1" })).toEqual({
      action: "remove",
      stockId: "stock-1",
    });
  });

  it("parses a stock search command", () => {
    expect(parseWatchlistCommand({ action: "search", query: " zgdx " })).toEqual({
      action: "search",
      query: "zgdx",
    });
  });

  it("rejects malformed commands", () => {
    expect(() => parseWatchlistCommand(null)).toThrow("request body must be an object");
    expect(() => parseWatchlistCommand({ action: "add", symbol: "" })).toThrow("symbol");
    expect(() => parseWatchlistCommand({ action: "update", stockId: "stock-1" })).toThrow("action");
  });
});
