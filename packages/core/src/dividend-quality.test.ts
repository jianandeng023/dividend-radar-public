import { describe, expect, it } from "vitest";
import { resolveAutomaticDps, type DividendEvent } from "./dividend-data.ts";
import { dividendEvidenceSignature, requiresDpsConfirmation } from "./dividend-quality.ts";

const now = new Date("2026-11-16T02:00:00Z");
const events = (amount: string): DividendEvent[] => [2023, 2024, 2025].map(year => ({symbol:"600941.SH",perShare:amount,exDividendDate:`${year}-06-01`,source:"eastmoney"}));
describe("material dividend estimate review", () => {
  it("requires a previous baseline, reviews large rises/falls and disappearing dividends", () => {
    expect(requiresDpsConfirmation(null, resolveAutomaticDps(events("5"), now))).toBe(false);
    expect(requiresDpsConfirmation("1", resolveAutomaticDps(events("1.49"), now))).toBe(false);
    expect(requiresDpsConfirmation("1", resolveAutomaticDps(events("1.5"), now))).toBe(true);
    expect(requiresDpsConfirmation("1", resolveAutomaticDps(events("0.5"), now))).toBe(true);
    expect(requiresDpsConfirmation("1", null)).toBe(true);
    expect(requiresDpsConfirmation("0.01", resolveAutomaticDps(events("0.02"), now))).toBe(false);
  });
  it("compares economic evidence independent of order, precision, duplicates and payment date enrichment", () => {
    const original = events("1"); const other = [...events("1.00000000").reverse(), {...original[0],paymentDate:"2023-06-02"}];
    expect(dividendEvidenceSignature(original,resolveAutomaticDps(original,now))).toBe(dividendEvidenceSignature(other,resolveAutomaticDps(other,now)));
    // The same total alone must not hide altered source event amounts/dates.
    const altered = [...events("1")]; altered[0]={...altered[0],perShare:"0.5"}; altered[1]={...altered[1],perShare:"1.5"};
    expect(dividendEvidenceSignature(original,resolveAutomaticDps(original,now))).not.toBe(dividendEvidenceSignature(altered,resolveAutomaticDps(altered,now)));
  });
});
