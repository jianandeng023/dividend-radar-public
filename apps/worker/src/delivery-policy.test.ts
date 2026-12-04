import { describe, expect, it } from "vitest";
import { backoffMinutes, deliverySkipReason, resolveDeliveryOutcome } from "./delivery-policy.ts";

describe("delivery retry policy", () => {
  it("cancels disabled channels and expired signals without sending", () => {
    const now = Date.parse("2026-11-11T02:00:00Z");
    expect(deliverySkipReason(false, "2026-11-11T01:00:00Z", now)).toContain("暂停");
    expect(deliverySkipReason(true, "2026-11-09T01:00:00Z", now)).toContain("24小时");
    expect(deliverySkipReason(true, "invalid", now)).toContain("24小时");
    expect(deliverySkipReason(true, "2026-11-11T01:00:00Z", now)).toBeNull();
  });
  it("uses bounded exponential-style backoff", () => {
    expect(backoffMinutes(1)).toBe(1);
    expect(backoffMinutes(2)).toBe(5);
    expect(backoffMinutes(3)).toBe(15);
    expect(backoffMinutes(9)).toBe(60);
  });

  it("marks a successful send and clears the previous error", () => {
    expect(resolveDeliveryOutcome({ attempts: 2, maxAttempts: 5, providerAvailable: true })).toEqual({
      status: "sent",
      lastError: null,
    });
  });

  it("retries transient failures with a delay", () => {
    expect(resolveDeliveryOutcome({ attempts: 1, maxAttempts: 5, providerAvailable: true, error: "timeout" })).toEqual({
      status: "failed",
      lastError: "timeout",
      delayMinutes: 1,
    });
  });

  it("moves a repeatedly failing delivery to the dead-letter state", () => {
    expect(resolveDeliveryOutcome({ attempts: 5, maxAttempts: 5, providerAvailable: true, error: "smtp down" })).toEqual({
      status: "dead",
      lastError: "smtp down",
    });
  });

  it("skips channels without an implemented provider instead of retrying forever", () => {
    expect(resolveDeliveryOutcome({ attempts: 1, maxAttempts: 5, providerAvailable: false })).toEqual({
      status: "skipped",
      lastError: "渠道未配置或尚未实现",
    });
  });
});
