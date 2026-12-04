import { apiRequest } from "./api-client";
import type { LedgerWriteStatus } from "./investment-api";
import type { OpeningBalanceInput } from "@dividend-radar/contracts/investments";

export interface OpeningBalance {
  stockId: string;
  shares: number;
  averageCost: number | null;
  targetAmount: number | null;
  openingAsOf: string | null;
  revision: number;
  needsDateVerification: boolean;
  sharesExact?: string;
  averageCostExact?: string | null;
  targetAmountExact?: string | null;
  name?: string;
  symbol?: string;
}
export type OpeningWriteInput = OpeningBalanceInput;
export type OpeningWritePayload = OpeningWriteInput & {stockId: string};
export interface OpeningChange {
  id: string;
  previous: OpeningBalance | null;
  opening: OpeningBalance;
  reason: string;
  createdAt: string;
}
export interface OpeningHistory { changes: OpeningChange[]; nextCursor: string | null; }

/** Read the actual opening snapshot, never substitute the current position. */
export async function loadOpeningBalance(stockId: string, signal?: AbortSignal): Promise<OpeningBalance | null> {
  const result = await apiRequest<{opening: OpeningBalance | null}>(`/api/investments/positions/${encodeURIComponent(stockId)}/opening`, "GET", undefined, {signal});
  return result.opening;
}

export function saveOpeningBalance(payload: OpeningWritePayload) {
  const {stockId,...input}=payload;
  return apiRequest<{opening:OpeningBalance;duplicate?:boolean}>(`/api/investments/positions/${encodeURIComponent(stockId)}/opening`, "PATCH", input);
}

export function queryOpeningRequest(requestId: string) {
  return apiRequest<LedgerWriteStatus>(`/api/investments/requests/${encodeURIComponent(requestId)}?kind=opening`);
}

export function loadOpeningHistory(stockId: string, cursor: string|null, signal?: AbortSignal) {
  const query=cursor?`?cursor=${encodeURIComponent(cursor)}`:"";
  return apiRequest<OpeningHistory>(`/api/investments/positions/${encodeURIComponent(stockId)}/opening/history${query}`,"GET",undefined,{signal});
}
