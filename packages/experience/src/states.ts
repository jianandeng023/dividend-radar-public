export type StockExperienceState =
  | "data_pending"
  | "configurable"
  | "monitoring"
  | "approaching"
  | "triggered"
  | "paused"
  | "error";

export type StockAction = "refresh" | "configure" | "review" | null;

export interface StockStateDescriptor {
  state: StockExperienceState;
  label: string;
  explanation: string;
  actionLabel: string | null;
  action: StockAction;
}

export interface StockStateInput {
  price: number | null;
  sustainableDps: string | null;
  buyLevelCount: number;
  enabled: boolean;
  status: "pending" | "waiting" | "approaching" | "triggered" | "opportunity" | "error";
}

/**
 * One state, one wording. The old UI reused "待配置" for three unrelated
 * conditions (no quote / no DPS / no buy level), which left users guessing.
 */
export function describeStockState(input: StockStateInput): StockStateDescriptor {
  if (input.status === "error") {
    return { state: "error", label: "数据异常", explanation: "行情或分红数据暂时不可用。", actionLabel: "重新刷新", action: "refresh" };
  }
  if (!input.enabled) {
    return { state: "paused", label: "已暂停", explanation: "该股票的提醒已暂停，恢复后继续监控。", actionLabel: "查看档位", action: "review" };
  }
  if (input.sustainableDps === null || input.price === null) {
    return {
      state: "data_pending",
      label: input.sustainableDps === null ? "待分红数据" : "待行情",
      explanation: input.sustainableDps === null
        ? "系统会自动获取每股分红，可刷新后再查看。"
        : "行情暂未读取，可刷新后再查看。",
      actionLabel: "立即刷新",
      action: "refresh",
    };
  }
  if (input.buyLevelCount === 0) {
    return {
      state: "configurable",
      label: "待设买入档位",
      explanation: "分红与行情已就绪，设置一个目标股息率即可开始监控。",
      actionLabel: "设置档位",
      action: "configure",
    };
  }
  if (input.status === "triggered" || input.status === "opportunity") {
    return { state: "triggered", label: "已进入买入区", explanation: "当前股息率已达到你的目标档位。", actionLabel: "处理提醒", action: "review" };
  }
  if (input.status === "approaching") {
    return { state: "approaching", label: "接近下一档", explanation: "距离目标股息率还有一点距离，留意即可。", actionLabel: "查看计划", action: "review" };
  }
  return { state: "monitoring", label: "监控中", explanation: "雷达正按当前行情核对下一档目标。", actionLabel: null, action: null };
}
