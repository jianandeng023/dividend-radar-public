import { BarkNotificationProvider, ServerChanNotificationProvider, type NotificationProvider } from "./notifications.ts";

/**
 * Single place where a queued channel is turned into a live provider.
 * Both the API (test-send) and the worker dispatcher use this factory.
 * Channels without an implementation return null and are marked skipped.
 */
export function createNotificationProvider(
  channel: string,
  target: string,
  fallbackDeviceKey?: string,
): NotificationProvider | null {
  try {
    if (channel === "serverchan") return new ServerChanNotificationProvider(target);
    if (channel === "bark") {
      const key = target.trim() || fallbackDeviceKey?.trim();
      if (key) return new BarkNotificationProvider(key);
    }
    return null;
  } catch {
    return null;
  }
}
