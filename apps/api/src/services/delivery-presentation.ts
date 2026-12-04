import { DISMISSED_DELIVERY_REASON } from "@dividend-radar/core/notifications";

export interface DeliveryEligibility {
  status: "pending" | "sending" | "sent" | "failed" | "dead" | "skipped";
  lastError: string | null;
  resolution: string;
  triggeredAt: string | Date;
  channelActive: boolean;
  providerAvailable: boolean;
  watched: boolean;
  planActive: boolean;
}

export type DeliveryReasonCode = "pending" | "sending" | "accepted" | "retrying" | "failed"
  | "dismissed" | "duplicate" | "unfollowed" | "plan_paused" | "expired"
  | "channel_unavailable" | "processed" | "skipped";

/** The list and manual retry share this policy; a cancelled push must never revive. */
export function deliveryPresentation(row: DeliveryEligibility, now = Date.now()) {
  const result = (reasonCode: DeliveryReasonCode, statusLabel: string, retryUnavailableReason: string | null, canRetry = false) =>
    ({ reasonCode, statusLabel, canRetry, retryUnavailableReason });
  if (row.status === "sent") return result("accepted", "渠道已受理", "已受理的消息不重复发送");
  if (row.resolution === "dismissed" || row.lastError === DISMISSED_DELIVERY_REASON) {
    return result("dismissed", "已忽略取消", "该提醒已取消；撤销处理也不会恢复旧投递");
  }
  if (row.lastError === "同一档位今日已安排接近提醒") {
    return result("duplicate", "重复提醒已抑制", "同档位当天已安排接近提醒，不再重复推送");
  }
  if (!row.watched || row.lastError === "股票已取消自选，停止买入提醒投递") {
    return result("unfollowed", "取消自选后停止", "取消自选后停止旧投递，重新关注不会恢复此任务");
  }
  if (!row.planActive || row.lastError === "买入档位已暂停或删除，停止旧提醒投递") {
    return result("plan_paused", "计划暂停后停止", "原买入档位已暂停或删除，不再发送旧信号");
  }
  const timestamp = new Date(row.triggeredAt).getTime();
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000 || now - timestamp >= 86_400_000
    || row.lastError === "历史信号已超过24小时有效期，保留站内记录并停止推送") {
    return result("expired", "信号已过期", "信号仅在生成后24小时内可重试");
  }
  if (!row.channelActive || !row.providerAvailable) {
    return result("channel_unavailable", "渠道不可用", "请检查原渠道是否启用、未变更且受支持");
  }
  if (row.lastError === "通知渠道已暂停、删除或变更，取消旧投递") {
    return result("channel_unavailable", "渠道变更后取消", "此旧投递已取消，恢复渠道不会重新发送");
  }
  if (row.resolution !== "pending" && row.resolution !== "later") {
    return result("processed", "提醒已处理", "已处理的提醒不再加入手动重试");
  }
  if (row.status === "pending") return result("pending", "待发送", "任务已在发送队列中");
  if (row.status === "sending") return result("sending", "发送中", "正在等待渠道响应，请稍后查看");
  if (row.status === "failed") return result("retrying", "等待自动重试", null, true);
  if (row.status === "dead") return result("failed", "发送失败", null, true);
  return result("skipped", "未投递", null, true);
}
