import { BEIJING_OFFSET_MS, expectedQuoteTime, getMarketSession } from "./trading-calendar.ts";
const QUOTE_MAX_AGE = 15 * 60 * 1000;
export const DPS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Outside verified exchange sessions a quote cannot generate a new signal. */
export function evaluateQuoteFreshness(quotedAt: string | null | undefined, now = Date.now()): {
  usable: boolean;
  reference: boolean;
  reason: "valid" | "outside_session" | "stale_quote" | "invalid_quote" | "calendar_unknown";
  marketSession: ReturnType<typeof getMarketSession>;
} {
  const marketSession = getMarketSession(now);
  const timestamp = Date.parse(quotedAt ?? "");
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || !Number.isFinite(now)) {
    return { usable: false, reference: true, reason: "invalid_quote", marketSession };
  }
  if (marketSession.state === "calendar_unknown") return { usable: false, reference: true, reason: "calendar_unknown", marketSession };
  const local = new Date(now + BEIJING_OFFSET_MS);
  const quote = new Date(timestamp + BEIJING_OFFSET_MS);
  const sameDay = local.toISOString().slice(0, 10) === quote.toISOString().slice(0, 10);
  if (marketSession.state !== "trading") return { usable: false, reference: !sameDay, reason: "outside_session", marketSession };
  if (!sameDay || now - timestamp > QUOTE_MAX_AGE) {
    return { usable: false, reference: true, reason: "stale_quote", marketSession };
  }
  return { usable: true, reference: false, reason: "valid", marketSession };
}

/** During breaks/closures the most recent completed session is a valid reference. */
export function shouldTryAlternateQuote(quotedAt: string | null | undefined, now = Date.now()): boolean {
  const timestamp = Date.parse(quotedAt ?? "");
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000) return true;
  const expected = expectedQuoteTime(now);
  return expected !== null && timestamp < expected - QUOTE_MAX_AGE;
}

export function isUsableDps(updatedAt: string | null | undefined, refreshError: string | null | undefined, now: number): boolean {
  const timestamp = Date.parse(updatedAt ?? "");
  return !refreshError && Number.isFinite(timestamp) && timestamp <= now + 60_000 && now - timestamp <= DPS_MAX_AGE_MS;
}
