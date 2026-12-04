/** Versioned SH/SZ A-share calendar. Government make-up workdays do not open exchanges. */
export const TRADING_CALENDAR_COVERAGE = {
  years: [2025, 2026],
  verifiedThrough: "2026-12-31",
  checkedAt: "2026-11-16",
  sources: [
    { year: 2025, exchange: "SH", title: "上交所 2025 年休市安排", url: "https://www.sse.com.cn/disclosure/announcement/general/c/c_20241223_10767108.shtml" },
    { year: 2025, exchange: "SZ", title: "深交所 2025 年休市安排", url: "https://www.szse.cn/disclosure/notice/t20241223_611283.html" },
    { year: 2026, exchange: "SH", title: "上交所 2026 年休市安排", url: "https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml" },
    { year: 2026, exchange: "SZ", title: "深交所 2026 年休市安排", url: "https://www.szse.cn/disclosure/notice/t20251222_618087.html" },
  ],
} as const;

// Inclusive ranges transcribed from the annual exchange notices above.
const closures: Record<number, readonly (readonly [string, string, string])[]> = {
  2025: [
    ["01-01", "01-01", "元旦"], ["01-28", "02-04", "春节"], ["04-04", "04-06", "清明节"],
    ["05-01", "05-05", "劳动节"], ["05-31", "06-02", "端午节"], ["10-01", "10-08", "国庆节、中秋节"],
  ],
  2026: [
    ["01-01", "01-03", "元旦"], ["02-15", "02-23", "春节"], ["04-04", "04-06", "清明节"],
    ["05-01", "05-05", "劳动节"], ["06-19", "06-21", "端午节"], ["09-25", "09-27", "中秋节"],
    ["10-01", "10-07", "国庆节"],
  ],
};
export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
export type MarketSessionState = "trading" | "lunch_break" | "pre_open" | "closed" | "weekend" | "holiday" | "calendar_unknown";

function dayInfo(date: string): { trading: boolean | null; holiday: string | null } {
  const year = Number(date.slice(0, 4));
  const days = closures[year];
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!days || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return { trading: null, holiday: null };
  const holiday = days.find(([start, end]) => date >= `${year}-${start}` && date <= `${year}-${end}`)?.[2] ?? null;
  return { trading: !holiday && ![0, 6].includes(parsed.getUTCDay()), holiday };
}

export function isTradingDate(date: string): boolean | null { return dayInfo(date).trading; }

/** No network dependency. An unsupported year is explicit and cannot generate signals. */
export function getMarketSession(now = Date.now()) {
  const local = new Date(now + BEIJING_OFFSET_MS);
  const valid = Number.isFinite(local.getTime());
  const date = valid ? local.toISOString().slice(0, 10) : "";
  const info = dayInfo(date);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  let state: MarketSessionState;
  let label: string;
  if (info.trading === null) { state = "calendar_unknown"; label = "交易日历待更新，暂停新提醒"; }
  else if (info.holiday) { state = "holiday"; label = `${info.holiday}休市`; }
  else if (!info.trading) { state = "weekend"; label = "周末休市"; }
  else if (minute < 570) { state = "pre_open"; label = "盘前等待开市"; }
  else if (minute <= 690 || (minute >= 780 && minute <= 900)) { state = "trading"; label = "交易时段"; }
  else if (minute < 780) { state = "lunch_break"; label = "午间休市"; }
  else { state = "closed"; label = "今日已收盘"; }
  return { state, label, date, calendarYear: valid ? local.getUTCFullYear() : null, isTradingDay: info.trading, coverage: TRADING_CALENDAR_COVERAGE };
}

/** Latest completed/current quote session expected from a data source, in UTC. */
export function expectedQuoteTime(now: number): number | null {
  const session = getMarketSession(now);
  if (session.state === "calendar_unknown") return null;
  if (session.state === "trading") return now;
  const today = Date.parse(`${session.date}T00:00:00+08:00`);
  if (session.state === "lunch_break") return today + 690 * 60_000;
  if (session.state === "closed") return today + 900 * 60_000;
  for (let day = 1; day <= 20; day++) {
    const previous = new Date(today - day * 86400_000 + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    if (isTradingDate(previous) === true) return today - day * 86400_000 + 900 * 60_000;
    if (isTradingDate(previous) === null) return null;
  }
  return null;
}
