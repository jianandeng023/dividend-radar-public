import { ApiError, apiRequest, apiRequestBlob } from "./api-client";
import type { OpeningBalance } from "./opening-api";

export type EntryKind = "buy" | "sell" | "dividend" | "share_adjustment" | "dividend_tax";
export interface InvestmentPosition {
  stockId: string; symbol: string; exchange: string; name: string;
  shares: number; averageCost: number | null; sellAdjustedCost?: number | null; targetAmount: number | null;
  dilutedCost: number | null; netInvestment: number | null;
  price: number | null; quotedAt: string | null; sustainableDps: number | null;
  marketValue: number | null; costValue: number | null; unrealizedPnl: number | null;
  realizedPnl: number | null; estimatedAnnualDividend: number | null;
  receivedDividends: number; weight: number | null; archived: boolean; watched: boolean;
  grossReceivedDividends?:number;dividendTax?:number;openingAsOf?:string|null;needsDateVerification?:boolean;
}
export interface InvestmentEntry {
  id: string; stockId: string; symbol: string; name: string; kind: EntryKind;
  occurredOn: string; shares: number | null; price: number | null; fee: number;
  amount: number | null; note: string | null; alertId: string | null;
  voidedAt: string | null; replacesEntryId?: string | null; voidReason?: string | null; createdAt?: string;
}
export interface Investments {
  positions: InvestmentPosition[];
  summary: { marketValue: number; costValue: number; unrealizedPnl: number; realizedPnl: number;
    estimatedAnnualDividend: number; receivedDividends: number; grossReceivedDividends?:number;dividendTax?:number;unknownCostCount: number; missingQuoteCount: number; missingDividendCount: number; unknownRealizedCount: number };
  entries: InvestmentEntry[];
  opening: OpeningBalance[];
}
export interface EntryInput {
  requestId: string; stockId: string; kind: EntryKind; occurredOn: string;
  shares?: string; price?: string; fee?: string; amount?: string; note?: string; alertId?: string;
  confirmDuplicate?: true;
}
interface DuplicateLedgerEntry {
  id: string;
  occurredOn: string;
  amount?: string | null;
  shares?: string | null;
  price?: string | null;
  note?: string | null;
  canLink?: boolean;
}
export interface DuplicateLedgerConflict {
  code: "duplicate_alert_buy" | "duplicate_dividend_entry";
  entries: DuplicateLedgerEntry[];
}
export interface LedgerRejection {
  error: string;
  code: string;
  entries?: unknown;
}
export type LedgerWriteStatus = { status: "completed" | "unknown" } | { status: "rejected"; rejection: LedgerRejection };

export function ledgerWriteRejection(cause: unknown): LedgerRejection | null {
  const payload = cause instanceof ApiError ? cause.payload : null;
  if (payload?.writeResult !== "rejected" || typeof payload.code !== "string" || typeof payload.error !== "string") return null;
  return { code: payload.code, error: payload.error, entries: payload.entries };
}
export function duplicateLedgerConflict(payload: LedgerRejection): DuplicateLedgerConflict | null {
  const {code, entries} = payload;
  if ((code !== "duplicate_alert_buy" && code !== "duplicate_dividend_entry") || !Array.isArray(entries)) return null;
  return {code, entries: entries.filter((entry): entry is DuplicateLedgerEntry =>
    entry && typeof entry.id === "string" && typeof entry.occurredOn === "string")};
}
export interface ImportPreview {
  rows: {line: number; symbol: string; exchange: string; stockId: string | null; name: string;
    shares: string | number; averageCost: string | number | null; targetAmount: string | number | null; errors: string[];openingAsOf?:string|null;warnings?:string[]}[];
  valid: boolean;
}
export type ExportKind = "positions" | "watchlist" | "levels" | "alerts" | "entries" | "dividends";
export function loadInvestments(signal?: AbortSignal) {
  return apiRequest<Investments>("/api/investments", "GET", undefined, { signal });
}
export function loadInvestmentEntries(filters: {stockId?: string; kind?: EntryKind; showVoided?: boolean; alertId?: string}, cursor: string|null, signal?: AbortSignal) {
  const query=new URLSearchParams({showVoided:String(Boolean(filters.showVoided))});
  if(filters.stockId) query.set("stockId",filters.stockId);
  if(filters.kind) query.set("kind",filters.kind);
  if(filters.alertId) query.set("alertId",filters.alertId);
  if(cursor) query.set("cursor",cursor);
  return apiRequest<{entries:InvestmentEntry[];nextCursor:string|null}>(`/api/investments/entries?${query}`,"GET",undefined,{signal});
}
export function recordInvestment(input: EntryInput) {
  return apiRequest("/api/investments/entries", "POST", input);
}
export function correctInvestment(id: string, entry: EntryInput, reason: string) {
  return apiRequest(`/api/investments/entries/${encodeURIComponent(id)}/correct`, "POST", { entry, reason });
}
export function voidInvestment(id: string, reason: string) {
  return apiRequest(`/api/investments/entries/${encodeURIComponent(id)}/void`, "POST", { reason });
}
export function archiveInvestment(stockId: string, archived: boolean) {
  return apiRequest(`/api/investments/positions/${encodeURIComponent(stockId)}/archive`, "POST", { archived });
}
export function previewInvestmentImport(csv: string) {
  return apiRequest<ImportPreview>("/api/investments/import/preview", "POST", { csv });
}
export function commitInvestmentImport(csv: string, requestId: string) {
  return apiRequest<{imported: number}>("/api/investments/import/commit", "POST", { csv, requestId });
}
export function downloadText(name: string, text: string) {
  const blob = new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" });
  downloadBlob(name, blob);
}
function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = name; document.body.appendChild(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function exportInvestments(kind: ExportKind) {
  const blob = await apiRequestBlob(`/api/investments/export?kind=${kind}`);
  downloadBlob(`股息雷达-${kind}.csv`, blob);
}

export function getInvestmentRequest(requestId: string, kind: "entry" | "import") {
  return apiRequest<LedgerWriteStatus & { kind: "entry" | "import"; id?: string; imported?: number }>(
    `/api/investments/requests/${encodeURIComponent(requestId)}?kind=${kind}`,
  );
}
