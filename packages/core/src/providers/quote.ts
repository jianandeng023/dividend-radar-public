import { shouldTryAlternateQuote } from "../market-data.ts";

export interface Quote {
  symbol: string;
  name?: string;
  price: number;
  previousClose?: number;
  timestamp: string;
  source: QuoteSource;
}

export type QuoteSource = "tencent" | "sina";

export interface QuoteProvider {
  getQuote(symbol: string): Promise<Quote>;
  /** Returns available quotes in request order. Unavailable symbols may be omitted. */
  getQuotes(symbols: readonly string[]): Promise<Quote[]>;
}

export type QuoteFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export class QuoteProviderError extends Error {
  readonly provider: QuoteSource | "fallback";

  constructor(provider: QuoteSource | "fallback", message: string, options?: ErrorOptions) {
    super(`${provider}: ${message}`, options);
    this.name = "QuoteProviderError";
    this.provider = provider;
  }
}

export interface NormalizedSymbol {
  marketSymbol: string;
  canonicalSymbol: string;
}

const SYMBOL_PATTERN = /^(sh|sz)(\d{6})$/i;
const CANONICAL_SYMBOL_PATTERN = /^(\d{6})\.(sh|sz)$/i;
const BARE_SYMBOL_PATTERN = /^(\d{6})$/;

export function normalizeSymbol(symbol: string): NormalizedSymbol {
  const normalized = symbol.trim().toLowerCase();
  const marketMatch = normalized.match(SYMBOL_PATTERN);
  const canonicalMatch = normalized.match(CANONICAL_SYMBOL_PATTERN);
  const bareMatch = normalized.match(BARE_SYMBOL_PATTERN);
  const code = marketMatch?.[2] ?? canonicalMatch?.[1] ?? bareMatch?.[1];
  const exchange = marketMatch?.[1] ?? canonicalMatch?.[2] ?? inferExchange(code);

  if (!code || !exchange) {
    throw new QuoteProviderError("fallback", `unsupported A-share symbol: ${symbol}`);
  }

  return {
    marketSymbol: `${exchange}${code}`,
    canonicalSymbol: `${code}.${exchange.toUpperCase()}`,
  };
}

function inferExchange(code: string | undefined): "sh" | "sz" | undefined {
  if (!code) {
    return undefined;
  }

  if (code.startsWith("6")) {
    return "sh";
  }

  if (code.startsWith("0") || code.startsWith("3")) {
    return "sz";
  }

  return undefined;
}

function parseNumber(value: string | undefined, fieldName: string, provider: QuoteSource): number {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new QuoteProviderError(provider, `invalid ${fieldName}: ${value ?? "<missing>"}`);
  }

  return parsed;
}

function parseTencentTimestamp(value: string | undefined, provider: QuoteSource): string {
  if (!value || !/^\d{14}$/.test(value)) {
    throw new QuoteProviderError(provider, `invalid timestamp: ${value ?? "<missing>"}`);
  }

  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}+08:00`;
}

function parseSinaTimestamp(date: string | undefined, time: string | undefined, provider: QuoteSource): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !time || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
    throw new QuoteProviderError(provider, `invalid timestamp: ${date ?? "<missing>"} ${time ?? "<missing>"}`);
  }

  return `${date}T${time}+08:00`;
}

function decodeBody(body: ArrayBuffer): string {
  return new TextDecoder("gb18030").decode(body);
}

async function fetchBody(
  fetcher: QuoteFetcher,
  url: string,
  provider: QuoteSource,
  timeoutMs: number,
  headers?: HeadersInit,
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, { signal: controller.signal, headers });

    if (!response.ok) {
      throw new QuoteProviderError(provider, `HTTP ${response.status}`);
    }

    return decodeBody(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof QuoteProviderError) {
      throw error;
    }

    throw new QuoteProviderError(provider, "request failed", { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

function parseQuoteBatch(
  body: string,
  requested: readonly NormalizedSymbol[],
  provider: QuoteSource,
  recordPattern: RegExp,
  parseRecord: (symbol: string, record: string) => Quote,
): Quote[] {
  const requestedSymbols = new Set(requested.map(({ marketSymbol }) => marketSymbol));
  const parsed = new Map<string, Quote>();
  let firstInvalid: QuoteProviderError | undefined;
  for (const match of body.matchAll(recordPattern)) {
    const marketSymbol = match[1].toLowerCase();
    if (!requestedSymbols.has(marketSymbol)) continue;
    try {
      parsed.set(marketSymbol, parseRecord(marketSymbol, match[2]));
    } catch (error) {
      if (!(error instanceof QuoteProviderError)) throw error;
      firstInvalid ??= error;
    }
  }

  const quotes = requested.flatMap(({ marketSymbol }) => {
    const quote = parsed.get(marketSymbol);
    return quote ? [quote] : [];
  });
  if (!quotes.length) {
    throw firstInvalid ?? new QuoteProviderError(provider, `response missing ${requested[0].marketSymbol}`);
  }
  return quotes;
}

export class TencentQuoteProvider implements QuoteProvider {
  private readonly fetcher: QuoteFetcher;
  private readonly timeoutMs: number;

  constructor(fetcher: QuoteFetcher = fetch, timeoutMs = 5000) {
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
  }

  async getQuote(symbol: string): Promise<Quote> {
    return (await this.getQuotes([symbol]))[0];
  }

  async getQuotes(symbols: readonly string[]): Promise<Quote[]> {
    const requested = symbols.map(normalizeSymbol);

    if (requested.length === 0) {
      return [];
    }

    const marketSymbols = [...new Set(requested.map(({ marketSymbol }) => marketSymbol))];
    const url = `https://qt.gtimg.cn/q=${marketSymbols.join(",")}`;
    const body = await fetchBody(this.fetcher, url, "tencent", this.timeoutMs);
    const recordPattern = /v_(sh\d{6}|sz\d{6})="([^"]*)";?/g;
    return parseQuoteBatch(body, requested, "tencent", recordPattern, (marketSymbol, record) => {
      const fields = record.split("~");
      return {
        symbol: normalizeSymbol(marketSymbol).canonicalSymbol,
        name: fields[1] || undefined,
        price: parseNumber(fields[3], "price", "tencent"),
        previousClose: parseNumber(fields[4], "previousClose", "tencent"),
        timestamp: parseTencentTimestamp(fields[30], "tencent"),
        source: "tencent",
      };
    });
  }
}

