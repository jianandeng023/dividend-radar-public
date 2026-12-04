import { describe, expect, it } from "vitest";
import { describeStockState } from "./states.ts";
import { evaluateOnboarding } from "./onboarding.ts";
import { canResolve, isActionable } from "./resolution.ts";
import { shouldDeliver } from "./reach.ts";

describe("unified state vocabulary", () => {
  it("separates missing DPS, missing level and active monitoring", () => {
    const base = { price: 10, sustainableDps: "1.90", buyLevelCount: 1, enabled: true, status: "waiting" as const };
    expect(describeStockState({ ...base, sustainableDps: null }).state).toBe("data_pending");
    expect(describeStockState({ ...base, buyLevelCount: 0 }).state).toBe("configurable");
    expect(describeStockState(base).state).toBe("monitoring");
    expect(describeStockState({ ...base, price: null, sustainableDps: null }).action).toBe("refresh");
    expect(describeStockState({ ...base, buyLevelCount: 0 }).action).toBe("configure");
  });
});

describe("onboarding progress", () => {
  it("advances only when each step really completes", () => {
    expect(evaluateOnboarding({ stockCount: 0, dpsReadyCount: 0, levelReadyCount: 0 }).current).toBe("add_stock");
    expect(evaluateOnboarding({ stockCount: 1, dpsReadyCount: 0, levelReadyCount: 0 }).current).toBe("await_dps");
    expect(evaluateOnboarding({ stockCount: 1, dpsReadyCount: 1, levelReadyCount: 0 }).current).toBe("set_level");
    expect(evaluateOnboarding({ stockCount: 1, dpsReadyCount: 1, levelReadyCount: 1 }).isComplete).toBe(true);
  });
});

describe("reminder task state machine", () => {
  it("keeps later reminders actionable and allows reopening a processed reminder", () => {
    expect(canResolve("pending", "executed")).toBe(true);
    expect(canResolve("executed", "pending")).toBe(true);
    expect(canResolve("later", "pending")).toBe(true);
    expect(isActionable("later")).toBe(true);
    expect(isActionable("executed")).toBe(false);
  });
});

describe("graded reach", () => {
  it("keeps approaching signals in-app by default", () => {
    expect(shouldDeliver("triggered", { channel: "email", minLevel: "triggered" })).toBe(true);
    expect(shouldDeliver("approaching", { channel: "email", minLevel: "triggered" })).toBe(false);
    expect(shouldDeliver("approaching", { channel: "bark", minLevel: "approaching" })).toBe(true);
    expect(shouldDeliver("system", { channel: "email", minLevel: "approaching" })).toBe(false);
  });
});
