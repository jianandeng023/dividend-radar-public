import type { Quote, QuoteProvider } from "@dividend-radar/core/providers/quote";

/** The monitor lists one row per (user, stock); never fetch the same symbol twice. */
export class DedupeQuoteProvider implements QuoteProvider {
  constructor(private readonly inner: QuoteProvider) {}

  async getQuote(symbol: string): Promise<Quote> {
    return this.inner.getQuote(symbol);
  }

  async getQuotes(symbols: readonly string[]): Promise<Quote[]> {
    return this.inner.getQuotes([...new Set(symbols)]);
  }
}
