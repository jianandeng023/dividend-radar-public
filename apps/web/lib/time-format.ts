const TIME_ZONE = "Asia/Shanghai";

interface BeijingParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function toParts(value: string | null): BeijingParts | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value;
    return raw === undefined ? Number.NaN : Number(raw);
  };
  const result: BeijingParts = {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
  };
  return Object.values(result).every(Number.isFinite) ? result : null;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function clock(parts: BeijingParts): string {
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
}

/**
 * 所有时间统一按 A 股的北京时间展示，并携带日期，避免只显示 HH:MM
 * 让跨日 / 跨月的行情看起来像刚刚发生。格式化过程不读取当前时间，
 * 保证服务端渲染与客户端 hydration 结果一致。
 */
export function formatQuoteTime(value: string | null): string {
  const parts = toParts(value);
  if (!parts) return value === null ? "无行情时间" : "时间未知";
  return `${pad(parts.month)}-${pad(parts.day)} ${clock(parts)}`;
}

export function formatAlertDate(value: string): string {
  const parts = toParts(value);
  if (!parts) return "时间未知";
  return `${pad(parts.month)}-${pad(parts.day)} ${clock(parts)}`;
}

export function formatFullDateTime(value: string | null): string {
  const parts = toParts(value);
  if (!parts) return "时间未知";
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${clock(parts)}`;
}
