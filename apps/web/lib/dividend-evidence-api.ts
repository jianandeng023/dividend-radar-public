import { apiRequest } from "./api-client";
export interface DividendEvidenceEvent {
  id: string; stockId: string; symbol: string; name: string; perShare: number;
  exDividendDate: string; recordDate: string | null; paymentDate: string | null; paymentDateSourceUrl?: string | null;
  source: string; sourceUrl: string; amountConflict?: boolean;
}
export interface DividendEvidence {
  events: DividendEvidenceEvent[];
  changes: {id: string; stockId: string; symbol: string; name: string; previousDps: number | null;
    newDps: number; basis: string; note: string; changedAt: string}[];
  coverage: {stockId: string; symbol: string; name: string; basis: string; note: string;
    years: number[]; missingYears: number[]; updatedAt: string | null; refreshError: string | null;
    annualDividends: {year: number; perShare: string; eventCount: number}[]; annualConflictYears?: number[]}[];
  calendar: DividendEvidenceEvent[];
}
export function loadDividendEvidence(signal?: AbortSignal) {
  return apiRequest<DividendEvidence>("/api/dividends", "GET", undefined, { signal });
}
