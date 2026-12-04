import { describe, expect, it } from "vitest";
import { alertPlanInput, alertPlanUpdate } from "./alert-plan-time";

describe("alert plan edits", () => {
  const original = "2026-11-17T03:00:12.345Z";
  it("prefills local time and preserves the original timestamp on note-only edits", () => {
    const local = alertPlanInput(original);
    const date = new Date(original);
    expect(local).toContain(`T${String(date.getHours()).padStart(2, "0")}:00`);
    expect(alertPlanUpdate("later", local, original)).toBeUndefined();
  });
  it("distinguishes explicit clearing from an unchanged empty time", () => {
    expect(alertPlanUpdate("later", "", original)).toBeNull();
    expect(alertPlanUpdate("later", "", null)).toBeUndefined();
  });
  it("saves a changed local date as an instant and clears dates for resolved reminders", () => {
    const local = "2026-11-18T12:30";
    expect(alertPlanUpdate("later", local, original)).toBe(new Date(local).toISOString());
    expect(alertPlanUpdate("dismissed", local, original)).toBeNull();
    expect(alertPlanUpdate("executed", local, original)).toBeNull();
  });
  it("rejects invalid dates without sending a destructive null", () => {
    expect(() => alertPlanUpdate("later", "not-a-date", original)).toThrow("计划处理时间无效");
    expect(() => alertPlanUpdate("later", "2026-02-30T12:30", original)).toThrow("计划处理时间无效");
  });
});
