import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { monitorDividendYield, type MonitorRepository, type MonitoredStock } from "./monitor.ts";
import type { NotificationPayload, NotificationProvider } from "./notifications.ts";
import type { Quote, QuoteProvider } from "./providers/quote.ts";

const stock: MonitoredStock = {
  userId: "user-1",
  stockId: "stock-1",
  symbol: "600519.SH",
  name: "贵州茅台",
  sustainableDps: "0.272",
  dpsUpdatedAt: "2026-08-07T06:00:00.000Z",
  buyLevels: [
    {
      id: "level-1",
      name: "一级",
      targetYield: "0.050",
      targetAmount: "10000",
      sortOrder: 1,
      enabled: true,
    },
  ],
  alertStates: [],
};

const quote: Quote = {
  symbol: "600519.SH",
  name: "贵州茅台",
  price: 5.42,
  previousClose: 5.5,
  timestamp: "2026-08-07T15:00:00+08:00",
  source: "tencent",
};

function createRepository(monitoredStocks: MonitoredStock[] = [stock]): MonitorRepository & {
  savedStates: unknown[];
  savedHistory: unknown[];
  savedQuotes: unknown[];
} {
  const savedStates: unknown[] = [];
  const savedHistory: unknown[] = [];
  const savedQuotes: unknown[] = [];

  return {
    savedStates,
    savedHistory,
    savedQuotes,
    listEnabledStocks: vi.fn(async () => monitoredStocks),
    saveQuoteSnapshot: vi.fn(async (...args: unknown[]) => {
      savedQuotes.push(args);
    }),
    saveAlertTransition: vi.fn(async (state, history) => {
      if (history) savedHistory.push(history);
      savedStates.push(state);
      return true;
    }),
  };
}

function createQuoteProvider(result: Quote[] = [quote]): QuoteProvider {
  return {
    getQuote: vi.fn(),
    getQuotes: vi.fn(async () => result),
  };
}

function createNotificationProvider(): NotificationProvider & { sent: NotificationPayload[] } {
  const sent: NotificationPayload[] = [];

  return {
    sent,
    send: vi.fn(async (notification) => {
      sent.push(notification);
    }),
  };
}

