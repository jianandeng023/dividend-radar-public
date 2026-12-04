import { describe, expect, it, vi } from "vitest";
import {
  FallbackQuoteProvider,
  QuoteProviderError,
  SinaQuoteProvider,
  TencentQuoteProvider,
  type Quote,
  type QuoteFetcher,
  type QuoteProvider,
} from "./quote.ts";

const tencentBody = Buffer.concat([
  Buffer.from('v_sh600519="1~', "ascii"),
  Buffer.from([0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8]),
  Buffer.from('~600519~1309.22~1308.55~1308.66~24976~12060~12916~1309.22~2~1309.21~5~1309.20~97~1309.19~3~1309.18~13~1309.23~1~1309.28~1~1309.70~1~1309.79~2~1309.80~1~~20260807161437~0.67~0.05~1315.28~1301.00";', "ascii"),
]);
const sinaBody = Buffer.concat([
  Buffer.from('var hq_str_sz000001="', "ascii"),
  Buffer.from([0xc6, 0xbd, 0xb0, 0xb2, 0xd2, 0xf8, 0xd0, 0xd0]),
  Buffer.from(',10.50,10.40,10.60,10.70,10.20,10.59,10.60,100,105000,1,10.59,2,10.58,3,10.57,4,10.56,5,10.55,6,10.60,7,10.61,8,10.62,9,10.63,10,10.64,2026-08-07,15:00:00,00,D";', "ascii"),
]);

function response(body: string | Uint8Array, status = 200): Response {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  return new Response(buffer, { status });
}

function fetchOnce(body: string | Uint8Array, status = 200): QuoteFetcher {
  return vi.fn(async () => response(body, status));
}

