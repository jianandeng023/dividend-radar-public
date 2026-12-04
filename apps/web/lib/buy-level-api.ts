import type { BuyLevel } from "@dividend-radar/core/dividend";
import type { BuyLevelInput } from "@dividend-radar/contracts";
export type { BuyLevelInput } from "@dividend-radar/contracts";
import { apiRequest } from "./api-client";

export async function saveBuyLevel(stockId: string, input: BuyLevelInput, sortOrder: number): Promise<BuyLevel> {
  const base = `/api/portfolio/stocks/${encodeURIComponent(stockId)}/levels`;
  const path = input.id ? `${base}/${encodeURIComponent(input.id)}` : base;
  const response = await apiRequest<{ level: BuyLevel }>(path, input.id ? "PUT" : "POST", { ...input, sortOrder });
  return response.level;
}

export async function deleteBuyLevel(stockId: string, levelId: string): Promise<void> {
  await apiRequest(`/api/portfolio/stocks/${encodeURIComponent(stockId)}/levels/${encodeURIComponent(levelId)}`, "DELETE");
}
