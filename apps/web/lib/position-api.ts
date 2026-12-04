import { apiRequest } from "./api-client";
import type { DashboardPosition } from "./demo-data";

export interface PositionInput {
  shares: string;
  averageCost: string | null;
  targetAmount: string | null;
  openingAsOf?: string | null;
  revision?: number;
}

export async function savePosition(stockId: string, input: PositionInput): Promise<DashboardPosition> {
  const result = await apiRequest<{ position: DashboardPosition }>(
    `/api/portfolio/stocks/${encodeURIComponent(stockId)}/position`, "PUT", input,
  );
  return result.position;
}

export async function deletePosition(stockId: string): Promise<void> {
  await apiRequest(`/api/portfolio/stocks/${encodeURIComponent(stockId)}/position`, "DELETE");
}
