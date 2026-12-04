import { apiRequest } from "./api-client";
import { alertHistoryPageSchema, channelsResponseSchema, deliveriesResponseSchema } from "@dividend-radar/contracts";
import type {
  AlertHistoryScope,
  DeliveryFilter,
  DeliveryRow,
  NotificationChannelRow,
  ResolveAlertInput,
  TestNotificationInput,
} from "@dividend-radar/contracts";

export interface ChannelDraft {
  channel: NotificationChannelRow["channel"];
  target: string;
  minLevel: NotificationChannelRow["minLevel"];
}

export async function listNotificationChannels(signal?: AbortSignal): Promise<NotificationChannelRow[]> {
  return channelsResponseSchema.parse(await apiRequest("/api/notifications/channels", "GET", undefined, { signal })).channels;
}

export async function listDeliveryPage(status: DeliveryFilter = "all", cursor: string | null = null, signal?: AbortSignal) {
  const query = new URLSearchParams({status});
  if (cursor) query.set("cursor", cursor);
  return deliveriesResponseSchema.parse(await apiRequest(`/api/notifications/deliveries?${query}`, "GET", undefined, { signal }));
}
export async function listDeliveries(signal?: AbortSignal): Promise<DeliveryRow[]> {
  return (await listDeliveryPage("all", null, signal)).deliveries;
}

export async function listAlertHistory(scope: AlertHistoryScope, cursor: string | null, signal?: AbortSignal) {
  const query = new URLSearchParams({ scope });
  if (cursor) query.set("cursor", cursor);
  return alertHistoryPageSchema.parse(await apiRequest(`/api/notifications/alerts?${query}`, "GET", undefined, { signal }));
}

export async function createNotificationChannel(draft: ChannelDraft): Promise<NotificationChannelRow> {
  return (await apiRequest<{ channel: NotificationChannelRow }>("/api/notifications/channels", "POST", draft)).channel;
}

export async function updateNotificationChannel(
  id: string,
  input: { enabled?: boolean; minLevel?: ChannelDraft["minLevel"] },
): Promise<NotificationChannelRow> {
  return (await apiRequest<{ channel: NotificationChannelRow }>(`/api/notifications/channels/${encodeURIComponent(id)}`, "PATCH", input)).channel;
}

export function deleteNotificationChannel(id: string): Promise<void> {
  return apiRequest(`/api/notifications/channels/${encodeURIComponent(id)}`, "DELETE");
}

export function testNotificationChannel(input: TestNotificationInput): Promise<{ ok: boolean; channel: string }> {
  return apiRequest("/api/notifications/test", "POST", input);
}

export function resolveAlert(id: string, input: ResolveAlertInput): Promise<void> {
  return apiRequest(`/api/notifications/alerts/${encodeURIComponent(id)}/resolve`, "PATCH", input);
}

export function confirmNotificationChannel(id: string): Promise<void> {
  return apiRequest(`/api/notifications/channels/${encodeURIComponent(id)}/confirm`, "POST");
}
export function retryDelivery(id: string): Promise<void> {
  return apiRequest(`/api/notifications/deliveries/${encodeURIComponent(id)}/retry`, "POST");
}
