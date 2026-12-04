import type { DividendEvent } from "../dividend-data.ts";
import { Decimal } from "decimal.js";

export type DividendFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface DividendProvider {
  getDividendEvents(symbol: string): Promise<DividendEvent[]>;
}

export class DividendProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`dividend provider: ${message}`, options);
    this.name = "DividendProviderError";
  }
}

interface EastmoneyDividendRecord {
  SECURITY_CODE?: unknown;
  PRETAX_BONUS_RMB?: unknown;
  EX_DIVIDEND_DATE?: unknown;
  EQUITY_RECORD_DATE?: unknown;
  PAY_CASH_DATE?: unknown;
}

interface EastmoneyPaymentRecord {
  SECUCODE?: unknown;
  SECURITY_CODE?: unknown;
  ASSIGN_PROGRESS?: unknown;
  EXECUTE_CONTENT?: unknown;
  EX_DIVIDEND_DATE?: unknown;
  EQUITY_RECORD_DATE?: unknown;
  PAY_CASH_DATE?: unknown;
}

const PAYMENT_CALENDAR_URL = "https://data.eastmoney.com/gsrl/nbjb.html";

function executedCashPerTen(value: unknown): Decimal | null {
  const text = textValue(value)?.trim();
  // Read the gross cash amount from the executed ten-share plan, including
  // plans that also distribute bonus shares. Never inspect proposal content.
  const match = text?.match(/^(?:每\s*)?10(?![\d.])(?:\s*股)?[^派]*派(?:发)?(?:现金红利)?(?:人民币)?\s*(\d+(?:\.\d+)?)\s*元/);
  if (!match) return null;
  const amount = new Decimal(match[1]);
  return amount.isFinite() && amount.gt(0) ? amount : null;
}

async function paymentCalendar(fetcher: DividendFetcher, code: string, timeoutMs: number): Promise<EastmoneyPaymentRecord[]> {
  const deadline = Date.now() + timeoutMs;
  const rows: EastmoneyPaymentRecord[] = [];
  let pageCount = 1;
  // A normal stock fits in one page. Bound unexpected pagination and the total
  // supplementary fetch time; partial pages cannot safely resolve conflicts.
  for (let page = 1; page <= pageCount; page += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new DividendProviderError("payment calendar timed out");
    const params = new URLSearchParams({
      reportName: "RPT_CALENDER_YEARQUARTER_ASSIGNSCHEME", columns: "ALL",
      filter: `(SECURITY_CODE="${code}")`, pageNumber: String(page), pageSize: "500",
      sortColumns: "EX_DIVIDEND_DATE", sortTypes: "-1",
    });
    const payload = await readJson(fetcher, `https://datacenter-web.eastmoney.com/api/data/v1/get?${params}`, remaining);
    const result = (payload as { result?: { data?: unknown; pages?: unknown } } | null)?.result;
    if (!Array.isArray(result?.data)) throw new DividendProviderError("payment calendar missing records");
    if (page === 1) {
      pageCount = result.pages === undefined ? 1 : Number(result.pages);
      if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 10) {
        throw new DividendProviderError("payment calendar pagination unavailable");
      }
    }
    rows.push(...result.data.filter((item): item is EastmoneyPaymentRecord => Boolean(item && typeof item === "object")));
  }
  return rows;
}

function supplementPaymentDate(event: DividendEvent, grossPerTen: string, records: EastmoneyPaymentRecord[]): DividendEvent {
  if (event.paymentDate) return event;
  const candidates = new Set<string>();
  const exDate = dateValue(event.exDividendDate);
  for (const record of records) {
    if (textValue(record.SECURITY_CODE) !== event.symbol.slice(0, 6)
      || textValue(record.SECUCODE)?.toUpperCase() !== event.symbol
      || textValue(record.ASSIGN_PROGRESS)?.trim() !== "实施分配"
      || dateValue(record.EX_DIVIDEND_DATE) !== exDate) continue;
    const recordDate = dateValue(record.EQUITY_RECORD_DATE);
    if (event.recordDate && recordDate !== event.recordDate) continue;
    const cash = executedCashPerTen(record.EXECUTE_CONTENT);
    if (!cash?.eq(grossPerTen)) continue;
    const paymentDate = dateValue(record.PAY_CASH_DATE);
    if (!paymentDate || !exDate || paymentDate < exDate || (recordDate && paymentDate < recordDate)) continue;
    candidates.add(paymentDate);
  }
  if (candidates.size !== 1) return event;
  return { ...event, paymentDate: [...candidates][0], paymentDateSourceUrl: PAYMENT_CALENDAR_URL };
}

