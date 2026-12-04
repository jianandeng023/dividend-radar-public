export const DELIVERY_BACKOFF_MINUTES = [1, 5, 15, 30, 60] as const;

export function deliverySkipReason(channelActive: boolean, triggeredAt: string | Date, now = Date.now()): string | null {
  if (!channelActive) return "通知渠道已暂停、删除或变更，取消旧投递";
  const timestamp = new Date(triggeredAt).getTime();
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || now - timestamp > 24 * 60 * 60 * 1000) {
    return "历史信号已超过24小时有效期，保留站内记录并停止推送";
  }
  return null;
}

export function backoffMinutes(attempts: number): number {
  const index = Math.max(0, Math.min(attempts - 1, DELIVERY_BACKOFF_MINUTES.length - 1));
  return DELIVERY_BACKOFF_MINUTES[index];
}

export type DeliveryOutcome =
  | { status: "sent"; lastError: null }
  | { status: "failed"; lastError: string; delayMinutes: number }
  | { status: "dead"; lastError: string }
  | { status: "skipped"; lastError: string };

export interface DeliveryOutcomeInput {
  attempts: number;
  maxAttempts: number;
  providerAvailable: boolean;
  error?: string | null;
}

export function resolveDeliveryOutcome(input: DeliveryOutcomeInput): DeliveryOutcome {
  if (!input.providerAvailable) {
    return { status: "skipped", lastError: "渠道未配置或尚未实现" };
  }
  if (!input.error) {
    return { status: "sent", lastError: null };
  }
  if (input.attempts >= input.maxAttempts) {
    return { status: "dead", lastError: input.error };
  }
  return { status: "failed", lastError: input.error, delayMinutes: backoffMinutes(input.attempts) };
}
