import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import {
  resolvePlannedPrice,
  resolvePlannedPriceFromYield,
  resolveYieldFromPrice,
  resolveYieldPercentFromPrice,
} from "./buy-level-price";

describe("resolvePlannedPrice", () => {
  it("按 5% 目标股息率反算计划买入价位", () => {
    expect(resolvePlannedPrice("1.90", "5")).toEqual({ value: "38.00", hint: "" });
  });

  it("自动 DPS 更新后价位同步重算", () => {
    expect(resolvePlannedPrice("2.02", "5").value).toBe("40.40");
  });

  it("支持小数股息率并按 half-up 保留两位", () => {
    expect(resolvePlannedPrice("0.25", "4.5").value).toBe("5.56");
  });

  it("未填股息率时返回提示而不抛错", () => {
    expect(resolvePlannedPrice("1.90", "")).toEqual({
      value: null,
      hint: "填入目标股息率后自动计算",
    });
  });

  it("缺少自动 DPS 时返回提示", () => {
    expect(resolvePlannedPrice(null, "5")).toEqual({
      value: null,
      hint: "等待自动分红数据生成后计算",
    });
  });

  it("拒绝零、负数与非数字股息率", () => {
    expect(resolvePlannedPrice("1.90", "0").value).toBeNull();
    expect(resolvePlannedPrice("1.90", "-3").value).toBeNull();
    expect(resolvePlannedPrice("1.90", "abc").value).toBeNull();
    expect(resolvePlannedPrice("0", "5").value).toBeNull();
  });
});

describe("resolvePlannedPriceFromYield", () => {
  it("档位列表使用小数形式 targetYield 反算", () => {
    expect(resolvePlannedPriceFromYield("1.90", "0.05").value).toBe("38.00");
    expect(resolvePlannedPriceFromYield("1.90", "0.055").value).toBe("34.55");
  });
});

describe("resolveYieldPercentFromPrice", () => {
  it("把用户修改后的价格反算成目标股息率百分数", () => {
    expect(resolveYieldPercentFromPrice("1.90", "38").value).toBe("5.00");
    expect(resolveYieldPercentFromPrice("1.90", "36").value).toBe("5.28");
    expect(resolveYieldPercentFromPrice("4.52", "95").value).toBe("4.76");
  });

  it("参考价原封不动保存时股息率保持不变", () => {
    const reference = resolvePlannedPrice("1.90", "5").value ?? "";
    expect(reference).toBe("38.00");
    expect(resolveYieldPercentFromPrice("1.90", reference).value).toBe("5.00");
  });

  it("参考价按两位百分数的提醒阈值重新计算", () => {
    const percent = resolveYieldPercentFromPrice("1.90", "36").value ?? "";
    expect(resolvePlannedPrice("1.90", percent).value).toBe("35.98");
  });

  it("缺 DPS / 空 / 零 / 非法价格返回提示而不抛错", () => {
    expect(resolveYieldPercentFromPrice(null, "36").value).toBeNull();
    expect(resolveYieldPercentFromPrice("1.90", "").value).toBeNull();
    expect(resolveYieldPercentFromPrice("1.90", "0").value).toBeNull();
    expect(resolveYieldPercentFromPrice("1.90", "abc").value).toBeNull();
    expect(resolveYieldPercentFromPrice("0", "36").value).toBeNull();
  });
});

describe("resolveYieldFromPrice", () => {
  it("保存两位百分数对应的小数形式股息率", () => {
    expect(resolveYieldFromPrice("1.90", "38").value).toBe("0.0500");
    expect(resolveYieldFromPrice("1.90", "36").value).toBe("0.0528");
  });

  it("非整除价格不会产生超过 8 位的小数", () => {
    // 回归：42.22 曾因「百分数再除 100」变成 0.0450023685（10 位）而保存失败。
    expect(resolveYieldFromPrice("1.90", "42.22").value).toBe("0.0450");
    expect(resolveYieldFromPrice("1.90", "42.5").value).toBe("0.0447");
  });

  it("显示与保存保持一致，覆盖向上、向下及恰好半分位舍入", () => {
    for (const [dps, price, expected] of [
      ["4.52", "95", "4.76"],
      ["1.90", "42.5", "4.47"],
      ["2.01", "40", "5.03"],
      ["2.01", "40.01", "5.02"],
      ["0.01", "200", "0.01"],
    ]) {
      const value = resolveYieldFromPrice(dps, price).value;
      expect(value).not.toBeNull();
      expect(new Decimal(value as string).decimalPlaces()).toBeLessThanOrEqual(4);
      expect(new Decimal(value as string).mul(100).toFixed(2)).toBe(expected);
      expect(resolveYieldPercentFromPrice(dps, price).value).toBe(expected);
    }
  });

  it("由 4.5% 生成的参考价反算后仍还原成同一执行价", () => {
    const reference = resolvePlannedPrice("1.90", "4.5").value ?? "";
    expect(reference).toBe("42.22");
    const yieldValue = resolveYieldFromPrice("1.90", reference).value ?? "";
    expect(resolvePlannedPriceFromYield("1.90", yieldValue).value).toBe("42.22");
  });

  it("反算股息率舍入为零时不可保存", () => {
    expect(resolveYieldFromPrice("0.01", "200.01").value).toBeNull();
    expect(resolveYieldPercentFromPrice("0.01", "200.01").value).toBeNull();
  });

  it("缺 DPS / 空 / 零 / 非法价格返回提示而不抛错", () => {
    expect(resolveYieldFromPrice(null, "36").value).toBeNull();
    expect(resolveYieldFromPrice("1.90", "").value).toBeNull();
    expect(resolveYieldFromPrice("1.90", "0").value).toBeNull();
    expect(resolveYieldFromPrice("1.90", "abc").value).toBeNull();
    expect(resolveYieldFromPrice("0", "36").value).toBeNull();
  });
});
