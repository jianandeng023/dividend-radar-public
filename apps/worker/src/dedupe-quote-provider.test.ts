import { describe, expect, it } from "vitest";
import type { Quote, QuoteProvider } from "@dividend-radar/core/providers/quote";
import { DedupeQuoteProvider } from "./dedupe-quote-provider.ts";

describe("DedupeQuoteProvider", () => {
  it("fetches each symbol once per monitor cycle", async () => {
    const calls: string[][] = [];
    const inner = {
      getQuote: async (symbol: string): Promise<Quote> => ({
        symbol, price: 5.42, source: "tencent", timestamp: "2026-11-06T01:00:00.000Z",
      }),
      getQuotes: async (symbols: readonly string[]): Promise<Quote[]> => {
        calls.push([...symbols]);
        return [...symbols].map((symbol) => ({
          symbol, price: 5.42, source: "tencent" as const, timestamp: "2026-11-06T01:00:00.000Z",
        }));
      },
    } satisfies QuoteProvider;
    const provider = new DedupeQuoteProvider(inner);

    const quotes = await provider.getQuotes(["601728.SH", "600941.SH", "601728.SH", "601398.SZ", "600941.SH"]);
    expect(calls).toEqual([["601728.SH", "600941.SH", "601398.SZ"]]);
    expect(quotes).toHaveLength(3);
  });

  it("delegates single-symbol lookups", async () => {
    const inner = {
      getQuote: async (symbol: string): Promise<Quote> => ({
        symbol, price: 1, source: "sina", timestamp: "2026-11-06T01:00:00.000Z",
      }),
      getQuotes: async (): Promise<Quote[]> => [],
    } satisfies QuoteProvider;
    const provider = new DedupeQuoteProvider(inner);
    expect((await provider.getQuote("601728.SH")).price).toBe(1);
  });
});
