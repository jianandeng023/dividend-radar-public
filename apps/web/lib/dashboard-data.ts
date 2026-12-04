import { deserializeDividendRadarSnapshot } from "@dividend-radar/core/snapshot-view";
import { dashboardViewSchema, type AlertResolution, type AlertState } from "@dividend-radar/contracts";
import { isActionable } from "@dividend-radar/experience";
import { apiRequest } from "./api-client";
import { formatQuoteTime } from "./time-format";
import type { DashboardNotification, DashboardStock } from "./demo-data";

export interface DashboardAlert {
  id: string;
  stockId: string;
  stockName: string;
  symbol: string;
  levelName: string;
  targetYield: string;
  targetAmount: string;
  enabled: boolean;
  state: AlertState;
  lastYield: number | null;
  lastTriggeredAt: string | null;
  rearmedAt: string | null;
}

export interface DashboardAlertHistory {
  id: string;
  stockId: string;
  stockName: string;
  symbol: string;
  levelName: string | null;
  notificationKind?: "approaching" | "triggered" | null;
  price: number;
  dividendYield: number;
  sustainableDps: number;
  message: string;
  quoteSource: string;
  triggeredAt: string;
  readAt: string | null;
  resolution: AlertResolution;
  resolutionNote: string | null;
  resolvedAt: string | null;
  snoozedUntil?: string | null;
}

export interface DashboardData {
  stocks: DashboardStock[];
  notifications: DashboardNotification[];
  alerts: DashboardAlert[];
  history: DashboardAlertHistory[];
  unreadCount: number;
  pendingCount: number;
}

export type DashboardAlertData = Pick<DashboardData, "notifications" | "alerts" | "history" | "unreadCount" | "pendingCount">;

/** The server returns a fully computed view model; the browser only renders it. */
export async function loadDashboardData(signal?: AbortSignal): Promise<DashboardData> {
  const view = dashboardViewSchema.parse(await apiRequest<unknown>("/api/dashboard", "GET", undefined, { signal }));

  return {
    stocks: view.stocks.map((stock) => ({
      ...stock,
      snapshot: stock.snapshot ? deserializeDividendRadarSnapshot(stock.snapshot) : null,
    })),
    notifications: view.notifications.map((item) => ({
      time: formatQuoteTime(item.triggeredAt),
      stock: item.stock,
      detail: item.detail,
      type: item.type,
    })),
    alerts: view.alerts,
    history: view.history,
    unreadCount: view.unreadCount,
    pendingCount: view.pendingCount ?? view.history.filter((item) => isActionable(item.resolution)).length,
  };
}

export async function loadDashboardAlertData(signal?: AbortSignal): Promise<DashboardAlertData> {
  const { notifications, alerts, history, unreadCount, pendingCount } = await loadDashboardData(signal);
  return { notifications, alerts, history, unreadCount, pendingCount };
}
