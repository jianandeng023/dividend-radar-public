import { normalizeSymbol } from "./quote.ts";

/**
 * Chart period selectable in the UI. Daily/weekly/monthly are standard OHLCV
 * candles; "intraday" is the current trading session rendered as a minute
 * timeline with the exchange-provided average price.
 */
export type KlinePeriod = "intraday" | "day" | "week" | "month";

export interface KlineBar {
  /** Exchange-local session date in YYYY-MM-DD form for daily+ periods. */
  date: string;
  /** Exchange-local minute HH:MM for intraday points, otherwise null. */
  time: string | null;
  /** Epoch milliseconds at 00:00:00 UTC+8 (daily+) or minute precision. */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Trading volume measured in lots (shou, 100 shares), matching Tencent. */
  volume: number;
  /** Turnover in CNY; null when the source omits it (Tencent period klines). */
  turnover: number | null;
  /** Intraday volume-weighted average price, otherwise null. */
  averagePrice: number | null;
}

export interface IntradayKline {
  kind: "intraday";
  symbol: string;
  /** Trading day rendered on the chart, YYYY-MM-DD at UTC+8. */
  tradingDay: string;
  previousClose: number;
  bars: KlineBar[];
}

export interface PeriodKline {
  kind: "period";
  symbol: string;
  period: Exclude<KlinePeriod, "intraday">;
  bars: KlineBar[];
}

export type KlineData = IntradayKline | PeriodKline;

export interface KlineProvider {
  getKline(symbol: string, period: KlinePeriod, limit?: number): Promise<KlineData>;
}

export type KlineFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export type KlineSource = "tencent" | "eastmoney";

export class KlineProviderError extends Error {
  readonly provider: KlineSource | "fallback";

  constructor(provider: KlineSource | "fallback", message: string, options?: ErrorOptions) {
    super(`${provider}: ${message}`, options);
    this.name = "KlineProviderError";
    this.provider = provider;
  }
}

const DEFAULT_PERIOD_LIMIT = 320;
const REQUEST_TIMEOUT_MS = 8000;
const TENCENT_HEADERS = { Referer: "https://gu.qq.com/" };
const EASTMONEY_HEADERS = { Referer: "https://quote.eastmoney.com/" };
function isInTradingSession(minuteOfDay: number): boolean {
  return (
    (minuteOfDay >= 9 * 60 + 30 && minuteOfDay <= 11 * 60 + 30)
    || (minuteOfDay >= 13 * 60 && minuteOfDay <= 15 * 60)
  );
}
function toMarketCode(symbol: string): { marketSymbol: string; canonicalSymbol: string; code: string; exchange: "sh" | "sz" } {
  const normalized = normalizeSymbol(symbol);
  const match = normalized.marketSymbol.match(/^(sh|sz)(\d{6})$/)!;

  return {
    marketSymbol: normalized.marketSymbol,
    canonicalSymbol: normalized.canonicalSymbol,
    exchange: match[1] as "sh" | "sz",
    code: match[2],
  };
}

function assertFinitePositive(value: number, fieldName: string, provider: KlineSource): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new KlineProviderError(provider, `invalid ${fieldName}: ${value}`);
  }
}

function assertNonNegative(value: number, fieldName: string, provider: KlineSource): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new KlineProviderError(provider, `invalid ${fieldName}: ${value}`);
  }
}

/**
 * Forward-adjusted (qfq) prices for long-history, high-dividend stocks can
 * become zero or negative in early years because cumulative dividends are
 * subtracted backwards. Such bars are mathematically valid adjustment
 * artifacts but cannot be plotted on a price chart, so they are dropped.
 * A non-finite OHLC still indicates a corrupt feed and must fail loudly.
 */