describe("quote providers", () => {
  it("parses Tencent quotes and canonicalizes symbols", async () => {
    const fetcher = fetchOnce(tencentBody);
    const provider = new TencentQuoteProvider(fetcher);

    await expect(provider.getQuote("600519.SH")).resolves.toMatchObject({
      symbol: "600519.SH",
      name: "贵州茅台",
      price: 1309.22,
      previousClose: 1308.55,
      timestamp: "2026-08-07T16:14:37+08:00",
      source: "tencent",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://qt.gtimg.cn/q=sh600519",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("parses a batch of Sina quotes", async () => {
    const fetcher = fetchOnce(sinaBody);
    const provider = new SinaQuoteProvider(fetcher);

    await expect(provider.getQuotes(["000001", "SZ000001"])).resolves.toEqual([
      expect.objectContaining({
        symbol: "000001.SZ",
        name: "平安银行",
        price: 10.6,
        previousClose: 10.4,
        timestamp: "2026-08-07T15:00:00+08:00",
        source: "sina",
      }),
      expect.objectContaining({ symbol: "000001.SZ" }),
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://hq.sinajs.cn/list=sz000001",
      expect.objectContaining({ headers: { Referer: "https://finance.sina.com.cn/" } }),
    );
  });

  it("falls back to the secondary provider when the primary fails", async () => {
    const primary: QuoteProvider = {
      getQuote: vi.fn(),
      getQuotes: vi.fn().mockRejectedValue(new QuoteProviderError("tencent", "HTTP 503")),
    };
    const fallbackQuote: Quote = {
      symbol: "600519.SH",
      name: "贵州茅台",
      price: 1309.22,
      previousClose: 1308.55,
      timestamp: "2026-08-07T16:14:37+08:00",
      source: "sina",
    };
    const fallback: QuoteProvider = {
      getQuote: vi.fn(),
      getQuotes: vi.fn().mockResolvedValue([fallbackQuote]),
    };
    const provider = new FallbackQuoteProvider(primary, fallback);

    await expect(provider.getQuote("600519")).resolves.toEqual(fallbackQuote);
    expect(primary.getQuotes).toHaveBeenCalledWith(["600519"]);
    expect(fallback.getQuotes).toHaveBeenCalledWith(["600519"]);
  });

  it("fails explicitly when a provider returns no requested quote", async () => {
    const provider = new TencentQuoteProvider(fetchOnce(""));

    await expect(provider.getQuote("600519")).rejects.toMatchObject({
      name: "QuoteProviderError",
      provider: "tencent",
    });
  });

  it("rejects invalid symbols before making a request", async () => {
    const fetcher = fetchOnce(tencentBody);
    const provider = new TencentQuoteProvider(fetcher);

    await expect(provider.getQuote("AAPL")).rejects.toThrow("unsupported A-share symbol");
    expect(fetcher).not.toHaveBeenCalled();
  });

  const now = () => Date.parse("2026-11-16T02:00:00Z");
  const quote = (symbol: string, timestamp: string, source: Quote["source"] = "tencent"): Quote => ({ symbol, timestamp, source, price: 10 });
  const feed = (quotes: Quote[]): QuoteProvider => ({ getQuote: vi.fn(), getQuotes: vi.fn().mockResolvedValue(quotes) });
  it("tries a secondary source only for stale or missing symbols in a mixed batch", async () => {
    const fresh = quote("600519.SH", "2026-11-16T01:59:00Z");
    const stale = quote("000001.SZ", "2026-11-13T07:00:00Z");
    const next = quote("000001.SZ", "2026-11-16T01:59:30Z", "sina");
    const primary = feed([fresh, stale]); const fallback = feed([next]);
    const provider = new FallbackQuoteProvider(primary, fallback, now);
    expect(await provider.getQuotes(["600519.SH", "000001.SZ"])).toEqual([fresh, next]);
    expect(fallback.getQuotes).toHaveBeenCalledWith(["000001.SZ"]);
  });

  it("keeps real provider records when both batch responses contain malformed or missing symbols", async () => {
    const tencent = fetchOnce(Buffer.concat([Buffer.from('v_sz000001="1~Test~000001~0";'), tencentBody]));
    const sina = fetchOnce(Buffer.concat([Buffer.from('hq_str_sh601398="invalid";'), sinaBody]));
    const provider = new FallbackQuoteProvider(
      new TencentQuoteProvider(tencent),
      new SinaQuoteProvider(sina),
      () => Date.parse("2026-08-07T16:15:00+08:00"),
    );

    expect(await provider.getQuotes(["000001.SZ", "601398.SH", "600519.SH"])).toEqual([
      expect.objectContaining({ symbol: "000001.SZ", source: "sina", price: 10.6 }),
      expect.objectContaining({ symbol: "600519.SH", source: "tencent", price: 1309.22 }),
    ]);
    expect(sina).toHaveBeenCalledWith(
      "https://hq.sinajs.cn/list=sz000001,sh601398",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await expect(provider.getQuote("601398.SH")).rejects.toBeInstanceOf(QuoteProviderError);
  });

  it("rejects invalid/future primary records and retains a genuine stale reference when feeds cannot improve it", async () => {
    const stale = quote("600519.SH", "2026-11-13T07:00:00Z");
    const fallback = feed([quote("600519.SH", "2026-11-12T07:00:00Z", "sina")]);
    expect(await new FallbackQuoteProvider(feed([stale]), fallback, now).getQuote("600519.SH")).toEqual(stale);
    expect(await new FallbackQuoteProvider(feed([{...stale, timestamp:"2026-11-17T07:00:00Z"}]), feed([stale]), now).getQuote("600519.SH")).toEqual(stale);
    expect(await new FallbackQuoteProvider(feed([{...stale, price:0}]), feed([stale]), now).getQuote("600519.SH")).toEqual(stale);
    const unavailable = {getQuote:vi.fn(),getQuotes:vi.fn().mockRejectedValue(new Error("offline"))};
    expect(await new FallbackQuoteProvider(feed([stale]), unavailable, now).getQuote("600519.SH")).toEqual(stale);
    await expect(new FallbackQuoteProvider(feed([{...stale, price:NaN}]), unavailable, now).getQuote("600519.SH")).rejects.toBeInstanceOf(QuoteProviderError);
  });
  it("keeps a recent completed-session reference during a holiday without redundant fallback", async () => {
    const priorClose = quote("600519.SH", "2026-09-30T07:00:00Z");
    const fallback = feed([]);
    expect(await new FallbackQuoteProvider(feed([priorClose]), fallback, () => Date.parse("2026-10-05T02:00:00Z")).getQuote("600519.SH")).toEqual(priorClose);
    expect(fallback.getQuotes).not.toHaveBeenCalled();
  });
});
