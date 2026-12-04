import { describe, expect, it } from "vitest";
import { expectedQuoteTime, getMarketSession, isTradingDate, TRADING_CALENDAR_COVERAGE } from "./trading-calendar.ts";

const at = (date: string, time = "10:00") => Date.parse(`${date}T${time}:00+08:00`);
describe("verified SH/SZ exchange calendar", () => {
  it("covers all annual holiday ranges in 2025 and 2026 using official exchange provenance", () => {
    for (const date of ["2025-01-01", "2025-01-28", "2025-02-04", "2025-04-04", "2025-05-05", "2025-06-02", "2025-10-08",
      "2026-01-01", "2026-02-16", "2026-02-23", "2026-04-06", "2026-05-05", "2026-06-19", "2026-09-25", "2026-10-07"]) {
      expect(getMarketSession(at(date)).state, date).toBe("holiday");
      expect(isTradingDate(date)).toBe(false);
    }
    for (const date of ["2025-02-05", "2025-06-03", "2025-10-09", "2026-02-24", "2026-05-06", "2026-10-08"]) {
      expect(getMarketSession(at(date)).state, date).toBe("trading");
    }
    expect(TRADING_CALENDAR_COVERAGE.sources).toHaveLength(4);
    expect(TRADING_CALENDAR_COVERAGE.sources.every(source => /^https:\/\/www\.(sse\.com\.cn|szse\.cn)\//.test(source.url))).toBe(true);
  });
  it("keeps government make-up work weekends closed", () => {
    for (const date of ["2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11",
      "2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"]) {
      expect(getMarketSession(at(date)).state, date).toBe("weekend");
    }
  });
  it("uses Beijing time and distinguishes normal session boundaries", () => {
    for (const [time, state] of [["09:29", "pre_open"], ["09:30", "trading"], ["11:30", "trading"],
      ["11:31", "lunch_break"], ["12:59", "lunch_break"], ["13:00", "trading"], ["15:00", "trading"], ["15:01", "closed"]]) {
      expect(getMarketSession(at("2026-11-16", time)).state, time).toBe(state);
    }
    expect(getMarketSession(Date.parse("2026-11-15T16:00:00Z"))).toMatchObject({ date: "2026-11-16", state: "pre_open" });
  });
  it("does not infer opening days outside verified coverage or for invalid time", () => {
    expect(getMarketSession(at("2027-01-04"))).toMatchObject({ state: "calendar_unknown", isTradingDay: null });
    expect(getMarketSession(NaN).state).toBe("calendar_unknown");
    expect(isTradingDate("2026-02-30")).toBeNull();
  });
  it("expects the last completed session during lunch, holidays and weekends", () => {
    expect(expectedQuoteTime(at("2026-11-16", "12:00"))).toBe(at("2026-11-16", "11:30"));
    expect(expectedQuoteTime(at("2026-11-16", "19:00"))).toBe(at("2026-11-16", "15:00"));
    expect(expectedQuoteTime(at("2026-10-05"))).toBe(at("2026-09-30", "15:00"));
    expect(expectedQuoteTime(at("2026-11-15"))).toBe(at("2026-11-13", "15:00"));
    expect(expectedQuoteTime(at("2027-01-04"))).toBeNull();
  });
});
