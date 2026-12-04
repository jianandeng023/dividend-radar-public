import { Decimal } from "decimal.js";

export type DecimalInput = string | Decimal;

export interface BuyLevel {
  id: string;
  name: string;
  targetYield: DecimalInput;
  targetAmount: DecimalInput;
  sortOrder: number;
  enabled: boolean;
}

export interface BuyLevelEvaluation {
  level: BuyLevel;
  targetPrice: Decimal;
  reached: boolean;
}

export interface DistanceToLevel {
  yield: Decimal;
  targetPrice: Decimal;
  priceDropPercent: Decimal;
}

export interface DividendRadarSnapshot {
  currentYield: Decimal;
  levels: BuyLevelEvaluation[];
  nextLevel: BuyLevelEvaluation | null;
  distanceToNext: DistanceToLevel | null;
}

const POSITIVE_VALUE_ERROR = "Value must be greater than zero";

function toPositiveDecimal(value: DecimalInput, fieldName: string): Decimal {
  const decimal = new Decimal(value);

  if (!decimal.isFinite() || decimal.lte(0)) {
    throw new RangeError(`${fieldName}: ${POSITIVE_VALUE_ERROR}`);
  }

  return decimal;
}

function compareLevels(left: BuyLevel, right: BuyLevel): number {
  const yieldComparison = new Decimal(left.targetYield).cmp(new Decimal(right.targetYield));

  return yieldComparison || left.sortOrder - right.sortOrder || left.id.localeCompare(right.id);
}

export function calculateDividendYield(
  sustainableDps: DecimalInput,
  currentPrice: DecimalInput,
): Decimal {
  const dps = toPositiveDecimal(sustainableDps, "sustainableDps");
  const price = toPositiveDecimal(currentPrice, "currentPrice");

  return dps.div(price);
}

export function calculateTargetPrice(
  sustainableDps: DecimalInput,
  targetYield: DecimalInput,
): Decimal {
  const dps = toPositiveDecimal(sustainableDps, "sustainableDps");
  const yieldTarget = toPositiveDecimal(targetYield, "targetYield");

  return dps.div(yieldTarget);
}

export function calculateSuggestedShares(
  targetAmount: DecimalInput,
  currentPrice: DecimalInput,
  lotSize = 100,
): number {
  const amount = toPositiveDecimal(targetAmount, "targetAmount");
  const price = toPositiveDecimal(currentPrice, "currentPrice");

  if (!Number.isInteger(lotSize) || lotSize <= 0) {
    throw new RangeError("lotSize: must be a positive integer");
  }

  const lots = amount.div(price).div(lotSize).floor();

  return lots.mul(lotSize).toNumber();
}

export function findNextBuyLevel(
  currentYield: DecimalInput,
  levels: readonly BuyLevel[],
): BuyLevel | null {
  const yieldValue = new Decimal(currentYield);

  if (!yieldValue.isFinite() || yieldValue.lt(0)) {
    throw new RangeError("currentYield: must be a finite non-negative value");
  }

  return levels
    .filter((level) => level.enabled && new Decimal(level.targetYield).gt(yieldValue))
    .sort(compareLevels)[0] ?? null;
}

export function calculateDividendRadar(
  sustainableDps: DecimalInput,
  currentPrice: DecimalInput,
  levels: readonly BuyLevel[],
): DividendRadarSnapshot {
  const currentYield = calculateDividendYield(sustainableDps, currentPrice);
  const evaluations = levels
    .filter((level) => level.enabled)
    .slice()
    .sort(compareLevels)
    .map((level) => ({
      level,
      targetPrice: calculateTargetPrice(sustainableDps, level.targetYield),
      reached: currentYield.gte(new Decimal(level.targetYield)),
    }));
  const nextLevel = evaluations.find(({ level }) => new Decimal(level.targetYield).gt(currentYield)) ?? null;

  if (!nextLevel) {
    return {
      currentYield,
      levels: evaluations,
      nextLevel: null,
      distanceToNext: null,
    };
  }

  const targetPrice = nextLevel.targetPrice;

  return {
    currentYield,
    levels: evaluations,
    nextLevel,
    distanceToNext: {
      yield: new Decimal(nextLevel.level.targetYield).minus(currentYield),
      targetPrice,
      priceDropPercent: new Decimal(currentPrice).minus(targetPrice).div(currentPrice),
    },
  };
}
