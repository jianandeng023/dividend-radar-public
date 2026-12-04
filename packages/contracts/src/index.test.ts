import { describe, expect, it } from "vitest";
import {
  createNotificationChannelSchema,
  createWatchlistGroupSchema,
  dashboardRowsSchema,
  loginSchema,
  renameWatchlistGroupSchema,
  registrationSchema,
  saveBuyLevelSchema,
} from "./index.ts";

describe("shared HTTP contracts", () => {
  it("normalizes credentials and rejects short registration passwords", () => {
    expect(registrationSchema.safeParse({ email: " A@EXAMPLE.TEST ", password: "1234567890" })).toMatchObject({
      success: true,
      data: { email: "a@example.test" },
    });
    expect(registrationSchema.safeParse({ email: "a@example.test", password: "short" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@example.test", password: "x" }).success).toBe(true);
  });

  it("rejects malformed write payloads", () => {
    expect(createWatchlistGroupSchema.safeParse({ name: " ", sortOrder: 0 }).success).toBe(false);
    expect(createWatchlistGroupSchema.safeParse({ name: "核心收息", sortOrder: -1 }).success).toBe(false);
    expect(saveBuyLevelSchema.safeParse({ name: "一级", targetYield: "0.05", targetAmount: "10000", sortOrder: -1 }).success).toBe(false);
    expect(createNotificationChannelSchema.safeParse({ channel: "unknown", target: "x" }).success).toBe(false);
  });

  it("validates optional group colors without breaking name-only edits", () => {
    expect(createWatchlistGroupSchema.parse({ name: "核心收息", sortOrder: 0, color: "#ABCDEF" }).color).toBe("#abcdef");
    expect(createWatchlistGroupSchema.safeParse({ name: "核心收息", sortOrder: 0, color: "red" }).success).toBe(false);
    expect(renameWatchlistGroupSchema.safeParse({ name: "新名称" }).success).toBe(true);
    expect(renameWatchlistGroupSchema.safeParse({ color: "#123abc" }).success).toBe(true);
    expect(renameWatchlistGroupSchema.safeParse({}).success).toBe(false);
    expect(renameWatchlistGroupSchema.safeParse({ color: "#fff" }).success).toBe(false);
  });

  it("coerces pg numeric strings in dashboard rows", () => {
    const rows = dashboardRowsSchema.parse({
      memberships: [], stocks: [], watchlists: [], profiles: [], positions: [], levels: [], alertStates: [], history: [],
      snapshots: [{
        stock_id: "00000000-0000-4000-8000-000000000001",
        price: "1.90000000",
        quote_source: "tencent",
        quoted_at: "2026-01-01T00:00:00.000Z",
      }],
      unreadCount: 0,
    });
    expect(rows.snapshots[0].price).toBe(1.9);
  });
});
