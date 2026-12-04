import { describe, expect, it, vi } from "vitest";
import {
  EastmoneyKlineProvider,
  FallbackKlineProvider,
  KlineProviderError,
  TencentKlineProvider,
  type KlineFetcher,
  type KlineProvider,
} from "./kline.ts";

const tencentDailyBody = JSON.stringify({
  code: 0,
  msg: "",
  data: {
    sh601728: {
      qfqday: [
        ["2026-10-29", "6.890", "6.990", "6.990", "6.750", "1217701.000"],
        ["2026-10-30", "7.040", "7.010", "7.050", "6.920", "906385.000"],
      ],
    },
  },
});

const tencentIntradayBody = JSON.stringify({
  code: 0,
  msg: "",
  data: {
    sh601728: {
      data: {
        date: "20261030",
        data: [
          // Tencent reports cumulative volume in lots and cumulative turnover in CNY;
          // the 13:00 snapshot repeats the 11:30 cumulative values.
          "0930 7.04 35308 24856832.00",
          "0931 6.96 40100 28196352.00",
          "1130 6.98 120000 83800000.00",
          "1300 6.99 120000 83800000.00",
          "1500 7.01 906385 635849500.00",
          "1530 7.01 906400 635860000.00",
        ],
      },
      qt: {
        sh601728: ["1", "中国电信", "601728", "7.01", "6.99", "7.04"],
      },
    },
  },
});

const eastmoneyDailyBody = JSON.stringify({
  rc: 0,
  data: {
    code: "601728",
    preKPrice: 3.24,
    klines: [
      "2026-10-29,6.89,6.99,6.99,6.75,121770100,848883100.00,0.00",
      "2026-10-30,7.04,7.01,7.05,6.92,90638500,635849500.00,0.00",
    ],
  },
});

const eastmoneyIntradayBody = JSON.stringify({
  rc: 0,
  data: {
    code: "601728",
    preClose: 6.99,
    trends: [
      "2026-10-30 09:30,7.04,7.04,7.04,7.04,35308,24856832.00,7.040",
      "2026-10-30 09:31,6.99,6.96,7.05,6.92,4792,3339520.00,7.012",
    ],
  },
});

function fetchOnce(body: string, status = 200): KlineFetcher {
  return vi.fn(async () => new Response(body, { status }));
}

