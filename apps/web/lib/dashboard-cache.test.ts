import { describe, expect, it } from "vitest";
import type { DashboardData } from "./dashboard-data";
import { optimisticMarkRead, optimisticResolveAlert, optimisticToggleAlert } from "./dashboard-cache";

const base = {
  stocks: [
    { id: "stock-1", buyLevels: [{ id: "level-1", enabled: false }] },
    { id: "stock-2", buyLevels: [] },
  ],
  notifications: [],
  alerts: [
    { id: "level-1", stockId: "stock-1", enabled: false },
    { id: "level-2", stockId: "stock-2", enabled: true },
  ],
  history: [
    { id: "alert-1", readAt: null },
    { id: "alert-2", readAt: "2026-01-01T00:00:00.000Z" },
  ],
  unreadCount: 1,
  pendingCount: 2,
} as unknown as DashboardData;

describe("optimistic dashboard cache", () => {
  it("marks an unread alert as read exactly once and decrements the counter", () => {
    const next = optimisticMarkRead(base, "alert-1")!;
    expect(next.history[0].readAt).toBe("optimistic");
    expect(next.unreadCount).toBe(0);
    expect(optimisticMarkRead(next, "alert-1")).toBe(next);
    expect(optimisticMarkRead(base, "alert-2")).toBe(base);
    expect(optimisticMarkRead(undefined, "alert-1")).toBeUndefined();
  });

  it("does not decrement another reminder's unread count when marking a dismissed reminder read", () => {
    const data = { ...base, history: [
      { id: "ignored", resolution: "dismissed", readAt: null },
      { id: "unread", resolution: "pending", readAt: null },
    ], unreadCount: 1 } as unknown as DashboardData;
    const read = optimisticMarkRead(data, "ignored")!;
    expect(read.history[0].readAt).toBe("optimistic");
    expect(read.unreadCount).toBe(1);
    expect(optimisticResolveAlert(read, "ignored", "pending")!.unreadCount).toBe(1);
  });

  it("flips one level without touching other stocks or levels", () => {
    const next = optimisticToggleAlert(base, "stock-1", "level-1", true)!;
    expect(next.alerts[0].enabled).toBe(true);
    expect(next.alerts[1]).toBe(base.alerts[1]);
    expect(next.stocks[0].buyLevels[0].enabled).toBe(true);
    expect(next.stocks[1]).toBe(base.stocks[1]);
    expect(optimisticToggleAlert(next, "stock-1", "level-1", true)).toBe(next);
    expect(optimisticToggleAlert(undefined, "stock-1", "level-1", true)).toBeUndefined();
  });

  it("moves one reminder to its new resolution without touching the others", () => {
    const data = {
      ...base,
      history: [
        { id: "alert-1", resolution: "pending", resolvedAt: null },
        { id: "alert-2", resolution: "pending", resolvedAt: null },
      ],
    } as unknown as DashboardData;

    const next = optimisticResolveAlert(data, "alert-1", "executed")!;
    expect(next.history[0].resolution).toBe("executed");
    expect(next.history[0].resolvedAt).toBe("optimistic");
    expect(next.pendingCount).toBe(1);
    expect(optimisticResolveAlert(next, "alert-1", "pending")!.pendingCount).toBe(2);
    expect(optimisticResolveAlert(data, "alert-1", "later")!.pendingCount).toBe(2);
    expect(next.history[1]).toBe(data.history[1]);
    expect(optimisticResolveAlert(next, "alert-1", "executed")).toBe(next);
    expect(optimisticResolveAlert(data, "alert-1", "pending")).toBe(data);
    expect(optimisticResolveAlert(undefined, "alert-1", "executed")).toBeUndefined();
  });

  it("updates unread and pending counters when ignoring or restoring an unread reminder", () => {
    const data = { ...base, history: [
      { id: "alert-1", resolution: "pending", readAt: null, resolvedAt: null },
      { id: "alert-2", resolution: "pending", readAt: "2026-01-01T00:00:00.000Z", resolvedAt: null },
    ] } as unknown as DashboardData;
    const dismissed = optimisticResolveAlert(data, "alert-1", "dismissed")!;
    expect(dismissed).toMatchObject({ unreadCount: 0, pendingCount: 1 });
    const restored = optimisticResolveAlert(dismissed, "alert-1", "pending")!;
    expect(restored).toMatchObject({ unreadCount: 1, pendingCount: 2 });
    const dismissedRead = optimisticResolveAlert(data, "alert-2", "dismissed")!;
    expect(dismissedRead).toMatchObject({ unreadCount: 1, pendingCount: 1 });
  });
});
