import { describe, expect, it } from "vitest";
import { parseSustainableDps } from "./dps.ts";

describe("sustainable DPS validation", () => {
  it("accepts a positive value within database precision", () => {
    expect(parseSustainableDps(" 0.2720 ")).toBe(0.272);
    expect(parseSustainableDps("1.23456789")).toBe(1.23456789);
  });

  it("rejects missing, non-positive, and invalid values", () => {
    expect(() => parseSustainableDps("")).toThrow("must contain");
    expect(() => parseSustainableDps("0")).toThrow("greater than zero");
    expect(() => parseSustainableDps("-0.1")).toThrow("greater than zero");
    expect(() => parseSustainableDps("not-a-number")).toThrow();
  });

  it("rejects more precision than the numeric column supports", () => {
    expect(() => parseSustainableDps("0.123456789")).toThrow("8 decimal places");
  });
});
