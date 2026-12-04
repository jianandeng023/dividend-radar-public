export type AlertResolution = "pending" | "executed" | "dismissed" | "later";

export const RESOLUTION_LABELS: Record<AlertResolution, string> = {
  pending: "待处理",
  executed: "已执行",
  dismissed: "已忽略",
  later: "稍后处理",
};

export const RESOLUTIONS: ReadonlyArray<AlertResolution> = ["pending", "executed", "dismissed", "later"];

export interface ResolutionTransition {
  from: AlertResolution;
  to: AlertResolution;
  allowed: boolean;
}

/** Reminders are tasks, not log lines: every state must remain reachable. */
export function canResolve(from: AlertResolution, to: AlertResolution): boolean {
  return from !== to;
}

export function isActionable(resolution: AlertResolution): boolean {
  return resolution === "pending" || resolution === "later";
}
