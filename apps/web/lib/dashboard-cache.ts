import type { AlertResolution } from "@dividend-radar/contracts";
import { isActionable } from "@dividend-radar/experience";
import type { DashboardData } from "./dashboard-data";

export const dashboardKeys = {
  all: ["dashboard"] as const,
  groups: ["watchlistGroups"] as const,
};

export function optimisticMarkRead(
  current: DashboardData | undefined,
  alertId: string,
): DashboardData | undefined {
  if (!current) return current;
  const target = current.history.find((item) => item.id === alertId);
  if (!target || target.readAt !== null) return current;

  return {
    ...current,
    history: current.history.map((item) => item.id === alertId ? { ...item, readAt: "optimistic" } : item),
    unreadCount: Math.max(0, current.unreadCount - Number(target.resolution !== "dismissed")),
  };
}

export function optimisticResolveAlert(
  current: DashboardData | undefined,
  alertId: string,
  resolution: AlertResolution,
): DashboardData | undefined {
  if (!current) return current;
  const target = current.history.find((item) => item.id === alertId);
  if (!target || target.resolution === resolution) return current;

  const history = current.history.map((item) => {
    if (item.id !== alertId) return item;
    return { ...item, resolution, resolvedAt: resolution === "pending" ? null : "optimistic" };
  });
  const pendingDelta = Number(isActionable(resolution)) - Number(isActionable(target.resolution));
  const unreadDelta = target.readAt === null
    ? Number(resolution !== "dismissed") - Number(target.resolution !== "dismissed")
    : 0;
  return { ...current, history, pendingCount: Math.max(0, current.pendingCount + pendingDelta),
    unreadCount: Math.max(0, current.unreadCount + unreadDelta) };
}

export function optimisticToggleAlert(
  current: DashboardData | undefined,
  stockId: string,
  levelId: string,
  enabled: boolean,
): DashboardData | undefined {
  if (!current) return current;
  let changed = false;
  const alerts = current.alerts.map((alert) => {
    if (alert.stockId !== stockId || alert.id !== levelId || alert.enabled === enabled) return alert;
    changed = true;
    return { ...alert, enabled };
  });
  if (!changed) return current;

  const stocks = current.stocks.map((stock) => {
    if (stock.id !== stockId) return stock;
    return {
      ...stock,
      buyLevels: stock.buyLevels.map((level) => level.id === levelId ? { ...level, enabled } : level),
    };
  });

  return { ...current, alerts, stocks };
}
