import {
  EastmoneyKlineProvider,
  FallbackKlineProvider,
  TencentKlineProvider,
  type KlineData,
  type KlinePeriod,
} from "@dividend-radar/core";

const provider = new FallbackKlineProvider(new TencentKlineProvider(), new EastmoneyKlineProvider());

export interface KlineRequest {
  symbol: string;
  period: KlinePeriod;
  limit?: number;
}

// Chart data is public market data with CORS enabled on both feeds, so the
// browser calls the providers directly without server credentials.
export async function loadKline({ symbol, period, limit }: KlineRequest): Promise<KlineData> {
  return provider.getKline(symbol, period, limit);
}