function isPlottablePositivePrice(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function hasPlottablePositiveOhlc(open: number, close: number, high: number, low: number): boolean {
  return [open, close, high, low].every(isPlottablePositivePrice);
}

function dayTimestamp(date: string): number {
  return Date.parse(`${date}T00:00:00+08:00`);
}

function minuteTimestamp(date: string, hhmm: string): number {
  const hours = hhmm.slice(0, 2);
  const minutes = hhmm.slice(2, 4);

  return Date.parse(`${date}T${hours}:${minutes}:00+08:00`);
}

function formatMinuteLabel(hhmm: string): string {
  return `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;
}

// Tencent returns compact dates ("20261030") while Eastmoney uses ISO dates
// ("2026-10-30"); normalize both to the dashed form used by timestamps and the UI.
function normalizeTradingDay(raw: string): string | null {
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;

  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

class FatalRequestError extends Error {
  constructor(message: string, public readonly fatal: boolean) {
    super(message);
  }
}

async function fetchJson(fetcher: KlineFetcher, url: string, provider: KlineSource, headers?: HeadersInit): Promise<unknown> {
  // Free chart feeds intermittently close keep-alive connections; one retry covers transient failures.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetcher(url, { signal: controller.signal, headers });

      if (!response.ok) {
        // 4xx responses are deterministic; retrying only masks configuration errors.
        if (response.status < 500) {
          throw new FatalRequestError(`HTTP ${response.status}`, true);
        }
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      const isLastAttempt = attempt === 1;
      if (error instanceof FatalRequestError && error.fatal) {
        throw new KlineProviderError(provider, error.message, { cause: error });
      }
      if (isLastAttempt) {
        throw new KlineProviderError(provider, "request failed", { cause: error });
      }
    } finally {
      clearTimeout(timeout);
    }

    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  throw new KlineProviderError(provider, "request failed");
}

interface TencentCandleRow {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
}

function parseTencentCandleRows(value: unknown, provider: KlineSource): TencentCandleRow[] {
  if (typeof value !== "string") {
    throw new KlineProviderError(provider, "invalid kline payload");
  }

  const rows: TencentCandleRow[] = [];

  for (const row of value.split(";")) {
    if (row.trim().length === 0) continue;

    const fields = row.split(",");
    const date = fields[0];
    const open = Number(fields[1]);
    const close = Number(fields[2]);
    const high = Number(fields[3]);
    const low = Number(fields[4]);
    const volume = Number(fields[5]);

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new KlineProviderError(provider, `invalid date: ${date}`);
    }

    if (![open, close, high, low].every(Number.isFinite)) {
      throw new KlineProviderError(provider, `non-finite OHLC on ${date}`);
    }
    assertNonNegative(volume, "volume", provider);

    // Skip non-positive qfq adjustment artifacts; still reject corrupt ranges.
    if (!hasPlottablePositiveOhlc(open, close, high, low)) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close)) {
      throw new KlineProviderError(provider, "OHLC range is inconsistent");
    }

    rows.push({ date, open, close, high, low, volume });
  }

  return rows;
}

function toPeriodBars(rows: TencentCandleRow[]): KlineBar[] {
  return rows.map((row) => ({
    date: row.date,
    time: null,
    timestamp: dayTimestamp(row.date),
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    turnover: null,
    averagePrice: null,
  }));
}

interface TencentIntradayNode {
  data?: {
    data?: unknown;
    date?: unknown;
  };
  qt?: Record<string, unknown>;
}

function getTencentNode(value: unknown, marketSymbol: string, provider: KlineSource): TencentIntradayNode {
  if (typeof value !== "object" || value === null) {
    throw new KlineProviderError(provider, "invalid response envelope");
  }

  const envelope = value as { code?: unknown; data?: Record<string, unknown> };

  if (envelope.code !== 0) {
    throw new KlineProviderError(provider, `unexpected code: ${String(envelope.code)}`);
  }

  const node = envelope.data?.[marketSymbol];

  if (typeof node !== "object" || node === null) {
    throw new KlineProviderError(provider, `response missing ${marketSymbol}`);
  }

  return node as TencentIntradayNode;
}

function parseTencentIntraday(value: unknown, marketSymbol: string, canonicalSymbol: string): IntradayKline {
  const provider: KlineSource = "tencent";
  const node = getTencentNode(value, marketSymbol, provider);
  const rawTradingDay = node.data?.date;
  const tradingDay = typeof rawTradingDay === "string" ? normalizeTradingDay(rawTradingDay) : null;

  if (!tradingDay) {
    throw new KlineProviderError(provider, `invalid trading day: ${String(rawTradingDay)}`);
  }

  const quote = node.qt?.[marketSymbol];
  const previousClose = Array.isArray(quote) ? Number(quote[4]) : Number.NaN;
  assertFinitePositive(previousClose, "previousClose", provider);

  if (!Array.isArray(node.data?.data)) {
    throw new KlineProviderError(provider, "missing intraday series");
  }

  let cumulativeVolume = 0;
  let cumulativeTurnover = 0;
  const bars: KlineBar[] = [];

  for (const entry of node.data!.data as unknown[]) {
    if (typeof entry !== "string") {
      throw new KlineProviderError(provider, "invalid intraday point");
    }

    const [hhmm, priceText, cumulativeVolumeText, cumulativeTurnoverText] = entry.split(" ");

    if (!/^\d{4}$/.test(hhmm ?? "")) {
      throw new KlineProviderError(provider, `invalid intraday time: ${hhmm}`);
    }

    const minuteOfDay = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));

    // Keep the two continuous-auction sessions 09:30-11:30 and 13:00-15:00;
    // the feed also appends post-close stamps (15:06+) that must be ignored.
    if (!isInTradingSession(minuteOfDay)) {
      continue;
    }

    const price = Number(priceText);
    const nextCumulativeVolume = Number(cumulativeVolumeText);
    const nextCumulativeTurnover = Number(cumulativeTurnoverText);

    assertFinitePositive(price, "intraday price", provider);
    assertNonNegative(nextCumulativeVolume, "cumulative volume", provider);
    assertNonNegative(nextCumulativeTurnover, "cumulative turnover", provider);

    // The 13:00 snapshot repeats the 11:30 cumulative values, so its per-minute volume is zero.
    const minuteVolume = Math.max(0, nextCumulativeVolume - cumulativeVolume);
    const minuteTurnover = Math.max(0, nextCumulativeTurnover - cumulativeTurnover);
    cumulativeVolume = nextCumulativeVolume;
    cumulativeTurnover = nextCumulativeTurnover;

    // Tencent reports cumulative volume in lots and cumulative turnover in CNY.
    // Average price = turnover / shares, where shares = lots * 100.
    const averagePrice = cumulativeVolume > 0 ? cumulativeTurnover / (cumulativeVolume * 100) : price;

    if (!Number.isFinite(averagePrice) || averagePrice <= 0) {
      throw new KlineProviderError(provider, "invalid computed average price");
    }

    bars.push({
      date: tradingDay,
      time: formatMinuteLabel(hhmm),
      timestamp: minuteTimestamp(tradingDay, hhmm),
      open: price,
      high: price,
      low: price,
      close: price,
      volume: minuteVolume,
      turnover: minuteTurnover,
      averagePrice,
    });
  }

  if (bars.length === 0) {
    throw new KlineProviderError(provider, "intraday series is empty");
  }

  return { kind: "intraday", symbol: canonicalSymbol, tradingDay, previousClose, bars };
}

/**
 * Tencent chart feed. CORS allows direct browser calls; the response is UTF-8
 * JSON. Daily candles are forward-adjusted (qfq); volume is reported in lots.
 */
export class TencentKlineProvider implements KlineProvider {
  private readonly fetcher: KlineFetcher;

  constructor(fetcher: KlineFetcher = fetch) {
    this.fetcher = fetcher;
  }

  async getKline(symbol: string, period: KlinePeriod, limit: number = DEFAULT_PERIOD_LIMIT): Promise<KlineData> {
    const { marketSymbol, canonicalSymbol } = toMarketCode(symbol);
    const provider: KlineSource = "tencent";

    if (period === "intraday") {
      const url = `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${marketSymbol}`;
      const payload = await fetchJson(this.fetcher, url, provider, TENCENT_HEADERS);

      return parseTencentIntraday(payload, marketSymbol, canonicalSymbol);
    }

    const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${marketSymbol},${period},,,${limit},qfq`;
    const payload = await fetchJson(this.fetcher, url, provider, TENCENT_HEADERS);
    const node = getTencentNode(payload, marketSymbol, provider);
    const container = node as unknown as Record<string, unknown>;
    const raw = container[period] ?? container[`qfq${period}`];

    if (!Array.isArray(raw)) {
      throw new KlineProviderError(provider, `missing ${period} series`);
    }

    const rows = parseTencentCandleRows(
      raw.map((cell) => (Array.isArray(cell) ? (cell.slice(0, 6) as unknown[]).join(",") : cell)).join(";"),
      provider,
    );

    if (rows.length === 0) {
      throw new KlineProviderError(provider, `${period} series is empty`);
    }

    return { kind: "period", symbol: canonicalSymbol, period, bars: toPeriodBars(rows) };
  }
}