describe("tencent kline provider", () => {
  it("parses forward-adjusted daily candles in lots", async () => {
    const fetcher = fetchOnce(tencentDailyBody);
    const provider = new TencentKlineProvider(fetcher);

    const result = await provider.getKline("601728", "day", 320);

    expect(result.kind).toBe("period");
    if (result.kind !== "period") throw new Error("expected period kline");
    expect(result.symbol).toBe("601728.SH");
    expect(result.period).toBe("day");
    expect(fetcher).toHaveBeenCalledWith(
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh601728,day,,,320,qfq",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.bars).toHaveLength(2);
    expect(result.bars[1]).toMatchObject({
      date: "2026-10-30",
      time: null,
      open: 7.04,
      close: 7.01,
      high: 7.05,
      low: 6.92,
      volume: 906385,
      turnover: null,
      averagePrice: null,
    });
    expect(result.bars[1].timestamp).toBe(Date.parse("2026-10-30T00:00:00+08:00"));
  });

  it("reads unadjusted and qfq-prefixed weekly series keys", async () => {
    const body = JSON.stringify({
      code: 0,
      data: { sz000001: { week: [["2026-10-26", "10.10", "10.20", "10.30", "10.00", "50000"]] } },
    });
    const provider = new TencentKlineProvider(fetchOnce(body));

    const result = await provider.getKline("000001.SZ", "week");

    expect(result.kind).toBe("period");
    if (result.kind !== "period") throw new Error("expected period kline");
    expect(result.bars[0].date).toBe("2026-10-26");
  });

  it("drops non-positive forward-adjusted monthly bars while keeping recent positive ones", async () => {
    const body = JSON.stringify({
      code: 0,
      data: {
        sh600000: {
          qfqmonth: [
            ["2000-02-29", "-2.894", "-2.990", "-2.721", "-3.103", "1755490"],
            ["2013-01-31", "5.01", "5.10", "5.20", "4.95", "800000"],
            ["2026-10-30", "11.20", "11.35", "11.40", "11.10", "600000"],
          ],
        },
      },
    });
    const provider = new TencentKlineProvider(fetchOnce(body));

    const result = await provider.getKline("600000.SH", "month");

    expect(result.kind).toBe("period");
    if (result.kind !== "period") throw new Error("expected period kline");
    expect(result.bars.map((bar) => bar.date)).toEqual(["2013-01-31", "2026-10-30"]);
    expect(result.bars.every((bar) => bar.low > 0)).toBe(true);
  });

  it("still fails loudly on a non-finite OHLC value", async () => {
    const body = JSON.stringify({
      code: 0,
      data: { sh600000: { qfqmonth: [["2026-10-30", "oops", "11.35", "11.40", "11.10", "600000"]] } },
    });
    const provider = new TencentKlineProvider(fetchOnce(body));

    await expect(provider.getKline("600000.SH", "month")).rejects.toBeInstanceOf(KlineProviderError);
  });

  it("parses intraday points, derives per-minute volume and turnover-weighted average price", async () => {
    const fetcher = fetchOnce(tencentIntradayBody);
    const provider = new TencentKlineProvider(fetcher);

    const result = await provider.getKline("sh601728", "intraday");

    expect(result.kind).toBe("intraday");
    if (result.kind !== "intraday") throw new Error("expected intraday kline");
    expect(result.tradingDay).toBe("2026-10-30");
    expect(result.previousClose).toBe(6.99);
    // 1530 is the closing-auction stamp and must be filtered out.
    expect(result.bars).toHaveLength(5);
    expect(result.bars.map((bar) => bar.time)).toEqual(["09:30", "09:31", "11:30", "13:00", "15:00"]);
    expect(result.bars[1].volume).toBe(4792);
    expect(result.bars[1].turnover).toBe(3339520);
    expect(result.bars[3].volume).toBe(0);
    expect(result.bars[3].turnover).toBe(0);
    expect(result.bars[1].averagePrice).toBeCloseTo(28196352 / (40100 * 100), 6);
    expect(result.bars[4].timestamp).toBe(Date.parse("2026-10-30T15:00:00+08:00"));
  });

  it("fails explicitly on an envelope error code", async () => {
    const provider = new TencentKlineProvider(fetchOnce(JSON.stringify({ code: 1, data: {} })));

    await expect(provider.getKline("601728", "day")).rejects.toMatchObject({
      name: "KlineProviderError",
      provider: "tencent",
    });
  });

  it("fails explicitly on an empty series", async () => {
    const provider = new TencentKlineProvider(
      fetchOnce(JSON.stringify({ code: 0, data: { sh601728: { qfqday: [] } } })),
    );

    await expect(provider.getKline("601728", "day")).rejects.toBeInstanceOf(KlineProviderError);
  });

  it("rejects inconsistent OHLC ranges instead of rendering bad candles", async () => {
    const body = JSON.stringify({
      code: 0,
      data: { sh601728: { day: [["2026-10-30", "7.04", "7.01", "6.90", "6.92", "100"]] } },
    });
    const provider = new TencentKlineProvider(fetchOnce(body));

    await expect(provider.getKline("601728", "day")).rejects.toBeInstanceOf(KlineProviderError);
  });
});

describe("eastmoney kline provider", () => {
  it("parses daily candles and converts share volume to lots", async () => {
    const fetcher = fetchOnce(eastmoneyDailyBody);
    const provider = new EastmoneyKlineProvider(fetcher);

    const result = await provider.getKline("601728.SH", "day");

    expect(result.kind).toBe("period");
    if (result.kind !== "period") throw new Error("expected period kline");
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("secid=1.601728"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.bars[1].volume).toBe(906385);
    expect(result.bars[1].turnover).toBe(635849500);
  });

  it("drops non-positive forward-adjusted monthly bars", async () => {
    const body = JSON.stringify({
      data: {
        klines: [
          "1999-11-30,-1.48,-1.95,-1.40,-2.20,100000,200000.00",
          "2013-01-31,5.01,5.10,5.20,4.95,200000,1000000.00",
          "2026-10-30,11.20,11.35,11.40,11.10,300000,3400000.00",
        ],
      },
    });
    const provider = new EastmoneyKlineProvider(fetchOnce(body));

    const result = await provider.getKline("600000.SH", "month");

    expect(result.kind).toBe("period");
    if (result.kind !== "period") throw new Error("expected period kline");
    expect(result.bars.map((bar) => bar.date)).toEqual(["2013-01-31", "2026-10-30"]);
    expect(result.bars[0].volume).toBe(2000);
  });

  it("maps week and month periods to the correct klt codes", async () => {
    const body = JSON.stringify({ data: { klines: ["2026-10-30,7.04,7.01,7.05,6.92,1000,7000.00,0.00"] } });
    const fetcher = fetchOnce(body);
    const provider = new EastmoneyKlineProvider(fetcher);

    await provider.getKline("000001", "week");
    await provider.getKline("300750", "month");

    const calls = vi.mocked(fetcher).mock.calls;
    expect(calls[0][0]).toContain("secid=0.000001");
    expect(calls[0][0]).toContain("klt=102");
    expect(calls[1][0]).toContain("secid=0.300750");
    expect(calls[1][0]).toContain("klt=103");
  });

  it("parses intraday trends with the feed average price", async () => {
    const provider = new EastmoneyKlineProvider(fetchOnce(eastmoneyIntradayBody));

    const result = await provider.getKline("601728", "intraday");

    expect(result.kind).toBe("intraday");
    if (result.kind !== "intraday") throw new Error("expected intraday kline");
    expect(result.previousClose).toBe(6.99);
    expect(result.bars).toHaveLength(2);
    expect(result.bars[1]).toMatchObject({
      time: "09:31",
      open: 6.99,
      close: 6.96,
      high: 7.05,
      low: 6.92,
      volume: 4792,
      turnover: 3339520,
      averagePrice: 7.012,
    });
  });

  it("uses secid market 0 for Shenzhen stocks", async () => {
    const body = JSON.stringify({ data: { klines: ["2026-10-30,10,10,10,10,1000,10000.00,0"] } });
    const fetcher = fetchOnce(body);
    const provider = new EastmoneyKlineProvider(fetcher);

    await provider.getKline("sz000001", "day");

    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("secid=0.000001"), expect.anything());
  });
});

