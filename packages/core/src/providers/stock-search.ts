export type StockSearchExchange = "SH" | "SZ";

export interface StockSearchResult {
  symbol: string;
  exchange: StockSearchExchange;
  name: string;
  pinyin: string;
}

export interface StockSearchProvider {
  search(query: string): Promise<StockSearchResult[]>;
}

export type StockSearchFetcher = (input: string, init?: RequestInit) => Promise<Response>;

interface EastmoneySuggestionItem {
  Code?: string;
  Name?: string;
  PinYin?: string;
  QuoteID?: string;
  SecurityTypeName?: string;
  Classify?: string;
  MarketType?: string;
}

interface EastmoneySuggestionResponse {
  QuotationCodeTable?: {
    Data?: EastmoneySuggestionItem[];
  };
}

export class StockSearchProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StockSearchProviderError";
  }
}

function inferExchange(item: EastmoneySuggestionItem): StockSearchExchange | undefined {
  if (item.QuoteID?.startsWith("1.")) return "SH";
  if (item.QuoteID?.startsWith("0.")) return "SZ";
  if (item.SecurityTypeName?.includes("沪")) return "SH";
  if (item.SecurityTypeName?.includes("深")) return "SZ";
  if (item.MarketType === "1") return "SH";
  if (item.MarketType === "2") return "SZ";
  return undefined;
}

function parseSuggestions(value: unknown): StockSearchResult[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StockSearchProviderError("股票搜索返回了无效数据");
  }

  const data = (value as EastmoneySuggestionResponse).QuotationCodeTable?.Data ?? [];
  const results: StockSearchResult[] = [];
  const seen = new Set<string>();

  for (const item of data) {
    const symbol = item.Code?.trim();
    const name = item.Name?.trim();
    const exchange = inferExchange(item);

    if (item.Classify && item.Classify !== "AStock") continue;
    if (!symbol || !/^\d{6}$/.test(symbol) || !name || !exchange || seen.has(`${symbol}.${exchange}`)) continue;

    seen.add(`${symbol}.${exchange}`);
    results.push({
      symbol,
      exchange,
      name,
      pinyin: item.PinYin?.trim().toUpperCase() ?? "",
    });
  }

  return results.slice(0, 8);
}

export class EastmoneyStockSearchProvider implements StockSearchProvider {
  private readonly fetcher: StockSearchFetcher;
  private readonly timeoutMs: number;

  constructor(fetcher: StockSearchFetcher = fetch, timeoutMs = 5000) {
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
  }

  async search(query: string): Promise<StockSearchResult[]> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) return [];

    const url = new URL("https://searchapi.eastmoney.com/api/suggest/get");
    url.searchParams.set("input", normalizedQuery);
    url.searchParams.set("type", "14");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetcher(url.toString(), {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });

      if (!response.ok) {
        throw new StockSearchProviderError(`股票搜索服务 HTTP ${response.status}`);
      }

      return parseSuggestions(await response.json());
    } catch (error) {
      if (error instanceof StockSearchProviderError) throw error;
      throw new StockSearchProviderError("股票搜索服务请求失败", { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }
}
