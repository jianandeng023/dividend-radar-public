import { Decimal } from "decimal.js";

import type { DecimalInput } from "./dividend.ts";

export interface DividendEvent {
  symbol: string;
  perShare: DecimalInput;
  exDividendDate: string;
  source: "eastmoney";
  recordDate?: string | null;
  paymentDate?: string | null;
  paymentDateSourceUrl?: string | null;
  sourceUrl?: string;
}

export interface TrailingDps {
  value: Decimal;
  periodStart: string;
  periodEnd: string;
  eventCount: number;
}

export interface HistoricalAverageDps {
  value: Decimal;
  startYear: number;
  endYear: number;
  yearCount: number;
  annualTotals: Readonly<Record<number, string>>;
}

export class DividendAmountConflictError extends Error {
  constructor(exDividendDates: readonly string[]) {
    super(`同一除息日每股分红金额冲突（${exDividendDates.join("、")}）`);
    this.name = "DividendAmountConflictError";
  }
}

function calendarDate(value: string): Date {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);

  if (!match) {
    throw new RangeError(`invalid ex-dividend date: ${value}`);
  }

  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));

  if (
    date.getUTCFullYear() !== Number(match[1])
    || date.getUTCMonth() !== Number(match[2]) - 1
    || date.getUTCDate() !== Number(match[3])
  ) {
    throw new RangeError(`invalid ex-dividend date: ${value}`);
  }

  return date;
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function uniqueDividendAmounts(events: readonly DividendEvent[], contains: (date: Date) => boolean) {
  const amounts = new Map<string, { date: Date; perShare: Decimal }>();
  const conflictDates = new Set<string>();
  for (const event of events) {
    const date = calendarDate(event.exDividendDate);
    if (!contains(date)) continue;
    const perShare = new Decimal(event.perShare);
    if (!perShare.isFinite() || perShare.lte(0)) {
      throw new RangeError(`invalid dividend per share: ${event.perShare}`);
    }
    const day = dateKey(date);
    const key = `${event.symbol}:${day}`;
    const first = amounts.get(key);
    if (!first) amounts.set(key, { date, perShare });
    else if (!first.perShare.eq(perShare)) conflictDates.add(day);
  }
  if (conflictDates.size) throw new DividendAmountConflictError([...conflictDates].sort());
  return [...amounts.values()];
}

function trailingStart(asOf: Date): Date {
  const start = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()));
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  return start;
}

export function calculateTrailingDps(
  events: readonly DividendEvent[],
  asOf = new Date(),
): TrailingDps | null {
  if (Number.isNaN(asOf.getTime())) {
    throw new RangeError("asOf must be a valid date");
  }

  const periodStart = trailingStart(asOf);
  const periodEnd = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()));
  const amounts = uniqueDividendAmounts(events, (date) => date >= periodStart && date <= periodEnd);
  if (!amounts.length) return null;

  return {
    value: amounts.reduce((sum, { perShare }) => sum.plus(perShare), new Decimal(0)),
    periodStart: dateKey(periodStart),
    periodEnd: dateKey(periodEnd),
    eventCount: amounts.length,
  };
}

function historicalDividendTotals(events: readonly DividendEvent[], asOf: Date, yearCount: number) {
  if (Number.isNaN(asOf.getTime())) {
    throw new RangeError("asOf must be a valid date");
  }
  if (!Number.isInteger(yearCount) || yearCount <= 0) {
    throw new RangeError("yearCount must be a positive integer");
  }

  const endYear = asOf.getUTCFullYear() - 1;
  const startYear = endYear - yearCount + 1;
  const annualTotals = new Map<number, Decimal>();
  const amounts = uniqueDividendAmounts(events, (date) => {
    const year = date.getUTCFullYear();
    return year >= startYear && year <= endYear;
  });
  for (const { date, perShare } of amounts) {
    const year = date.getUTCFullYear();
    annualTotals.set(year, (annualTotals.get(year) ?? new Decimal(0)).plus(perShare));
  }
  return { startYear, endYear, annualTotals };
}