describe("fallback kline provider", () => {
  it("returns primary data on success", async () => {
    const primary: KlineProvider = {
      getKline: vi.fn().mockResolvedValue({ kind: "period", symbol: "601728.SH", period: "day", bars: [] }),
    };
    const fallback: KlineProvider = { getKline: vi.fn() };
    const result = await new FallbackKlineProvider(primary, fallback).getKline("601728", "day");

    expect(result.kind).toBe("period");
    expect(vi.mocked(fallback.getKline)).not.toHaveBeenCalled();
  });

  it("falls back after a primary failure and aggregates errors when both fail", async () => {
    const primary: KlineProvider = {
      getKline: vi.fn().mockRejectedValue(new KlineProviderError("tencent", "HTTP 503")),
    };
    const fallback: KlineProvider = {
      getKline: vi.fn()
        .mockResolvedValueOnce({ kind: "period", symbol: "601728.SH", period: "day", bars: [] })
        .mockRejectedValueOnce(new KlineProviderError("eastmoney", "HTTP 502")),
    };
    const provider = new FallbackKlineProvider(primary, fallback);

    await expect(provider.getKline("601728", "day")).resolves.toMatchObject({ kind: "period" });
    await expect(provider.getKline("601728", "day")).rejects.toMatchObject({
      name: "KlineProviderError",
      provider: "fallback",
    });
  });
});