describe("monitorDividendYield", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-08-07T07:00:00.000Z")); });
  afterEach(() => vi.useRealTimers());

  it("blocks stale quotes and unavailable DPS without changing the alert state", async () => {
    const repository = createRepository();
    const stale = await monitorDividendYield(repository, createQuoteProvider([{ ...quote, timestamp: "2026-08-06T07:00:00Z" }]));
    expect(stale).toMatchObject({ skipped: 1, alertsRecorded: 0, errors: [{ code: "stale_quote" }] });
    const badDps = createRepository([{ ...stock, dpsRefreshError: "source down" }]);
    expect(await monitorDividendYield(badDps, createQuoteProvider())).toMatchObject({ skipped: 1, errors: [{ code: "stale_dividend" }] });
    expect(repository.savedStates).toHaveLength(0);
    expect(badDps.savedStates).toHaveLength(0);
  });

  it("keeps weekend quotes as references and does not generate new signals", async () => {
    const repository = createRepository();
    const result = await monitorDividendYield(repository, createQuoteProvider(), undefined, { now: () => new Date("2026-08-08T02:00:00Z") });
    expect(result).toMatchObject({ alertsRecorded: 0, errors: [{ code: "outside_session" }] });
  });

  it("blocks same-day holiday quotes and an unsupported calendar year without changing alert states", async () => {
    for (const [timestamp, code] of [["2026-10-01T02:00:00Z", "outside_session"], ["2027-01-04T02:00:00Z", "calendar_unknown"]]) {
      const repository = createRepository([{...stock,dpsUpdatedAt:timestamp}]);
      const result=await monitorDividendYield(repository,createQuoteProvider([{...quote,timestamp}]),undefined,{now:()=>new Date(timestamp)});
      expect(result).toMatchObject({alertsRecorded:0,errors:[{code}]});
      expect(repository.savedStates).toHaveLength(0);
      expect(repository.savedHistory).toHaveLength(0);
    }
  });

  it("records an approaching signal when the production option is enabled", async () => {
    const repository = createRepository();
    const result = await monitorDividendYield(repository, createQuoteProvider([{ ...quote, price: 5.5 }]), undefined, { approachEnabled: true });
    expect(result.alertsRecorded).toBe(1);
    expect(repository.savedStates[0]).toMatchObject({ state: "approaching" });
    expect(repository.savedHistory[0]).toMatchObject({ kind: "approaching" });
  });

  it("monitors a 0.10% target and other accounts when one symbol is missing from the batch", async () => {
    const lowTarget = { ...stock.buyLevels[0], id: "low-target", targetYield: "0.001" };
    const missing = { ...stock, stockId: "stock-2", symbol: "000001.SZ" };
    const other = { ...stock, userId: "user-2", stockId: "stock-3", symbol: "601398.SH" };
    const repository = createRepository([{ ...stock, buyLevels: [lowTarget] }, missing, other]);
    const provider = createQuoteProvider([quote, { ...quote, symbol: other.symbol }]);

    const result = await monitorDividendYield(repository, provider, undefined, { approachEnabled: true });

    expect(result).toMatchObject({ processed: 2, skipped: 1, alertsRecorded: 2 });
    expect(result.errors).toEqual([expect.objectContaining({ code: "quote_unavailable", symbol: missing.symbol })]);
    expect(repository.savedHistory).toEqual([
      expect.objectContaining({ kind: "triggered", buyLevelId: lowTarget.id }),
      expect.objectContaining({ kind: "triggered", userId: other.userId }),
    ]);
  });

  it("keeps a valid level when another level's transition configuration is invalid", async () => {
    const levels = [{ ...stock.buyLevels[0], id: "invalid-config", targetYield: "0.01" }, stock.buyLevels[0]];
    const repository = createRepository([{ ...stock, buyLevels: levels }]);

    const result = await monitorDividendYield(repository, createQuoteProvider(), undefined, { rearmGap: "0.02" });

    expect(result).toMatchObject({ alertsRecorded: 1, errors: [{ code: "invalid_monitor_data", symbol: stock.symbol }] });
    expect(repository.savedHistory).toEqual([expect.objectContaining({ buyLevelId: stock.buyLevels[0].id })]);
  });

  it("updates state but does not count or directly send a suppressed approach", async () => {
    const repository = createRepository();
    const provider = createNotificationProvider();
    repository.saveAlertTransition = vi.fn(async (state, history) => {
      expect(state.state).toBe("approaching");
      expect(history?.kind).toBe("approaching");
      return { saved: true, historyRecorded: false };
    });
    const result = await monitorDividendYield(repository, createQuoteProvider([{ ...quote, price: 5.5 }]), provider, { approachEnabled: true });
    expect(result).toMatchObject({ processed: 1, alertsRecorded: 0, notificationsSent: 0 });
    expect(provider.sent).toHaveLength(0);
  });
  it("gets quotes, sends a first trigger, and persists state plus history", async () => {
    const repository = createRepository();
    const quoteProvider = createQuoteProvider();
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, quoteProvider, notificationProvider, {
      now: () => new Date("2026-08-07T07:00:00.000Z"),
    });

    expect(result).toMatchObject({ processed: 1, skipped: 0, alertsRecorded: 1, notificationsSent: 1, errors: [] });
    expect(quoteProvider.getQuotes).toHaveBeenCalledWith(["600519.SH"]);
    expect(notificationProvider.sent[0].title).toBe("贵州茅台进入一级买入区");
    expect(notificationProvider.sent[0].body).toContain("当前股息率：5.02%");
    expect(notificationProvider.sent[0].body).toContain("计划买入：¥10000.00");
    expect(repository.savedStates[0]).toMatchObject({ state: "triggered", lastYield: expect.any(Number) });
    expect(repository.savedHistory[0]).toMatchObject({
      kind: "triggered",
      buyLevelId: "level-1",
      quoteSource: "tencent",
      triggeredAt: "2026-08-07T07:00:00.000Z",
    });
  });

  it("records a first trigger without an external notification provider", async () => {
    const repository = createRepository();

    const result = await monitorDividendYield(repository, createQuoteProvider(), undefined, {
      now: () => new Date("2026-08-07T07:00:00.000Z"),
    });

    expect(result).toMatchObject({ alertsRecorded: 1, notificationsSent: 0, errors: [] });
    expect(repository.savedHistory).toHaveLength(1);
    expect(repository.savedStates[0]).toMatchObject({ state: "triggered" });
  });

  it("persists the alert history and state before sending an optional notification", async () => {
    const repository = createRepository();
    const events: string[] = [];
    repository.saveAlertTransition = vi.fn(async () => { events.push("persist"); return true; });
    const notificationProvider: NotificationProvider = {
      send: vi.fn(async () => { events.push("notification"); }),
    };

    await monitorDividendYield(repository, createQuoteProvider(), notificationProvider);

    expect(events).toEqual(["persist", "notification"]);
  });

  it("keeps the web alert when an optional notification provider fails", async () => {
    const repository = createRepository();
    const notificationProvider: NotificationProvider = {
      send: vi.fn().mockRejectedValue(new Error("provider unavailable")),
    };

    const result = await monitorDividendYield(repository, createQuoteProvider(), notificationProvider);

    expect(result).toMatchObject({ alertsRecorded: 1, notificationsSent: 0 });
    expect(result.errors).toEqual([{ code: "notification_failed", symbol: "600519.SH", message: "provider unavailable" }]);
    expect(repository.savedHistory).toHaveLength(1);
    expect(repository.savedStates[0]).toMatchObject({ state: "triggered" });
  });

  it("does not send again while the persisted level remains triggered", async () => {
    const repository = createRepository([
      {
        ...stock,
        alertStates: [
          {
            userId: "user-1",
            stockId: "stock-1",
            buyLevelId: "level-1",
            state: "triggered",
            lastYield: 0.0501,
            lastTriggeredAt: "2026-08-07T06:00:00.000Z",
            rearmedAt: null,
          },
        ],
      },
    ]);
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, createQuoteProvider(), notificationProvider);

    expect(result.notificationsSent).toBe(0);
    expect(notificationProvider.sent).toHaveLength(0);
    expect(repository.savedHistory).toHaveLength(0);
    expect(repository.savedStates[0]).toMatchObject({ state: "triggered", lastYield: expect.any(Number) });
  });

  it("ignores disabled buy levels", async () => {
    const repository = createRepository([{
      ...stock,
      buyLevels: [{ ...stock.buyLevels[0], enabled: false }],
    }]);

    const result = await monitorDividendYield(repository, createQuoteProvider());

    expect(result).toMatchObject({ processed: 1, skipped: 0, alertsRecorded: 0, notificationsSent: 0, errors: [] });
    expect(repository.savedHistory).toHaveLength(0);
    expect(repository.savedStates).toHaveLength(0);
  });

  it("skips stocks without confirmed sustainable DPS", async () => {
    const repository = createRepository([{ ...stock, sustainableDps: null }]);
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, createQuoteProvider(), notificationProvider);

    expect(result).toMatchObject({ processed: 0, skipped: 1, notificationsSent: 0 });
    expect(result.errors[0]).toMatchObject({ code: "missing_sustainable_dps", symbol: "600519.SH" });
    expect(notificationProvider.sent).toHaveLength(0);
    expect(repository.savedQuotes).toHaveLength(1);
  });

  it("does not notify any stock when the batch quote request fails", async () => {
    const repository = createRepository([stock, { ...stock, stockId: "stock-2", symbol: "000001.SZ" }]);
    const quoteProvider: QuoteProvider = {
      getQuote: vi.fn(),
      getQuotes: vi.fn().mockRejectedValue(new Error("provider unavailable")),
    };
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, quoteProvider, notificationProvider);

    expect(result).toMatchObject({ processed: 0, skipped: 2, notificationsSent: 0 });
    expect(result.errors).toHaveLength(2);
    expect(notificationProvider.sent).toHaveLength(0);
    expect(repository.savedStates).toHaveLength(0);
  });

  it("skips a stock missing from the quote response", async () => {
    const repository = createRepository();
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, createQuoteProvider([]), notificationProvider);

    expect(result).toMatchObject({ processed: 0, skipped: 1, alertsRecorded: 0, notificationsSent: 0 });
    expect(result.errors[0]).toMatchObject({ code: "quote_unavailable", symbol: "600519.SH" });
    expect(notificationProvider.sent).toHaveLength(0);
    expect(repository.savedHistory).toHaveLength(0);
    expect(repository.savedStates).toHaveLength(0);
  });

  it("rearms a level without sending a notification", async () => {
    const repository = createRepository([
      {
        ...stock,
        alertStates: [
          {
            userId: "user-1",
            stockId: "stock-1",
            buyLevelId: "level-1",
            state: "triggered",
            lastYield: 0.0501,
            lastTriggeredAt: "2026-08-07T06:00:00.000Z",
            rearmedAt: null,
          },
        ],
      },
    ]);
    const lowQuote = { ...quote, price: 5.65 };
    const notificationProvider = createNotificationProvider();

    const result = await monitorDividendYield(repository, notificationProviderToProvider(lowQuote), notificationProvider);

    expect(result.notificationsSent).toBe(0);
    expect(repository.savedStates[0]).toMatchObject({ state: "rearmed", rearmedAt: expect.any(String) });
  });
});

function notificationProviderToProvider(value: Quote): QuoteProvider {
  return createQuoteProvider([value]);
}
