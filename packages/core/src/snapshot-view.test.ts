import { describe, expect, it } from "vitest";
import { calculateDividendRadar, type BuyLevel } from "./dividend.ts";
import { deserializeDividendRadarSnapshot, serializeDividendRadarSnapshot } from "./snapshot-view.ts";

const levels: BuyLevel[] = [
  { id: "level-1", name: "一级", targetYield: "0.050", targetAmount: "10000", sortOrder: 1, enabled: true },
  { id: "level-2", name: "二级", targetYield: "0.055", targetAmount: "15000", sortOrder: 2, enabled: true },
];

describe("dividend radar snapshot view", () => {
  it("round-trips through JSON without losing decimal precision", () => {
    const snapshot = calculateDividendRadar("0.272", "5.42", levels);
    const wire = JSON.parse(JSON.stringify(serializeDividendRadarSnapshot(snapshot)));
    const restored = deserializeDividendRadarSnapshot(wire);

    expect(restored.currentYield.toString()).toBe(snapshot.currentYield.toString());
    expect(restored.levels.map((entry) => entry.targetPrice.toString()))
      .toEqual(snapshot.levels.map((entry) => entry.targetPrice.toString()));
    expect(restored.nextLevel?.level.id).toBe(snapshot.nextLevel?.level.id);
    expect(restored.distanceToNext?.priceDropPercent.toString())
      .toBe(snapshot.distanceToNext?.priceDropPercent.toString());
    expect(restored.levels[0].level.targetYield).toBe("0.050");
  });

  it("keeps a fully triggered snapshot without distance", () => {
    const snapshot = calculateDividendRadar("0.5", "5", levels);
    const restored = deserializeDividendRadarSnapshot(serializeDividendRadarSnapshot(snapshot));
    expect(restored.distanceToNext).toBeNull();
    expect(restored.levels.every((entry) => entry.reached)).toBe(true);
  });
});
