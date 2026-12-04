import { Decimal } from "decimal.js";
import {
  calculateDividendRadar,
  calculateSuggestedShares,
  type BuyLevel,
  type DecimalInput,
} from "./dividend.ts";
import {
  transitionAlertState,
  type AlertLevelConfig,
  type AlertNotification,
} from "./alerts.ts";
import type { AlertQuoteSource, AlertState } from "./database.ts";
import type { NotificationPayload, NotificationProvider } from "./notifications.ts";
import type { Quote, QuoteProvider } from "./providers/quote.ts";
import { evaluateQuoteFreshness, isUsableDps } from "./market-data.ts";

export interface MonitoredBuyLevel extends BuyLevel {}

export interface MonitoredStock {
  userId: string;
  stockId: string;
  symbol: string;
  name: string | null;
  sustainableDps: DecimalInput | null;
  dpsUpdatedAt?: string | null;
  dpsRefreshError?: string | null;
  buyLevels: readonly MonitoredBuyLevel[];
  alertStates: readonly AlertStateRecord[];
}

export interface AlertStateRecord {
  id?: string;
  userId: string;
  stockId: string;
  buyLevelId: string;
  state: AlertState;
  lastYield: number | null;
  lastTriggeredAt: string | null;
  rearmedAt: string | null;
}

export interface PersistedAlertState {
  id?: string;
  userId: string;
  stockId: string;
  buyLevelId: string;
  state: AlertState;
  lastYield: number;
  lastTriggeredAt: string | null;
  rearmedAt: string | null;
}

export interface AlertHistoryEntry {
  userId: string;
  stockId: string;
  buyLevelId: string;
  price: number;
  dividendYield: number;
  sustainableDps: number;
  notificationTitle?: string;
  /** Explicit event type; historical message bodies do not identify it. */
  kind?: AlertNotification;
  message: string;
  quoteSource: AlertQuoteSource;
  triggeredAt: string;
}

export interface MonitorRepository {
  listEnabledStocks(): Promise<MonitoredStock[]>;
  saveQuoteSnapshot(stockId: string, quote: Quote): Promise<void>;
  saveAlertTransition(
    state: PersistedAlertState,
    history: AlertHistoryEntry | null,
    expected: { targetYield: DecimalInput; targetAmount: DecimalInput; sustainableDps: DecimalInput },
  ): Promise<boolean | { saved: boolean; historyRecorded: boolean }>;
}

export interface MonitorConfig {
  approachEnabled?: boolean;
  approachWindow?: DecimalInput;
  rearmGap?: DecimalInput;
  now?: () => Date;
  /** Only injectable tests/offline replays may explicitly bypass quality gates. */
  enforceDataQuality?: boolean;
}

export type MonitorErrorCode =
  | "quote_unavailable"
  | "missing_sustainable_dps"
  | "invalid_monitor_data"
  | "persistence_failed"
  | "notification_failed"
  | "outside_session"
  | "calendar_unknown"
  | "stale_quote"
  | "invalid_quote"
  | "stale_dividend";

export interface MonitorError {
  code: MonitorErrorCode;
  symbol: string;
  message: string;
}

export interface MonitorRunResult {
  processed: number;
  skipped: number;
  alertsRecorded: number;
  notificationsSent: number;
  errors: MonitorError[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function findAlertState(stock: MonitoredStock, buyLevelId: string): AlertStateRecord {
  return stock.alertStates.find((state) => state.buyLevelId === buyLevelId) ?? {
    userId: stock.userId,
    stockId: stock.stockId,
    buyLevelId,
    state: "waiting",
    lastYield: null,
    lastTriggeredAt: null,
    rearmedAt: null,
  };
}

function toAlertLevelConfig(level: MonitoredBuyLevel, config: MonitorConfig): AlertLevelConfig {
  return {
    targetYield: level.targetYield,
    approachEnabled: config.approachEnabled,
    approachWindow: config.approachWindow,
    rearmGap: config.rearmGap,
  };
}

function sourceLabel(source: Quote["source"]): string {
  return source === "tencent" ? "Tencent" : "Sina";
}

function formatNotification(
  stock: MonitoredStock,
  level: MonitoredBuyLevel,
  quote: Quote,
  currentYield: Decimal,
  kind: AlertNotification,
): NotificationPayload {
  const displayName = stock.name?.trim() || stock.symbol;
  const dps = new Decimal(stock.sustainableDps as DecimalInput);
  const targetYield = new Decimal(level.targetYield);
  const suggestedShares = calculateSuggestedShares(level.targetAmount, String(quote.price));

  return {
    title: `${displayName}${kind === "approaching" ? "接近" : "进入"}${level.name}买入区`,
    body: [
      `股票：${stock.symbol} ${displayName}`,
      `当前价格：¥${quote.price.toFixed(2)}`,
      `历史分红估算（税前）：¥${dps.toFixed(2)}`,
      `当前股息率：${currentYield.mul(100).toFixed(2)}%`,
      `目标股息率：${targetYield.mul(100).toFixed(2)}%`,
      `计划买入：¥${new Decimal(level.targetAmount).toFixed(2)}`,
      `建议股数：约 ${suggestedShares} 股 / ${suggestedShares / 100} 手`,
      `行情源：${sourceLabel(quote.source)}`,
    ].join("\n"),
    group: "Dividend Radar",
  };
}

function toPersistedState(
  previous: AlertStateRecord,
  state: AlertState,
  currentYield: Decimal,
  notification: AlertNotification | null,
  timestamp: string,
): PersistedAlertState {
  return {
    id: previous.id,
    userId: previous.userId,
    stockId: previous.stockId,
    buyLevelId: previous.buyLevelId,
    state,
    lastYield: currentYield.toNumber(),
    lastTriggeredAt: notification === "triggered" ? timestamp : previous.lastTriggeredAt,
    rearmedAt: state === "rearmed" && previous.state !== "rearmed" ? timestamp : previous.rearmedAt,
  };
}

function addError(
  errors: MonitorError[],
  code: MonitorErrorCode,
  symbol: string,
  error: unknown,
): void {
  errors.push({ code, symbol, message: errorMessage(error) });
}

export async function monitorDividendYield(
  repository: MonitorRepository,
  quoteProvider: QuoteProvider,
  notificationProvider?: NotificationProvider,
  config: MonitorConfig = {},
): Promise<MonitorRunResult> {
  const result: MonitorRunResult = {
    processed: 0,
    skipped: 0,
    alertsRecorded: 0,
    notificationsSent: 0,
    errors: [],
  };
  const stocks = await repository.listEnabledStocks();

  if (stocks.length === 0) {
    return result;
  }

  let quotes: Quote[];

  try {
    quotes = await quoteProvider.getQuotes(stocks.map((stock) => stock.symbol));
  } catch (error) {
    for (const stock of stocks) {
      addError(result.errors, "quote_unavailable", stock.symbol, error);
    }
    result.skipped = stocks.length;
    return result;
  }

  const quoteBySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));
  const timestamp = (config.now ?? (() => new Date()))().toISOString();

