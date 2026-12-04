import { describe, expect, it } from "vitest";
import { evaluateQuoteFreshness, isUsableDps, shouldTryAlternateQuote } from "./market-data.ts";

describe("shared market data quality", () => {
  const now = Date.parse("2026-11-11T02:00:00Z");
  it("accepts a current trading-session quote and rejects old/future timestamps", () => {
    expect(evaluateQuoteFreshness("2026-11-11T01:59:00Z", now).usable).toBe(true);
    expect(evaluateQuoteFreshness("2026-11-11T01:40:00Z", now).reason).toBe("stale_quote");
    expect(evaluateQuoteFreshness("2026-11-10T07:00:00Z", now).usable).toBe(false);
    expect(evaluateQuoteFreshness("2026-11-11T03:00:00Z", now).reason).toBe("invalid_quote");
  });
  it("recognizes lunch breaks, weekends and prior-day holiday quotes", () => {
    expect(evaluateQuoteFreshness("2026-11-11T03:30:00Z", Date.parse("2026-11-11T04:00:00Z")).reason).toBe("outside_session");
    expect(evaluateQuoteFreshness("2026-11-13T07:00:00Z", Date.parse("2026-11-14T02:00:00Z")).reason).toBe("outside_session");
    expect(evaluateQuoteFreshness("2026-09-30T07:00:00Z", Date.parse("2026-10-01T02:00:00Z")).reason).toBe("outside_session");
    // A source that stamps a holiday quote as today still cannot generate signals.
    expect(evaluateQuoteFreshness("2026-10-01T02:00:00Z", Date.parse("2026-10-01T02:00:00Z")).usable).toBe(false);
    expect(evaluateQuoteFreshness("2027-01-04T02:00:00Z", Date.parse("2027-01-04T02:00:00Z")).reason).toBe("calendar_unknown");
  });
  it("does not repeatedly switch sources for an appropriate closed-session reference", () => {
    expect(shouldTryAlternateQuote("2026-09-30T07:00:00Z", Date.parse("2026-10-05T02:00:00Z"))).toBe(false);
    expect(shouldTryAlternateQuote("2026-09-29T07:00:00Z", Date.parse("2026-10-05T02:00:00Z"))).toBe(true);
    expect(shouldTryAlternateQuote("2026-11-11T03:30:00Z", Date.parse("2026-11-11T04:00:00Z"))).toBe(false);
    expect(shouldTryAlternateQuote("2026-11-11T01:30:00Z", Date.parse("2026-11-11T04:00:00Z"))).toBe(true);
  });
  it("requires verified recent dividend evidence and no refresh error", () => {
    expect(isUsableDps("2026-11-10T02:00:00Z", null, now)).toBe(true);
    expect(isUsableDps("2026-10-01T02:00:00Z", null, now)).toBe(false);
    expect(isUsableDps("2026-11-10T02:00:00Z", "refresh failed", now)).toBe(false);
    expect(isUsableDps(null, null, now)).toBe(false);
  });
});
