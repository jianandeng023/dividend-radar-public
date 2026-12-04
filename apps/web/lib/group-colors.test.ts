import { describe, expect, it } from "vitest";
import { GROUP_PALETTE, needsLightLetterBackground } from "./group-colors";

describe("group color contrast", () => {
  it("adds a light background for dark custom colors and keeps pastel colors unobstructed", () => {
    expect(needsLightLetterBackground("#000000")).toBe(true);
    expect(needsLightLetterBackground("#123456")).toBe(true);
    expect(needsLightLetterBackground("#ffffff")).toBe(false);
    expect(GROUP_PALETTE.every((color) => !needsLightLetterBackground(color))).toBe(true);
  });
});
