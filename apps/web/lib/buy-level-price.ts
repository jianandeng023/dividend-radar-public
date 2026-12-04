import { Decimal } from "decimal.js";
import { calculateTargetPrice } from "@dividend-radar/core/dividend";

/**
 * 买入档位以「目标股息率」为锚点：股息率生成计划买入价格的参考值，
 * 用户可以在价格框里覆盖修改，修改值再反算回目标股息率。
 * 复用 core 的 calculateTargetPrice，保证弹窗、看板与监控使用同一口径。
 */
export interface ResolvedValue {
  value: string | null;
  hint: string;
}

function unavailable(hint: string): ResolvedValue {
  return { value: null, hint };
}

/** targetYield 为小数形式，例如 0.05 表示 5%。 */
export function resolvePlannedPriceFromYield(
  sustainableDps: string | null,
  targetYield: string,
): ResolvedValue {
  if (!sustainableDps || !sustainableDps.trim()) {
    return unavailable("等待自动分红数据生成后计算");
  }
  if (!targetYield || !targetYield.trim()) {
    return unavailable("填入目标股息率后自动计算");
  }

  let dps: Decimal;
  let yieldValue: Decimal;
  try {
    dps = new Decimal(sustainableDps.trim());
    yieldValue = new Decimal(targetYield.trim());
  } catch {
    return unavailable("目标股息率或自动 DPS 无效");
  }

  if (!dps.isFinite() || dps.lte(0)) {
    return unavailable("当前自动 DPS 无效，暂无法计算");
  }
  if (!yieldValue.isFinite() || yieldValue.lte(0)) {
    return unavailable("目标股息率需大于 0");
  }

  return {
    value: calculateTargetPrice(dps, yieldValue).toFixed(2, Decimal.ROUND_HALF_UP),
    hint: "",
  };
}

/** targetYieldPercent 为表单里的百分数，例如 5 表示 5%。 */
export function resolvePlannedPrice(
  sustainableDps: string | null,
  targetYieldPercent: string,
): ResolvedValue {
  const raw = targetYieldPercent.trim();
  if (!raw) return unavailable("填入目标股息率后自动计算");

  let percent: Decimal;
  try {
    percent = new Decimal(raw);
  } catch {
    return unavailable("目标股息率无效");
  }
  if (!percent.isFinite() || percent.lte(0)) {
    return unavailable("目标股息率需大于 0");
  }

  return resolvePlannedPriceFromYield(sustainableDps, percent.div(100).toString());
}

/**
 * 把用户确认 / 修改过的买入价格反算成表单里的目标股息率百分数。
 * 例如 DPS 1.90、价格 36 → 5.28（%），按 ROUND_HALF_UP 保留两位。
 * 保存请用 resolveYieldFromPrice，与展示使用同一量化结果。
 */
export function resolveYieldPercentFromPrice(
  sustainableDps: string | null,
  price: string,
): ResolvedValue {
  const resolved = resolveYieldRatio(sustainableDps, price);
  if (resolved.value === null) return { value: null, hint: resolved.hint };

  return {
    value: resolved.value.mul(100).toFixed(2),
    hint: "",
  };
}

/**
 * 把用户确认 / 修改过的买入价格反算成目标股息率的小数形式。
 * 例如 DPS 1.90、价格 36 → 0.0528，对应表单中的 5.28%。
 * 比值保留四位即百分数保留两位，也符合后端最多八位小数的校验。
 */
export function resolveYieldFromPrice(
  sustainableDps: string | null,
  price: string,
): ResolvedValue {
  const resolved = resolveYieldRatio(sustainableDps, price);
  if (resolved.value === null) return { value: null, hint: resolved.hint };

  return {
    value: resolved.value.toFixed(4),
    hint: "",
  };
}

/**
 * 反算价格对应的股息率比值并按 ROUND_HALF_UP 量化到四位，
 * 供百分数展示与小数形式保存共用，避免展示值与实际提醒阈值不一致。
 */
function resolveYieldRatio(
  sustainableDps: string | null,
  price: string,
): { value: Decimal | null; hint: string } {
  if (!sustainableDps || !sustainableDps.trim()) {
    return { value: null, hint: "等待自动分红数据生成后换算" };
  }
  const raw = price.trim();
  if (!raw) return { value: null, hint: "填入目标股息率后自动生成参考价" };

  let dps: Decimal;
  let priceValue: Decimal;
  try {
    dps = new Decimal(sustainableDps.trim());
    priceValue = new Decimal(raw);
  } catch {
    return { value: null, hint: "买入价格无效" };
  }

  if (!dps.isFinite() || dps.lte(0)) {
    return { value: null, hint: "当前自动 DPS 无效，暂无法换算" };
  }
  if (!priceValue.isFinite() || priceValue.lte(0)) {
    return { value: null, hint: "买入价格需大于 0" };
  }

  const value = dps.div(priceValue).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  if (value.isZero()) {
    return { value: null, hint: "参考买入价过高，反算股息率保留两位后为 0.00%" };
  }
  return { value, hint: "" };
}