interface EastmoneyKlineResponse {
  data?: {
    preClose?: unknown;
    klines?: unknown;
    trends?: unknown;
  };
}

function eastmoneyPeriodParameter(period: Exclude<KlinePeriod, "intraday">): string {
  switch (period) {
    case "day":
      return "101";
    case "week":
      return "102";
    case "month":
      return "103";
  }
}

function parseEastmoneyKlines(
  value: unknown,
  provider: KlineSource,
  canonicalSymbol: string,
  period: Exclude<KlinePeriod, "intraday">,
): PeriodKline {
  const envelope = value as EastmoneyKlineResponse;
  const klines = envelope.data?.klines;

  if (!Array.isArray(klines)) {
    throw new KlineProviderError(provider, "missing klines series");
  }

  const bars: KlineBar[] = [];

  for (const entry of klines) {
    if (typeof entry !== "string") {
      throw new KlineProviderError(provider, "invalid kline row");
    }

    const [date, openText, closeText, highText, lowText, volumeInSharesText, turnoverText] = entry.split(",");
    const open = Number(openText);
    const close = Number(closeText);
    const high = Number(highText);
    const low = Number(lowText);
    // Eastmoney volume is in shares; normalize to lots for chart consistency.
    const volume = Number(volumeInSharesText) / 100;
    const turnover = Number(turnoverText);

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new KlineProviderError(provider, `invalid date: ${date}`);
    }

    if (![open, close, high, low].every(Number.isFinite)) {
      throw new KlineProviderError(provider, `non-finite OHLC on ${date}`);
    }
    assertNonNegative(volume, "volume", provider);
    assertNonNegative(turnover, "turnover", provider);

    // Skip non-positive qfq adjustment artifacts; still reject corrupt ranges.
    if (!hasPlottablePositiveOhlc(open, close, high, low)) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close)) {
      throw new KlineProviderError(provider, "OHLC range is inconsistent");
    }

    bars.push({
      date,
      time: null,
      timestamp: dayTimestamp(date),
      open,
      high,
      low,
      close,
      volume,
      turnover,
      averagePrice: null,
    });
  }

  if (bars.length === 0) {
    throw new KlineProviderError(provider, "klines series is empty");
  }

  return { kind: "period", symbol: canonicalSymbol, period, bars };
}

