import { Decimal } from "decimal.js";

export interface BuyLevelConfig {
  name: string;
  targetYield: number;
  targetAmount: number;
}

export function parseBuyLevelConfig(
  name: string,
  targetYield: string,
  targetAmount: string,
): BuyLevelConfig {
  const normalizedName = name.trim();

  if (!normalizedName || normalizedName.length > 40) {
    throw new RangeError("buy level name must contain 1-40 characters");
  }

  const yieldValue = new Decimal(targetYield.trim());
  const amountValue = new Decimal(targetAmount.trim());

  if (!yieldValue.isFinite() || yieldValue.lte(0)) {
    throw new RangeError("buy level target yield must be greater than zero");
  }

  if (!amountValue.isFinite() || amountValue.lte(0)) {
    throw new RangeError("buy level target amount must be greater than zero");
  }

  if (yieldValue.decimalPlaces() > 8) {
    throw new RangeError("buy level target yield supports at most 8 decimal places");
  }

  if (amountValue.decimalPlaces() > 2) {
    throw new RangeError("buy level target amount supports at most 2 decimal places");
  }

  return {
    name: normalizedName,
    targetYield: yieldValue.toNumber(),
    targetAmount: amountValue.toNumber(),
  };
}
