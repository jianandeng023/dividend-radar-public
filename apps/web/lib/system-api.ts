import { systemStatusSchema, type SystemStatus } from "@dividend-radar/contracts";
import { apiRequest } from "./api-client";

export async function loadSystemStatus(signal?: AbortSignal): Promise<SystemStatus> {
  return systemStatusSchema.parse(await apiRequest<unknown>("/api/system/status", "GET", undefined, { signal }));
}
