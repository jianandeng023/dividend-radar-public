import { apiRequest } from "./api-client";
import type { StockSearchResult } from "@dividend-radar/core/providers/stock-search";
import type { AddedWatchlistStock, WatchlistGroup } from "@dividend-radar/contracts";
export type { StockSearchResult } from "@dividend-radar/core/providers/stock-search";
export type { AddedWatchlistStock, WatchlistGroup } from "@dividend-radar/contracts";

export type WatchlistTarget =
  | { watchlistId: string; watchlistName?: never }
  | { watchlistId?: never; watchlistName: string };

export async function listWatchlistGroups(): Promise<WatchlistGroup[]> {
  return (await apiRequest<{ groups: WatchlistGroup[] }>("/api/watchlists")).groups;
}

export async function createWatchlistGroup(name: string, sortOrder: number, color?: string): Promise<WatchlistGroup> {
  return (await apiRequest<{ group: WatchlistGroup }>("/api/watchlists", "POST", { name, sortOrder, color })).group;
}

export async function renameWatchlistGroup(groupId: string, name: string, color?: string): Promise<void> {
  await apiRequest(`/api/watchlists/${encodeURIComponent(groupId)}`, "PATCH", { name, color });
}

export async function deleteWatchlistGroup(group: WatchlistGroup): Promise<void> {
  await apiRequest(`/api/watchlists/${encodeURIComponent(group.id)}`, "DELETE");
}

export function addWatchlistStock(symbol: string, target: WatchlistTarget | string): Promise<AddedWatchlistStock> {
  const selection = typeof target === "string" ? { watchlistName: target } : target;
  return apiRequest("/api/watchlists/stocks", "POST", { symbol, ...selection });
}

export async function searchWatchlistStocks(query: string, signal?: AbortSignal): Promise<StockSearchResult[]> {
  return (await apiRequest<{ stocks: StockSearchResult[] }>(
    `/api/watchlists/stocks/search?query=${encodeURIComponent(query)}`, "GET", undefined, { signal },
  )).stocks;
}

export interface WatchlistUndo { token: string; expiresAt: string; }
export interface WatchlistRemoval { undo: WatchlistUndo; }
export interface BulkGroupInput {
  stockIds: string[];
  destinationGroupId: string;
  mode: "add" | "move" | "replace";
  sourceGroupId?: string | null;
}
export interface BulkGroupResult {
  selected: number;
  changed: number;
  alreadyInTarget: number;
  undo?: WatchlistUndo;
}

export function bulkGroupStocks(input: BulkGroupInput): Promise<BulkGroupResult> {
  return apiRequest("/api/watchlists/stocks/bulk-group", "POST", input);
}

export function undoBulkGroup(token: string): Promise<void> {
  return apiRequest(`/api/watchlists/bulk-actions/${encodeURIComponent(token)}/undo`, "POST");
}

export function removeWatchlistStock(stockId: string): Promise<WatchlistRemoval> {
  return apiRequest(`/api/watchlists/stocks/${encodeURIComponent(stockId)}`, "DELETE");
}

function groupMembershipPath(stockId: string, groupId: string): string {
  return `/api/watchlists/stocks/${encodeURIComponent(stockId)}/groups/${encodeURIComponent(groupId)}`;
}

export function moveWatchlistStock(stockId: string, fromGroupId: string, toGroupId: string): Promise<void> {
  return apiRequest(groupMembershipPath(stockId, fromGroupId), "PATCH", { destinationGroupId: toGroupId });
}

export function removeWatchlistStockFromGroup(stockId: string, groupId: string): Promise<WatchlistRemoval> {
  return apiRequest(groupMembershipPath(stockId, groupId), "DELETE");
}

export function undoWatchlistAction(token: string): Promise<void> {
  return apiRequest(`/api/watchlists/actions/${encodeURIComponent(token)}/undo`, "POST");
}

export async function followWatchlistStock(stockId: string, watchlistId?: string): Promise<void> {
  await apiRequest(`/api/watchlists/stocks/${encodeURIComponent(stockId)}/follow`, "POST", { watchlistId });
}
