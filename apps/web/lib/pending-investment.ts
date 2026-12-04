import { investmentEntrySchema } from "@dividend-radar/contracts/investments";
import { ApiError, ApiTransportError } from "./api-client";
import type { EntryInput } from "./investment-api";

export type PendingInvestment = { kind: "entry"; input: EntryInput; correction: {id: string; reason: string} | null }
  | { kind: "import"; csv: string; requestId: string };
const inMemory = new Map<string, PendingInvestment | null>();
const unpersisted = new Set<string>();
const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
function protectUnsavedRequest(accountId: string, pending: boolean) {
  if (pending) unpersisted.add(accountId); else unpersisted.delete(accountId);
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  if (unpersisted.size) window.addEventListener("beforeunload", warnBeforeLeaving);
}
const keyFor = (accountId: string) => `dividend-radar:pending-investment:${accountId}`;

export function isPendingInvestmentPersisted(accountId?: string): boolean {
  return Boolean(accountId && !unpersisted.has(accountId));
}

export function loadPendingInvestment(accountId?: string): PendingInvestment | null {
  if (!accountId || typeof window === "undefined") return null;
  if (inMemory.has(accountId)) return inMemory.get(accountId) ?? null;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(keyFor(accountId)) ?? "null");
    if (value?.kind === "entry" && investmentEntrySchema.safeParse(value.input).success
      && (value.correction === null || (typeof value.correction?.id === "string" && typeof value.correction?.reason === "string"))) return value;
    if (value?.kind === "import" && typeof value.csv === "string" && value.csv.length <= 200000
      && typeof value.requestId === "string") return value;
  } catch { /* A restricted browser can still retain the pending request in memory. */ }
  return null;
}

export function storePendingInvestment(accountId: string | undefined, value: PendingInvestment | null) {
  if (!accountId || typeof window === "undefined") return false;
  inMemory.set(accountId, value);
  try {
    if (value) window.sessionStorage.setItem(keyFor(accountId), JSON.stringify(value));
    else window.sessionStorage.removeItem(keyFor(accountId));
    protectUnsavedRequest(accountId, false);
    return true;
  } catch { protectUnsavedRequest(accountId, Boolean(value)); return false; }
}

export function investmentResultUncertain(error: unknown): boolean {
  return error instanceof ApiTransportError && error.resultMayHaveBeenSaved || error instanceof ApiError && error.status >= 500;
}