function completeHistoricalAverage({ startYear, endYear, annualTotals }: ReturnType<typeof historicalDividendTotals>): HistoricalAverageDps | null {
  const yearCount = endYear - startYear + 1;
  if (annualTotals.size !== yearCount) return null;
  const total = [...annualTotals.values()].reduce((sum, annualTotal) => sum.plus(annualTotal), new Decimal(0));

  return {
    value: total.div(yearCount),
    startYear,
    endYear,
    yearCount,
    annualTotals: Object.fromEntries([...annualTotals].map(([year, totalForYear]) => [year, totalForYear.toString()])),
  };
}

export function calculateHistoricalAverageDps(
  events: readonly DividendEvent[],
  asOf = new Date(),
  yearCount = 3,
): HistoricalAverageDps | null {
  return completeHistoricalAverage(historicalDividendTotals(events, asOf, yearCount));
}

export type AutomaticDpsBasis = "three_year_average" | "available_year_average" | "trailing_12m";

export interface AutomaticDps {
  trailing: TrailingDps | null;
  historical: HistoricalAverageDps | null;
  sustainable: Decimal;
  basis: AutomaticDpsBasis;
  note: string;
  years: number[];
  missingYears: number[];
}

/** A 股每股派息以分为单位，自动 DPS 统一量化到两位小数，避免长尾小数进入计算、写库与展示。 */
export const DPS_DECIMAL_PLACES = 2;

export function roundDps(value: Decimal): Decimal {
  return value.toDecimalPlaces(DPS_DECIMAL_PLACES, Decimal.ROUND_HALF_UP);
}

function usableEvents(events: readonly DividendEvent[]): DividendEvent[] {
  return events.filter((event) => {
    try {
      calendarDate(event.exDividendDate);
      const perShare = new Decimal(event.perShare);
      return perShare.isFinite() && perShare.gt(0);
    } catch {
      return false;
    }
  });
}

/** 按最新披露数据自动确定用于股息率与提醒计算的可持续 DPS。 */
export function resolveAutomaticDps(
  events: readonly DividendEvent[],
  asOf = new Date(),
  yearCount = 3,
): AutomaticDps | null {
  const usable = usableEvents(events);
  const trailing = calculateTrailingDps(usable, asOf);
  const totals = historicalDividendTotals(usable, asOf, yearCount);
  const historical = completeHistoricalAverage(totals);

  if (historical) {
    return {
      trailing,
      historical,
      sustainable: roundDps(historical.value),
      basis: "three_year_average",
      note: `最近${yearCount}个完整年度分红平均值（税前，按除息年度统计；历史估算不代表未来承诺）`,
      years: Array.from({ length: yearCount }, (_, index) => historical.startYear + index),
      missingYears: [],
    };
  }

  const { startYear, annualTotals } = totals;
  const available = [...annualTotals.entries()].sort(([left], [right]) => left - right);

  if (available.length) {
    const total = available.reduce((sum, [, value]) => sum.plus(value), new Decimal(0));
    return {
      trailing,
      historical: null,
      sustainable: roundDps(total.div(available.length)),
      basis: "available_year_average",
      note: `最近${available.length}个有分红记录年度平均值（税前）；其余年度缺少记录，不能判断为零分红。仅供历史估算，可能高于全年度均值。`,
      years: available.map(([year]) => year),
      missingYears: Array.from({ length: yearCount }, (_, index) => startYear + index).filter((year) => !annualTotals.has(year)),
    };
  }

  if (trailing) {
    return {
      trailing,
      historical: null,
      sustainable: roundDps(trailing.value),
      basis: "trailing_12m",
      note: "近12个月实际分红（税前，历史年度记录不足；缺少记录不等于零分红，非未来承诺）",
      years: [],
      missingYears: Array.from({ length: yearCount }, (_, index) => startYear + index),
    };
  }

  return null;
}
