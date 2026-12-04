import { quoteRefreshSchema, type QuoteRefreshResponse } from "@dividend-radar/contracts";
import { runRefreshJob } from "./refresh-job-api";
export type { QuoteRefreshResponse } from "@dividend-radar/contracts";

export function refreshQuoteSnapshots(): Promise<QuoteRefreshResponse> {
  return runRefreshJob<unknown>("quotes").then((result) => quoteRefreshSchema.parse(result));
}