function stockCode(symbol: string): string {
  const match = symbol.trim().match(/^(\d{6})(?:\.(?:SH|SZ))?$/i);

  if (!match) {
    throw new DividendProviderError(`unsupported A-share symbol: ${symbol}`);
  }

  return match[1];
}

function textValue(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

function dateValue(value: unknown): string | null {
  const text = textValue(value)?.slice(0, 10);
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

async function readJson(fetcher: DividendFetcher, url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      headers: { "User-Agent": "DividendRadar/1.0" },
    });

    if (!response.ok) {
      throw new DividendProviderError(`HTTP ${response.status}`);
    }

    try {
      return await response.json();
    } catch (error) {
      throw new DividendProviderError("response is not valid JSON", { cause: error });
    }
  } catch (error) {
    if (error instanceof DividendProviderError) {
      throw error;
    }

    throw new DividendProviderError("request failed", { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

export class EastmoneyDividendProvider implements DividendProvider {
  private readonly fetcher: DividendFetcher;
  private readonly timeoutMs: number;

  constructor(fetcher: DividendFetcher = fetch, timeoutMs = 8000) {
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
  }

  async getDividendEvents(symbol: string): Promise<DividendEvent[]> {
    const code = stockCode(symbol);
    const filter = encodeURIComponent(`(SECURITY_CODE="${code}")`);
    // ALL includes disclosed record/payment dates when the source provides them.
    const columns = "ALL";
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_SHAREBONUS_DET&columns=${columns}&filter=${filter}&pageNumber=1&pageSize=100&sortColumns=EX_DIVIDEND_DATE&sortTypes=-1`;
    const payload = await readJson(this.fetcher, url, this.timeoutMs);
    const records = (payload as { result?: { data?: unknown } } | null)?.result?.data;

    if (!Array.isArray(records)) {
      throw new DividendProviderError("response missing dividend records");
    }

    const grossByEvent = new Map<DividendEvent, string>();
    const events = records.flatMap((record): DividendEvent[] => {
      const item = record as EastmoneyDividendRecord;
      const recordCode = textValue(item.SECURITY_CODE);
      const exDividendDate = textValue(item.EX_DIVIDEND_DATE);
      const bonus = Number(item.PRETAX_BONUS_RMB);

      // 未实施的预案、无现金分红的送转股及异常行不参与 DPS 计算。
      if (recordCode !== code || !exDividendDate || !dateValue(exDividendDate)
        || !Number.isFinite(bonus) || bonus <= 0) {
        return [];
      }

      const recordDate = dateValue(item.EQUITY_RECORD_DATE);
      const paymentDate = dateValue(item.PAY_CASH_DATE);
      const event: DividendEvent = {
        symbol: symbol.toUpperCase().includes(".") ? symbol.toUpperCase() : `${code}.${code.startsWith("6") ? "SH" : "SZ"}`,
        perShare: String(bonus / 10),
        exDividendDate,
        source: "eastmoney",
        ...(recordDate ? { recordDate } : {}),
        ...(paymentDate ? { paymentDate } : {}),
      };
      grossByEvent.set(event, String(bonus));
      return [event];
    });

    if (!events.length) {
      throw new DividendProviderError("response contains no implemented cash dividend records");
    }

    if (events.every((event) => event.paymentDate)) return events;
    try {
      const payments = await paymentCalendar(this.fetcher, code, this.timeoutMs);
      return events.map((event) => supplementPaymentDate(event, grossByEvent.get(event)!, payments));
    } catch {
      // Missing optional date evidence must never discard cash amounts or stop
      // the primary DPS refresh. No ex-dividend date inference is permitted.
      return events;
    }
  }
}
