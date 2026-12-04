import { Decimal } from "decimal.js";
import { calculateLedger, type LedgerEntry } from "./ledger.ts";

export interface ReceivableOpening { shares: string; openingAsOf: string | null; }
export interface DatedLedgerEntry extends LedgerEntry { occurredOn: string; }

/** Uses the recorded close-of-registration-date position; never substitutes an ex/payment date. */
export function calculateDividendEntitlement(opening: ReceivableOpening, entries: readonly DatedLedgerEntry[],
  recordDate: string | null, perShare: string, today: string,now=Date.now()) {
  const unknown = (reason: string) => ({eligibleShares:null,expectedAmount:null,reason});
  if (!recordDate) return unknown("尚无可核实的股权登记日，不能推算应收股息");
  if (recordDate > today) return unknown("尚未到股权登记日收盘，实际权益股数待确认");
  const local=new Date(now+8*3600_000);
  if(recordDate===today&&local.getUTCHours()*60+local.getUTCMinutes()<900) return unknown("登记日尚未收盘，实际权益股数待确认");
  const initial = new Decimal(opening.shares);
  if (initial.gt(0) && !opening.openingAsOf) return unknown("期初持仓日期待核实，请先设置期初收盘日期");
  if (opening.openingAsOf && recordDate < opening.openingAsOf) return unknown("登记日早于期初持仓日期，缺少当时持仓记录");
  if (opening.openingAsOf && entries.some(entry=>entry.occurredOn<=opening.openingAsOf!)) {
    return unknown("存在期初收盘日期之前的有效流水，请先核对账本");
  }
  try {
    const balance = calculateLedger({shares:opening.shares,averageCost:null},entries.filter(entry=>entry.occurredOn<=recordDate));
    const quantity = new Decimal(balance.shares);
    const dividend = new Decimal(perShare);
    if (!dividend.isFinite() || dividend.lt(0)) return unknown("每股分红金额无效，等待数据核实");
    return {eligibleShares:quantity.toFixed(4),expectedAmount:quantity.mul(dividend).toDecimalPlaces(2,Decimal.ROUND_HALF_UP).toFixed(2),reason:null};
  } catch {
    return unknown("登记日前流水无法重算，请先核对持仓与成交记录");
  }
}