export class SinaQuoteProvider implements QuoteProvider {
  private readonly fetcher: QuoteFetcher;
  private readonly timeoutMs: number;

  constructor(fetcher: QuoteFetcher = fetch, timeoutMs = 5000) {
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
  }

  async getQuote(symbol: string): Promise<Quote> {
    return (await this.getQuotes([symbol]))[0];
  }

  async getQuotes(symbols: readonly string[]): Promise<Quote[]> {
    const requested = symbols.map(normalizeSymbol);

    if (requested.length === 0) {
      return [];
    }

    const marketSymbols = [...new Set(requested.map(({ marketSymbol }) => marketSymbol))];
    const url = `https://hq.sinajs.cn/list=${marketSymbols.join(",")}`;
    const body = await fetchBody(this.fetcher, url, "sina", this.timeoutMs, {
      Referer: "https://finance.sina.com.cn/",
    });
    const recordPattern = /hq_str_(sh\d{6}|sz\d{6})="([^"]*)";?/g;
    return parseQuoteBatch(body, requested, "sina", recordPattern, (marketSymbol, record) => {
      const fields = record.split(",");
      return {
        symbol: normalizeSymbol(marketSymbol).canonicalSymbol,
        name: fields[0] || undefined,
        price: parseNumber(fields[3], "price", "sina"),
        previousClose: parseNumber(fields[2], "previousClose", "sina"),
        timestamp: parseSinaTimestamp(fields[30], fields[31], "sina"),
        source: "sina",
      };
    });
  }
}

export class FallbackQuoteProvider implements QuoteProvider {
  private readonly primary: QuoteProvider;
  private readonly fallback: QuoteProvider;
  private readonly now: () => number;

  constructor(
    primary: QuoteProvider,
    fallback: QuoteProvider,
    now: () => number = Date.now,
  ) {
    this.primary = primary;
    this.fallback = fallback;
    this.now = now;
  }

  async getQuote(symbol: string): Promise<Quote> {
    return (await this.getQuotes([symbol]))[0];
  }

  async getQuotes(symbols: readonly string[]): Promise<Quote[]> {
    const requested = symbols.map((symbol) => ({ input: symbol, canonical: normalizeSymbol(symbol).canonicalSymbol }));
    if (!requested.length) return [];
    const now = this.now();
    const valid = (quote: Quote | undefined, symbol: string): quote is Quote => Boolean(quote
      && quote.symbol === symbol && Number.isFinite(quote.price) && quote.price > 0
      && Number.isFinite(Date.parse(quote.timestamp)) && Date.parse(quote.timestamp) <= now + 60_000
      && (quote.previousClose === undefined || Number.isFinite(quote.previousClose) && quote.previousClose > 0));
    let primaryError: unknown;
    let primaryQuotes: Quote[] = [];
    try {
      primaryQuotes = await this.primary.getQuotes(symbols);
    } catch (error) { primaryError = error; }
    const primary = new Map(primaryQuotes.map(quote => [quote.symbol, quote]));
    const needsFallback = requested.filter(({ canonical }) => {
      const quote = primary.get(canonical);
      return !valid(quote, canonical) || shouldTryAlternateQuote(quote.timestamp, now);
    });
    const fallback = new Map<string, Quote>();
    let fallbackError: unknown;
    if (needsFallback.length) {
      try {
        const quotes = await this.fallback.getQuotes([...new Set(needsFallback.map(symbol => symbol.input))]);
        for (const quote of quotes) fallback.set(quote.symbol, quote);
      } catch (error) { fallbackError = error; }
    }
    const quotes = requested.flatMap(({ canonical }) => {
      const first = primary.get(canonical);
      const second = fallback.get(canonical);
      if (valid(first, canonical)) {
        // A stale but genuine timestamp remains a reference if both feeds are
        // stale/unavailable. Never relabel it as current or replace it with older data.
        return [valid(second, canonical) && Date.parse(second.timestamp) > Date.parse(first.timestamp) ? second : first];
      }
      return valid(second, canonical) ? [second] : [];
    });
    if (!quotes.length) {
      throw new QuoteProviderError("fallback", "all quote providers failed", {
        cause: new AggregateError([primaryError, fallbackError].filter(Boolean)),
      });
    }
    return quotes;
  }
}
