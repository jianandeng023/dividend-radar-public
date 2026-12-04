import { apiRequest } from "./api-client";

export type TelemetryProperties = Record<string, string | number | boolean | null>;

/** Fire-and-forget, session-scoped product events. Never blocks the UI. */
export function track(event: string, properties?: TelemetryProperties): void {
  try {
    void apiRequest("/api/telemetry", "POST", { event, properties }).catch(() => undefined);
  } catch {
    // Telemetry must never break a user action.
  }
}
