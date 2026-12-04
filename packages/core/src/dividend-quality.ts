import { Decimal } from "decimal.js";
import type { AutomaticDps, DividendEvent } from "./dividend-data.ts";
import type { DecimalInput } from "./dividend.ts";

/** Conservative review trigger, not a claim that a large disclosed change is wrong. */
export function requiresDpsConfirmation(previous: DecimalInput | null, next: AutomaticDps | null): boolean {
  if (previous === null) return false;
  const old = new Decimal(previous);
  if (!old.isFinite()) return true;
  if (!next || next.sustainable.lte(0)) return old.gt(0);
  const difference = next.sustainable.minus(old).abs();
  return difference.gte("0.05") && (old.lte(0) || difference.div(old.abs()).gte("0.5"));
}

/** Economic event identity excludes optional source payment-date enrichment. */
export function dividendEvidenceSignature(events: readonly DividendEvent[], automatic: AutomaticDps | null): string {
  const amounts = [...new Set(events.map(event => `${event.symbol}:${event.exDividendDate.slice(0, 10)}:${new Decimal(event.perShare).toString()}`))].sort();
  return JSON.stringify({ amounts, dps: automatic?.sustainable.toString() ?? null, basis: automatic?.basis ?? null,
    years: automatic?.years ?? [], missingYears: automatic?.missingYears ?? [] });
}
