import { describe, expect, it, vi } from "vitest";
import { EastmoneyStockSearchProvider, type StockSearchFetcher } from "./stock-search.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("stock search providers", () => {
  it("parses A-share suggestions with exchange and pinyin", async () => {
    const fetcher: StockSearchFetcher = vi.fn(async () => response({
      QuotationCodeTable: {
        Data: [
          { Code: "601728", Name: "中国电信", PinYin: "ZGDX", QuoteID: "1.601728", Classify: "AStock" },
          { Code: "000333", Name: "美的集团", PinYin: "MDJT", QuoteID: "0.000333", Classify: "AStock" },
          { Code: "600000", Name: "非股票", PinYin: "", QuoteID: "1.600000", Classify: "Fund" },
        ],
      },
    }));
    const provider = new EastmoneyStockSearchProvider(fetcher);

    await expect(provider.search("zgdx")).resolves.toEqual([
      { symbol: "601728", exchange: "SH", name: "中国电信", pinyin: "ZGDX" },
      { symbol: "000333", exchange: "SZ", name: "美的集团", pinyin: "MDJT" },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://searchapi.eastmoney.com/api/suggest/get?input=zgdx&type=14",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("returns no results without making a request for a blank query", async () => {
    const fetcher = vi.fn() as StockSearchFetcher;
    const provider = new EastmoneyStockSearchProvider(fetcher);

    await expect(provider.search("   ")).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails explicitly on an invalid response", async () => {
    const provider = new EastmoneyStockSearchProvider(async () => response([]));

    await expect(provider.search("zgdx")).rejects.toThrow("股票搜索返回了无效数据");
  });
});
