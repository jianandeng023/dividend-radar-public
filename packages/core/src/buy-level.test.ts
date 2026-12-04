import { describe, expect, it } from "vitest";
import { parseBuyLevelConfig } from "./buy-level.ts";

describe("buy level validation", () => {
  it("accepts a valid level and trims its name", () => {
    expect(parseBuyLevelConfig(" 一级 ", "0.05", "10000.00")).toEqual({
      name: "一级",
      targetYield: 0.05,
      targetAmount: 10000,
    });
  });

  it("rejects invalid names, yields, and amounts", () => {
    expect(() => parseBuyLevelConfig("", "0.05", "10000")).toThrow("name");
    expect(() => parseBuyLevelConfig("一级", "0", "10000")).toThrow("yield");
    expect(() => parseBuyLevelConfig("一级", "0.05", "-1")).toThrow("amount");
    expect(() => parseBuyLevelConfig("一级", "0.05", "10000.001")).toThrow("2 decimal places");
  });

  it("rejects excessive target yield precision", () => {
    expect(() => parseBuyLevelConfig("一级", "0.050000001", "10000")).toThrow("8 decimal places");
  });
});
