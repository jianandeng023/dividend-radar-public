import { Decimal } from "decimal.js";

export interface LedgerOpening { shares: string; averageCost: string | null }
export interface LedgerEntry {
  kind: "buy" | "sell" | "dividend" | "share_adjustment" | "dividend_tax"; shares: string | null; price: string | null;
  fee: string; amount: string | null;
}
export interface LedgerBalance {
  shares: string; averageCost: string | null; costValue: string | null;
  realizedPnl: string | null; receivedDividends: string;
  grossReceivedDividends: string; dividendTax: string;
  netInvestment: string | null; dilutedCost: string | null;
  sellAdjustedCost: string | null;
}

/** 不含手续费的成交金额，保留完整精度，展示时再按元舍入。 */
export function calculateTradeAmount(shares: Decimal.Value, price: Decimal.Value): Decimal {
  const quantity = new Decimal(shares);
  const unitPrice = new Decimal(price);
  if (!quantity.isFinite() || !unitPrice.isFinite() || quantity.lte(0) || unitPrice.lte(0)) {
    throw new RangeError("成交股数和价格必须大于零");
  }
  return quantity.mul(unitPrice);
}

/** Moving average cost. Unknown opening cost stays unknown until the position is fully sold. */
export function calculateLedger(opening: LedgerOpening, entries: readonly LedgerEntry[]): LedgerBalance {
  let shares = new Decimal(opening.shares);
  let cost: Decimal | null = shares.isZero() ? new Decimal(0)
    : opening.averageCost === null ? null : shares.mul(opening.averageCost);
  // 从期初余额开始累计现金净投入，清仓不重置，未知期初成本也不能凭空恢复。
  let netInvestment: Decimal | null = cost;
  // 本轮持仓的买入净投入；卖出回款调整成本，清仓重置，股息独立。
  let holdingNetInvestment: Decimal | null = cost;
  let realized: Decimal | null = new Decimal(0);
  let dividends = new Decimal(0);
  let dividendTax = new Decimal(0);
  if (!shares.isFinite() || shares.lt(0)) throw new RangeError("期初股数无效");
  for (const entry of entries) {
    const fee = new Decimal(entry.fee);
    if (!fee.isFinite() || fee.lt(0)) throw new RangeError("费用无效");
    if (entry.kind === "dividend" || entry.kind === "dividend_tax") {
      const amount = new Decimal(entry.amount ?? "0");
      if (!amount.isFinite() || amount.lte(0)) throw new RangeError("到账金额必须大于零");
      if (!fee.isZero() || entry.shares !== null || entry.price !== null) throw new RangeError("股息及补扣税不填写股数、价格或手续费");
      if (entry.kind === "dividend") {
        dividends = dividends.plus(amount);
        if (netInvestment !== null) netInvestment = netInvestment.minus(amount);
      } else {
        dividendTax = dividendTax.plus(amount);
        if (netInvestment !== null) netInvestment = netInvestment.plus(amount);
      }
      continue;
    }
    if (entry.kind === "share_adjustment") {
      const quantity = new Decimal(entry.shares ?? "0");
      if (!quantity.isFinite() || quantity.isZero() || shares.lte(0) || shares.plus(quantity).lte(0)
        || !fee.isZero() || entry.price !== null || entry.amount !== null) {
        throw new RangeError("股份调整需要非零股数，调整前后持仓均须大于零，且不产生现金收支");
      }
      shares = shares.plus(quantity);
      continue;
    }
    const quantity = new Decimal(entry.shares ?? "0");
    const tradeAmount = calculateTradeAmount(quantity, entry.price ?? "0");
    if (entry.kind === "buy") {
      if (cost !== null) cost = cost.plus(tradeAmount).plus(fee);
      if (netInvestment !== null) netInvestment = netInvestment.plus(tradeAmount).plus(fee);
      if (holdingNetInvestment !== null) holdingNetInvestment = holdingNetInvestment.plus(tradeAmount).plus(fee);
      shares = shares.plus(quantity);
    } else {
      if (quantity.gt(shares)) throw new RangeError("卖出股数超过当时持仓，请检查日期及先前记录");
      const removedCost = cost === null ? null : cost.mul(quantity).div(shares);
      realized = realized === null || removedCost === null ? null : realized.plus(tradeAmount.minus(fee).minus(removedCost));
      if (netInvestment !== null) netInvestment = netInvestment.minus(tradeAmount).plus(fee);
      if (holdingNetInvestment !== null) holdingNetInvestment = holdingNetInvestment.minus(tradeAmount).plus(fee);
      shares = shares.minus(quantity);
      cost = shares.isZero() ? new Decimal(0) : cost === null || removedCost === null ? null : cost.minus(removedCost);
      if (shares.isZero()) holdingNetInvestment = new Decimal(0);
    }
  }
  if (shares.gte("10000000000000000") || (cost !== null && (cost.gte("1000000000000000000") || (shares.gt(0) && cost.div(shares).gte("1000000000000"))))) throw new RangeError("持仓金额超出范围");
  return {
    shares: shares.toFixed(4), averageCost: shares.isZero() ? null : cost?.div(shares).toFixed(8) ?? null,
    costValue: cost?.toFixed(8) ?? null, realizedPnl: realized?.toFixed(2) ?? null,
    grossReceivedDividends: dividends.toFixed(2), dividendTax: dividendTax.toFixed(2), receivedDividends: dividends.minus(dividendTax).toFixed(2),
    netInvestment: netInvestment?.toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8) ?? null,
    dilutedCost: shares.isZero() ? null : netInvestment?.div(shares).toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8) ?? null,
    sellAdjustedCost: shares.isZero() ? null : holdingNetInvestment?.div(shares).toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8) ?? null,
  };
}
