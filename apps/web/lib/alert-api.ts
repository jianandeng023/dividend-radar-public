import { apiRequest } from "./api-client";

export async function setBuyLevelEnabled(stockId: string, levelId: string, enabled: boolean): Promise<void> {
  await apiRequest(`/api/portfolio/stocks/${encodeURIComponent(stockId)}/levels/${encodeURIComponent(levelId)}/enabled`, "PATCH", { enabled });
}

export async function markAlertHistoryRead(alertId: string): Promise<void> {
  await apiRequest(`/api/portfolio/alerts/${encodeURIComponent(alertId)}/read`, "PATCH");
}
