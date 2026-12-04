import { evaluateQuoteFreshness } from "@dividend-radar/core/market-data";

export function isReferenceQuote(quotedAt: string | null, now: number): boolean {
  return evaluateQuoteFreshness(quotedAt, now).reference;
}
