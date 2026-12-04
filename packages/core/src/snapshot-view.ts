import { Decimal } from "decimal.js";
import type { BuyLevel, BuyLevelEvaluation, DividendRadarSnapshot } from "./dividend.ts";

export interface SerializedBuyLevel {
  id: string;
  name: string;
  targetYield: string;
  targetAmount: string;
  sortOrder: number;
  enabled: boolean;
}

export interface SerializedLevelEvaluation {
  level: SerializedBuyLevel;
  targetPrice: string;
  reached: boolean;
}

export interface SerializedDividendRadarSnapshot {
  currentYield: string;
  levels: SerializedLevelEvaluation[];
  nextLevel: SerializedLevelEvaluation | null;
  distanceToNext: {
    yield: string;
    targetPrice: string;
    priceDropPercent: string;
  } | null;
}

function serializeLevel(level: BuyLevel): SerializedBuyLevel {
  return {
    id: level.id,
    name: level.name,
    targetYield: String(level.targetYield),
    targetAmount: String(level.targetAmount),
    sortOrder: level.sortOrder,
    enabled: level.enabled,
  };
}

function serializeEvaluation(entry: BuyLevelEvaluation): SerializedLevelEvaluation {
  return {
    level: serializeLevel(entry.level),
    targetPrice: entry.targetPrice.toString(),
    reached: entry.reached,
  };
}

/** Decimal values are not JSON-native; keep full precision as decimal strings. */
export function serializeDividendRadarSnapshot(snapshot: DividendRadarSnapshot): SerializedDividendRadarSnapshot {
  return {
    currentYield: snapshot.currentYield.toString(),
    levels: snapshot.levels.map(serializeEvaluation),
    nextLevel: snapshot.nextLevel ? serializeEvaluation(snapshot.nextLevel) : null,
    distanceToNext: snapshot.distanceToNext ? {
      yield: snapshot.distanceToNext.yield.toString(),
      targetPrice: snapshot.distanceToNext.targetPrice.toString(),
      priceDropPercent: snapshot.distanceToNext.priceDropPercent.toString(),
    } : null,
  };
}

export function deserializeDividendRadarSnapshot(view: SerializedDividendRadarSnapshot): DividendRadarSnapshot {
  const levels = view.levels.map((entry) => ({
    level: { ...entry.level },
    targetPrice: new Decimal(entry.targetPrice),
    reached: entry.reached,
  }));
  const nextLevel = view.nextLevel ? {
    level: { ...view.nextLevel.level },
    targetPrice: new Decimal(view.nextLevel.targetPrice),
    reached: view.nextLevel.reached,
  } : null;

  return {
    currentYield: new Decimal(view.currentYield),
    levels,
    nextLevel,
    distanceToNext: view.distanceToNext ? {
      yield: new Decimal(view.distanceToNext.yield),
      targetPrice: new Decimal(view.distanceToNext.targetPrice),
      priceDropPercent: new Decimal(view.distanceToNext.priceDropPercent),
    } : null,
  };
}
