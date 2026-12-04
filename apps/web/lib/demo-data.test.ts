import { describe, expect, it } from "vitest";
import { calculateDividendRadar } from "@dividend-radar/core/dividend";
import { deriveStatus } from "./demo-data";

describe("看板状态派生", () => {
  it("没有买入档位时仍保留当前股息率，但状态保持待配置", () => {
    const snapshot = calculateDividendRadar("0.272", "5.44", []);

    expect(snapshot.currentYield.toFixed(4)).toBe("0.0500");
    expect(snapshot.levels).toHaveLength(0);
    expect(deriveStatus(snapshot)).toEqual({ status: "pending", statusLabel: "待配置" });
  });
});
