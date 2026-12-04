import { Decimal } from "decimal.js";

export function parseSustainableDps(value: string): number {
  const normalized = value.trim();

  if (!normalized) {
    throw new RangeError("sustainableDps must contain a value");
  }

  const dps = new Decimal(normalized);

  if (!dps.isFinite() || dps.lte(0)) {
    throw new RangeError("sustainableDps must be greater than zero");
  }

  if (dps.decimalPlaces() > 8) {
    throw new RangeError("sustainableDps supports at most 8 decimal places");
  }

  return dps.toNumber();
}
