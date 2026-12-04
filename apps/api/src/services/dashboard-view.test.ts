import { describe, expect, it } from "vitest";
import { calculateDividendRadar } from "@dividend-radar/core/dividend";
import { dashboardRowsSchema, dashboardViewSchema } from "@dividend-radar/contracts";
import { buildDashboardView } from "./dashboard-view.ts";

const STOCK = "11111111-1111-4111-8111-111111111111";
const WATCHLIST = "22222222-2222-4222-8222-222222222222";
const LEVEL = "33333333-3333-4333-8333-333333333333";

function rows() {
  return dashboardRowsSchema.parse({
    memberships: [{ stock_id: STOCK, watchlist_id: WATCHLIST }],
    stocks: [{ id: STOCK, symbol: "601728", exchange: "SH", name: "中国电信" }],
    watchlists: [{ id: WATCHLIST, name: "核心收息" }],
    profiles: [{ stock_id: STOCK, auto_dps: "0.272", sustainable_dps: "0.272", dps_updated_at: "2026-11-06T01:00:00.000Z" }],
    positions: [{ stock_id: STOCK, shares: "1000", average_cost: "5.10", target_amount: "10000" }],
    levels: [{ id: LEVEL, stock_id: STOCK, name: "一级", target_yield: "0.05", target_amount: "10000", sort_order: 1, enabled: true }],
    snapshots: [{ stock_id: STOCK, price: "5.50", quote_source: "tencent", quoted_at: "2026-11-06T01:00:00.000Z" }],
    alertStates: [],
    history: [],
    unreadCount: 0,
  });
}

describe("buildDashboardView", () => {
  it("preserves explicit approach and trigger kinds and leaves legacy history unknown", () => {
    const base = rows();
    const history = ["approaching", "triggered", null].map((kind, index) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
      stock_id: STOCK, buy_level_id: LEVEL, notification_kind: kind,
      price: "5.5", dividend_yield: "0.049", sustainable_dps: "0.272",
      message: "股票：中国电信", quote_source: "tencent", triggered_at: "2026-11-06T01:00:00Z",
      read_at: null, resolution: "pending", resolution_note: null, resolved_at: null,
    }));
    const input = dashboardRowsSchema.parse({ ...base, history });
    const view = dashboardViewSchema.parse(buildDashboardView(input));
    expect(view.notifications.map((item) => item.type)).toEqual(["approaching", "triggered", "unknown"]);
    expect(view.history.map((item) => item.notificationKind)).toEqual(["approaching", "triggered", null]);
  });

  it("keeps ungrouped follows in the full watchlist without inventing a group", () => {
    const input = rows();
    input.memberships = [{stock_id:STOCK,watchlist_id:null}];
    input.watchlists = [];
    const view = dashboardViewSchema.parse(buildDashboardView(input));
    expect(view.stocks).toHaveLength(1);
    expect(view.stocks[0].group).toBe("未分组");
    expect(view.stocks[0].groupIds).toEqual([]);
    expect(view.alerts).toHaveLength(1);
  });
  it("computes the snapshot on the server and emits a valid view model", () => {
    const view = buildDashboardView(rows(), Date.parse("2026-11-06T02:00:00Z"));
    expect(() => dashboardViewSchema.parse(view)).not.toThrow();
    expect(view.stocks).toHaveLength(1);

    const stock = view.stocks[0];
    expect(stock.name).toBe("中国电信");
    expect(stock.group).toBe("核心收息");
    expect(stock.position?.shares).toBe(1000);
    expect(stock.snapshot?.currentYield)
      .toBe(calculateDividendRadar("0.272", "5.50", []).currentYield.toString());
    expect(stock.snapshot?.levels[0].reached).toBe(false);
    expect(stock.status).toBe("approaching");
    expect(view.alerts).toHaveLength(1);
  });

  it("keeps the estimate for reference but marks failed or expired DPS as needing verification", () => {
    const input = rows();
    input.profiles[0].dps_refresh_error = "分红来源暂不可用";
    const failed = buildDashboardView(input, Date.parse("2026-11-06T02:00:00Z"));
    expect(failed.stocks[0].status).toBe("error");
    expect(failed.stocks[0].snapshot).not.toBeNull();
    const expired = buildDashboardView(rows(), Date.parse("2026-11-20T02:00:00Z"));
    expect(expired.stocks[0].statusLabel).toBe("分红数据待核验");
  });

  it("serializes cumulative costs independently and preserves unknown, zero and negative values", () => {
    const input = rows();
    for (const value of [null, 0, -9.5, 9.375]) {
      input.positions[0].diluted_cost = value;
      input.positions[0].sell_adjusted_cost = value;
      input.positions[0].net_investment = value === null ? null : value * 1000;
      const position = dashboardViewSchema.parse(buildDashboardView(input)).stocks[0].position;
      expect(position?.averageCost).toBe(5.1);
      expect(position?.dilutedCost).toBe(value);
      expect(position?.sellAdjustedCost).toBe(value);
      expect(position?.netInvestment).toBe(input.positions[0].net_investment);
    }
  });

  it("marks a stock without DPS or quote as pending without exposing raw rows", () => {
    const input = rows();
    input.profiles = [];
    input.snapshots = [];
    const view = buildDashboardView(input);
    expect(view.stocks[0].snapshot).toBeNull();
    expect(view.stocks[0].status).toBe("pending");
    expect(Object.keys(view).sort()).toEqual(["alerts", "history", "notifications", "pendingCount", "stocks", "unreadCount"]);
  });

  it("keeps each group membership while emitting a single stock and plan", () => {
    const input = rows();
    const secondGroup = "44444444-4444-4444-8444-444444444444";
    input.watchlists.push({ id: secondGroup, name: "观察" });
    input.memberships.push({ stock_id: STOCK, watchlist_id: secondGroup });

    const view = dashboardViewSchema.parse(buildDashboardView(input));
    expect(view.stocks).toHaveLength(1);
    expect(view.stocks[0].groupIds).toEqual([WATCHLIST, secondGroup]);
    expect(view.stocks[0].group).toBe("核心收息、观察");
    expect(view.alerts).toHaveLength(1);
  });

  it("accepts pg-shaped rows with Date timestamps and numeric strings", () => {
    const raw = {
      ...rows(),
      snapshots: [{
        stock_id: STOCK, price: "5.50", quote_source: "tencent",
        quoted_at: new Date("2026-11-06T01:00:00.000Z"),
      }],
      history: [],
    };
    const parsed = dashboardRowsSchema.parse(JSON.parse(JSON.stringify(raw)));
    const view = dashboardViewSchema.parse(buildDashboardView(parsed));
    expect(view.stocks[0].quotedAt).toBe("2026-11-06T01:00:00.000Z");
    expect(view.stocks[0].price).toBe(5.5);
  });

  it("returns an empty view for an empty watchlist", () => {
    const input = rows();
    input.memberships = [];
    const view = buildDashboardView(input);
    expect(view.stocks).toEqual([]);
    expect(view.unreadCount).toBe(0);
  });
});
