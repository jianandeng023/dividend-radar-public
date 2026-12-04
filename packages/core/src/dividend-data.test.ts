import { describe, expect, it } from "vitest";
import { DividendAmountConflictError, calculateHistoricalAverageDps, calculateTrailingDps, resolveAutomaticDps } from "./dividend-data.ts";

describe("trailing DPS", () => {
  it("sums implemented dividends in the last twelve months", () => {
    const result = calculateTrailingDps([
      { symbol: "601728.SH", perShare: "0.0908", exDividendDate: "2026-06-10", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.1812", exDividendDate: "2025-09-04", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.0927", exDividendDate: "2025-06-11", source: "eastmoney" },
    ], new Date("2026-08-08T00:00:00Z"));

    expect(result?.value.toString()).toBe("0.272");
    expect(result).toMatchObject({ periodStart: "2025-08-08", periodEnd: "2026-08-08", eventCount: 2 });
  });

  it("deduplicates repeated source records and returns null without events", () => {
    const event = { symbol: "600519.SH", perShare: "1.00", exDividendDate: "2026-01-01", source: "eastmoney" as const };

    const duplicate = { ...event, perShare: "1.0000", exDividendDate: "2026-01-01T00:00:00" };
    const anotherStock = { ...event, symbol: "000001.SZ", perShare: "0.2" };
    const result = calculateTrailingDps([event, duplicate, anotherStock], new Date("2026-08-08T00:00:00Z"));
    expect(result?.value.toString()).toBe("1.2");
    expect(result?.eventCount).toBe(2);
    expect(calculateTrailingDps([], new Date("2026-08-08T00:00:00Z"))).toBeNull();
  });

  it("averages the last three complete calendar years", () => {
    const result = calculateHistoricalAverageDps([
      { symbol: "601728.SH", perShare: "0.2192", exDividendDate: "2023-06-09", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.2571", exDividendDate: "2024-06-13", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.2739", exDividendDate: "2025-09-04", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.0908", exDividendDate: "2026-06-10", source: "eastmoney" },
    ], new Date("2026-08-08T00:00:00Z"));

    expect(result?.value.toString()).toBe("0.25006666666666666667");
    expect(result).toMatchObject({ startYear: 2023, endYear: 2025, yearCount: 3 });
    expect(result?.annualTotals).toEqual({ 2023: "0.2192", 2024: "0.2571", 2025: "0.2739" });
  });

  it("rejects invalid event dates and dividend amounts", () => {
    expect(() => calculateTrailingDps([
      { symbol: "600519.SH", perShare: "1.00", exDividendDate: "2026-02-30", source: "eastmoney" },
    ])).toThrow("invalid ex-dividend date");
    expect(() => calculateTrailingDps([
      { symbol: "600519.SH", perShare: "0", exDividendDate: "2026-01-01", source: "eastmoney" },
    ])).toThrow("invalid dividend per share");
  });
});

describe("automatic DPS resolution", () => {
  const now = new Date("2026-11-05T00:00:00Z");

  it("prefers the three complete calendar years average", () => {
    const result = resolveAutomaticDps([
      { symbol: "601728.SH", perShare: "0.2192", exDividendDate: "2023-06-09", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.2571", exDividendDate: "2024-06-13", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.2739", exDividendDate: "2025-09-04", source: "eastmoney" },
      { symbol: "601728.SH", perShare: "0.0908", exDividendDate: "2026-06-10", source: "eastmoney" },
    ], now);

    expect(result?.basis).toBe("three_year_average");
    expect(result?.sustainable.toString()).toBe("0.25");
    expect(result?.trailing?.value.toString()).toBe("0.0908");
  });

  it("falls back to the years that actually paid when one year is missing", () => {
    const result = resolveAutomaticDps([
      { symbol: "600001.SH", perShare: "1", exDividendDate: "2023-06-09", source: "eastmoney" },
      { symbol: "600001.SH", perShare: "2", exDividendDate: "2025-09-04", source: "eastmoney" },
    ], now);

    expect(result?.basis).toBe("available_year_average");
    expect(result?.sustainable.toString()).toBe("1.5");
    expect(result?.years).toEqual([2023, 2025]);
    expect(result?.missingYears).toEqual([2024]);
    expect(result?.note).toContain("不能判断为零分红");
  });

  it("uses trailing twelve months when no complete year has dividends", () => {
    const result = resolveAutomaticDps([
      { symbol: "600002.SH", perShare: "0.5", exDividendDate: "2026-06-10", source: "eastmoney" },
    ], now);

    expect(result?.basis).toBe("trailing_12m");
    expect(result?.sustainable.toString()).toBe("0.5");
  });

  it("rounds automatic DPS to two decimals using half-up", () => {
    const result = resolveAutomaticDps([
      { symbol: "600004.SH", perShare: "0.125", exDividendDate: "2026-06-10", source: "eastmoney" },
    ], now);

    expect(result?.basis).toBe("trailing_12m");
    expect(result?.sustainable.toString()).toBe("0.13");
  });

  it("returns null when no usable dividend exists", () => {
    expect(resolveAutomaticDps([], now)).toBeNull();
  });

  it("blocks both the historical estimate and the available-year fallback on conflicting amounts", () => {
    const first = { symbol: "600001.SH", perShare: "0.10", exDividendDate: "2024-06-09", source: "eastmoney" as const };
    const events = [first, { ...first, perShare: "0.20" }, { ...first, exDividendDate: "2025-06-09" }];

    expect(() => calculateHistoricalAverageDps(events, now)).toThrow(DividendAmountConflictError);
    expect(() => resolveAutomaticDps(events, now)).toThrow("2024-06-09");
  });

  it("blocks a conflicting trailing period even with a complete historical estimate", () => {
    const event = { symbol: "600001.SH", perShare: "0.10", exDividendDate: "2026-05-10", source: "eastmoney" as const };
    const historical = [2023, 2024, 2025].map((year) => ({ ...event, exDividendDate: `${year}-06-09` }));
    const events = [...historical, event, { ...event, perShare: "0.20" }];

    expect(calculateHistoricalAverageDps(events, now)?.value.toString()).toBe("0.1");
    expect(() => calculateTrailingDps(events, now)).toThrow(DividendAmountConflictError);
    expect(() => resolveAutomaticDps(events, now)).toThrow("2026-05-10");
  });

  it("leaves estimates unaffected by same-day conflicts outside their calculation windows", () => {
    const event = { symbol: "600001.SH", perShare: "0.10", exDividendDate: "2026-05-10", source: "eastmoney" as const };
    const unrelated = ["2022-05-10", "2026-11-06"].flatMap((exDividendDate) => ["0.10", "0.20"].map((perShare) => ({ ...event, exDividendDate, perShare })));
    const result = resolveAutomaticDps([event, ...unrelated, { ...event, perShare: "0" }], now);

    expect(result?.basis).toBe("trailing_12m");
    expect(result?.sustainable.toString()).toBe("0.1");
    expect(result?.trailing?.eventCount).toBe(1);
  });

  it("ignores malformed rows instead of throwing", () => {
    const result = resolveAutomaticDps([
      { symbol: "600003.SH", perShare: "0", exDividendDate: "2026-02-30", source: "eastmoney" },
      { symbol: "600003.SH", perShare: "0.8", exDividendDate: "2026-05-10", source: "eastmoney" },
    ], now);

    expect(result?.basis).toBe("trailing_12m");
    expect(result?.sustainable.toString()).toBe("0.8");
  });
});
