import { describe, expect, it } from "vitest";
import { formatDps } from "./dps-format";

describe("DPS 展示格式", () => {
  it("统一保留两位小数", () => {
    expect(formatDps("0.25006666666666666667")).toBe("0.25");
    expect(formatDps("1.9")).toBe("1.90");
    expect(formatDps(2)).toBe("2.00");
    expect(formatDps("0.125")).toBe("0.13");
  });

  it("缺失或非法值显示占位文案", () => {
    expect(formatDps(null)).toBe("暂无");
    expect(formatDps("")).toBe("暂无");
    expect(formatDps("不是数字")).toBe("暂无");
  });
});