  for (const stock of stocks) {
    const quote = quoteBySymbol.get(stock.symbol);

    if (!quote) {
      result.skipped += 1;
      addError(result.errors, "quote_unavailable", stock.symbol, new Error("quote missing from provider response"));
      continue;
    }

    try {
      await repository.saveQuoteSnapshot(stock.stockId, quote);
    } catch (error) {
      addError(result.errors, "persistence_failed", stock.symbol, error);
    }

    if (stock.sustainableDps === null) {
      result.skipped += 1;
      addError(result.errors, "missing_sustainable_dps", stock.symbol, new Error("sustainable DPS is not configured"));
      continue;
    }

    if (config.enforceDataQuality !== false) {
      const quality = evaluateQuoteFreshness(quote.timestamp, Date.parse(timestamp));
      if (!quality.usable) {
        result.skipped += 1;
        addError(result.errors, quality.reason === "valid" ? "stale_quote" : quality.reason, stock.symbol,
          new Error(quality.reason === "outside_session" ? "休市参考行情，不产生新的买入提醒"
            : quality.reason === "calendar_unknown" ? "交易日历未覆盖当前年份，暂停新提醒，请更新交易日历" : "行情时间无效或超过有效期，暂停提醒"));
        continue;
      }
      if (!isUsableDps(stock.dpsUpdatedAt, stock.dpsRefreshError, Date.parse(timestamp))) {
        result.skipped += 1;
        addError(result.errors, "stale_dividend", stock.symbol, new Error("分红更新失败或超过7天未核验，暂停提醒"));
        continue;
      }
    }

    let snapshot;

    try {
      snapshot = calculateDividendRadar(stock.sustainableDps, String(quote.price), stock.buyLevels);
    } catch (error) {
      result.skipped += 1;
      addError(result.errors, "invalid_monitor_data", stock.symbol, error);
      continue;
    }

    result.processed += 1;

    for (const evaluation of snapshot.levels) {
      const previous = findAlertState(stock, evaluation.level.id);
      let transition;
      let notification;
      try {
        transition = transitionAlertState(previous.state, snapshot.currentYield, toAlertLevelConfig(evaluation.level, config));
        notification = transition.notification
          ? formatNotification(stock, evaluation.level, quote, transition.currentYield, transition.notification)
          : null;
      } catch (error) {
        addError(result.errors, "invalid_monitor_data", stock.symbol, error);
        continue;
      }
      const persisted = toPersistedState(
        previous,
        transition.state,
        transition.currentYield,
        transition.notification,
        timestamp,
      );

      const history: AlertHistoryEntry | null = notification ? {
        userId: stock.userId,
        stockId: stock.stockId,
        buyLevelId: evaluation.level.id,
        price: quote.price,
        dividendYield: transition.currentYield.toNumber(),
        sustainableDps: new Decimal(stock.sustainableDps).toNumber(),
        kind: transition.notification ?? undefined,
        notificationTitle: notification.title,
        message: notification.body,
        quoteSource: quote.source,
        triggeredAt: timestamp,
      } : null;

      try {
        const saved = await repository.saveAlertTransition(persisted, history, {
          targetYield: evaluation.level.targetYield,
          targetAmount: evaluation.level.targetAmount,
          sustainableDps: stock.sustainableDps,
        });
        if (!saved || (typeof saved === "object" && !saved.saved)) continue;
        const historyRecorded = Boolean(history) && (typeof saved === "boolean" || saved.historyRecorded);
        if (historyRecorded) result.alertsRecorded += 1;
        if (!historyRecorded) continue;
      } catch (error) {
        addError(result.errors, "persistence_failed", stock.symbol, error);
        continue;
      }

      if (notification && notificationProvider) {
        try {
          await notificationProvider.send(notification);
          result.notificationsSent += 1;
        } catch (error) {
          addError(result.errors, "notification_failed", stock.symbol, error);
        }
      }
    }
  }

  return result;
}