function parseEastmoneyIntraday(
  value: unknown,
  provider: KlineSource,
  canonicalSymbol: string,
): IntradayKline {
  const envelope = value as EastmoneyKlineResponse;
  const trends = envelope.data?.trends;
  const previousClose = Number(envelope.data?.preClose);

  assertFinitePositive(previousClose, "previousClose", provider);

  if (!Array.isArray(trends)) {
    throw new KlineProviderError(provider, "missing trends series");
  }

  let tradingDay = "";
  const bars: KlineBar[] = trends.map((entry) => {
    if (typeof entry !== "string") {
      throw new KlineProviderError(provider, "invalid trend row");
    }

    const [timestampText, openText, closeText, highText, lowText, volumeText, turnoverText, averagePriceText] =
      entry.split(",");
    const match = timestampText.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/);

    if (!match) {
      throw new KlineProviderError(provider, `invalid trend time: ${timestampText}`);
    }

    tradingDay = match[1];
    const open = Number(openText);
    const close = Number(closeText);
    const high = Number(highText);
    const low = Number(lowText);
    const volume = Number(volumeText);
    const turnover = Number(turnoverText);
    const averagePrice = Number(averagePriceText);

    assertFinitePositive(open, "open", provider);
    assertFinitePositive(close, "close", provider);
    assertFinitePositive(high, "high", provider);
    assertFinitePositive(low, "low", provider);
    assertNonNegative(volume, "volume", provider);
    assertNonNegative(turnover, "turnover", provider);
    assertFinitePositive(averagePrice, "averagePrice", provider);

    return {
      date: tradingDay,
      time: `${match[2]}:${match[3]}`,
      timestamp: Date.parse(`${timestampText}:00+08:00`),
      open,
      high,
      low,
      close,
      volume,
      turnover,
      averagePrice,
    };
  });

  if (bars.length === 0) {
    throw new KlineProviderError(provider, "trends series is empty");
  }

  return { kind: "intraday", symbol: canonicalSymbol, tradingDay, previousClose, bars };
}

