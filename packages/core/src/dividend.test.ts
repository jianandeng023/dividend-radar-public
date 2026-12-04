import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  calculateDividendRadar,
  calculateDividendYield,
  calculateSuggestedShares,
  calculateTargetPrice,
  findNextBuyLevel,
  type BuyLevel,
} from "./dividend.ts";

const levels: BuyLevel[] = [
  { id: "level-3", name: "三级", targetYield: "0.060", targetAmount: "15000", sortOrder: 3, enabled: true },
  { id: "level-disabled", name: "停用", targetYield: "0.045", targetAmount: "5000", sortOrder: 0, enabled: false },
  { id: "level-1", name: "一级", targetYield: "0.050", targetAmount: "10000", sortOrder: 1, enabled: true },
  { id: "level-2", name: "二级", targetYield: "0.055", targetAmount: "15000", sortOrder: 2, enabled: true },
];

describe("dividend calculations", () => {
  it("calculates yield and target price with decimal precision", () => {
    expect(calculateDividendYield("0.272", "5.42").toFixed(6)).toBe("0.050185");
    expect(calculateTargetPrice("0.272", "0.050").toFixed(3)).toBe("5.440");
  });

  it("finds the first enabled level above the current yield", () => {
    expect(findNextBuyLevel("0.052", levels)?.id).toBe("level-2");
    expect(findNextBuyLevel("0.061", levels)).toBeNull();
  });

  it("calculates sorted evaluations and distance to the next level", () => {
    const snapshot = calculateDividendRadar("0.272", "5.42", levels);

    expect(snapshot.levels.map(({ level }) => level.id)).toEqual(["level-1", "level-2", "level-3"]);
    expect(snapshot.levels[0].reached).toBeTruthy();
    expect(snapshot.nextLevel?.level.id).toBe("level-2");
    expect(snapshot.distanceToNext?.yield.toFixed(6)).toBe("0.004815");
    expect(snapshot.distanceToNext?.targetPrice.toFixed(3)).toBe("4.945");
    expect(snapshot.distanceToNext?.priceDropPercent.toFixed(6)).toBe("0.087555");
  });

  it("rounds suggested shares down to whole lots", () => {
    expect(calculateSuggestedShares("10000", "5.42")).toBe(1800);
    expect(calculateSuggestedShares("1000", "33", 100)).toBe(0);
  });

  it("rejects invalid financial inputs", () => {
    expect(() => calculateDividendYield("0", "5.42")).toThrow(RangeError);
    expect(() => calculateTargetPrice("0.272", "0")).toThrow(RangeError);
    expect(() => calculateSuggestedShares("10000", "5.42", 0)).toThrow(RangeError);
    expect(() => findNextBuyLevel(new Decimal(-1), levels)).toThrow(RangeError);
  });
});
