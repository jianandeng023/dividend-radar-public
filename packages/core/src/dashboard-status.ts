import type { DividendRadarSnapshot } from "./dividend.ts";

export type DashboardStockStatus =
  | "pending" | "waiting" | "approaching" | "triggered" | "opportunity" | "error";

/** Single source of truth for the dashboard status wording, used by API and demo data. */
export function deriveDashboardStatus(snapshot: DividendRadarSnapshot): {
  status: DashboardStockStatus;
  statusLabel: string;
} {
  const currentYield = snapshot.currentYield.toNumber();
  const nextTarget = snapshot.nextLevel?.level.targetYield;
  const reachedLevels = snapshot.levels.filter((level) => level.reached);

  if (snapshot.levels.length === 0) {
    return { status: "pending", statusLabel: "待配置" };
  }
  if (!nextTarget) {
    return { status: "opportunity", statusLabel: "高位档位" };
  }
  if (currentYield >= Number(nextTarget) - 0.0015) {
    return { status: "approaching", statusLabel: reachedLevels.length > 0 ? "接近下一档" : "接近买入区" };
  }
  if (reachedLevels.length > 0) {
    return { status: "triggered", statusLabel: "已进入买入区" };
  }
  return { status: "waiting", statusLabel: "观察中" };
}
