import { describe, expect, it } from "vitest";
import { DISMISSED_DELIVERY_REASON } from "@dividend-radar/core/notifications";
import { deliveryPresentation, type DeliveryEligibility } from "./delivery-presentation.ts";

const now = Date.parse("2026-11-16T02:00:00Z");
const base: DeliveryEligibility = {status:"dead",lastError:"暂时连接失败",resolution:"pending",triggeredAt:new Date(now-1000),channelActive:true,providerAvailable:true,watched:true,planActive:true};
describe("delivery presentation and retry eligibility", () => {
  it("allows recent failures but never duplicates queued, sending or accepted requests", () => {
    expect(deliveryPresentation(base,now)).toMatchObject({canRetry:true,statusLabel:"发送失败"});
    expect(deliveryPresentation({...base,status:"failed"},now)).toMatchObject({canRetry:true,reasonCode:"retrying"});
    for (const status of ["pending","sending","sent"] as const) {
      expect(deliveryPresentation({...base,status},now).canRetry).toBe(false);
    }
  });
  it("does not revive permanent cancellations after settings or reminder state is restored", () => {
    const cases = [
      [DISMISSED_DELIVERY_REASON,"dismissed"],
      ["同一档位今日已安排接近提醒","duplicate"],
      ["股票已取消自选，停止买入提醒投递","unfollowed"],
      ["买入档位已暂停或删除，停止旧提醒投递","plan_paused"],
      ["通知渠道已暂停、删除或变更，取消旧投递","channel_unavailable"],
      ["历史信号已超过24小时有效期，保留站内记录并停止推送","expired"],
    ];
    for (const [lastError,reasonCode] of cases) {
      expect(deliveryPresentation({...base,status:"skipped",lastError},now)).toMatchObject({canRetry:false,reasonCode,retryUnavailableReason:expect.any(String)});
    }
  });
  it("reflects current ownership, plan, channel, processing state and 24-hour deadline", () => {
    for (const overrides of [{watched:false},{planActive:false},{channelActive:false},{providerAvailable:false},{resolution:"executed"},{resolution:"dismissed"},
      {triggeredAt:new Date(now-86_400_000)},{triggeredAt:new Date(now+61_000)},{triggeredAt:"invalid"}]) {
      expect(deliveryPresentation({...base,...overrides},now).canRetry).toBe(false);
    }
    expect(deliveryPresentation({...base,status:"sent",resolution:"dismissed"},now)).toMatchObject({reasonCode:"accepted",statusLabel:"渠道已受理",canRetry:false});
  });
});
