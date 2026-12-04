import { dividendRefreshSchema, type DividendRefreshResponse } from "@dividend-radar/contracts";
import { runRefreshJob } from "./refresh-job-api";
export type { DividendRefreshResponse } from "@dividend-radar/contracts";

export function refreshDividendProfiles(): Promise<DividendRefreshResponse> {
  return runRefreshJob<unknown>("dividends").then((result) => dividendRefreshSchema.parse(result));
}