/**
 * Eastmoney chart feed used as the fallback. Unlike the Tencent feed, intraday
 * points carry the official average price and genuine OHLC per minute.
 */
export class EastmoneyKlineProvider implements KlineProvider {
  private readonly fetcher: KlineFetcher;

  constructor(fetcher: KlineFetcher = fetch) {
    this.fetcher = fetcher;
  }

  async getKline(symbol: string, period: KlinePeriod, limit: number = DEFAULT_PERIOD_LIMIT): Promise<KlineData> {
    const { exchange, code, canonicalSymbol } = toMarketCode(symbol);
    const provider: KlineSource = "eastmoney";
    const securityId = `${exchange === "sh" ? 1 : 0}.${code}`;

    if (period === "intraday") {
      const url =
        "https://push2his.eastmoney.com/api/qt/stock/trends2/get?" +
        `secid=${securityId}&fields1=f1,f2,f3,f4,f5,f6,f7,f8` +
        "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1";
      const payload = await fetchJson(this.fetcher, url, provider, EASTMONEY_HEADERS);

      return parseEastmoneyIntraday(payload, provider, canonicalSymbol);
    }

    const url =
      "https://push2his.eastmoney.com/api/qt/stock/kline/get?" +
      `secid=${securityId}&fields1=f1,f2,f3,f4,f5,f6` +
      "&fields2=f51,f52,f53,f54,f55,f56,f57,f58" +
      `&klt=${eastmoneyPeriodParameter(period)}&fqt=1&beg=0&end=20500101&lmt=${limit}`;
    const payload = await fetchJson(this.fetcher, url, provider, EASTMONEY_HEADERS);

    return parseEastmoneyKlines(payload, provider, canonicalSymbol, period);
  }
}

/** Tries the primary chart feed and degrades to the fallback, mirroring quotes. */
export class FallbackKlineProvider implements KlineProvider {
  private readonly primary: KlineProvider;
  private readonly fallback: KlineProvider;

  constructor(primary: KlineProvider, fallback: KlineProvider) {
    this.primary = primary;
    this.fallback = fallback;
  }

  async getKline(symbol: string, period: KlinePeriod, limit?: number): Promise<KlineData> {
    try {
      return await this.primary.getKline(symbol, period, limit);
    } catch (primaryError) {
      try {
        return await this.fallback.getKline(symbol, period, limit);
      } catch (fallbackError) {
        throw new KlineProviderError("fallback", "all kline providers failed", {
          cause: new AggregateError([primaryError, fallbackError]),
        });
      }
    }
  }
}
