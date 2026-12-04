export type WorkerRunStatus = "running" | "ok" | "partial" | "failed";
export const WORKER_TASKS = [
  { task: "dividend-monitor", intervalMs: 900_000, timeoutMs: 720_000 },
  { task: "notification-delivery", intervalMs: 60_000, timeoutMs: 300_000 },
  { task: "refresh-jobs", intervalMs: 10_000, timeoutMs: 600_000 },
  { task: "maintenance-cleanup", intervalMs: 86_400_000, timeoutMs: 300_000 },
] as const;

const counters = ["processed", "skipped", "claimed", "sent", "failed", "partial", "dead", "done", "errors",
  "dividendUsers", "dividendProcessed", "dividendSkipped", "dividendErrors", "holdingQuoteErrors", "monitorErrors",
  "deletedRuns", "deletedRefreshJobs", "deletedTelemetry"] as const;

/** Global task status may contain counts, never user ids, targets or upstream errors. */
export function safeWorkerDetail(value: Record<string, unknown>): Record<string, number> {
  const detail: Record<string, number> = {};
  for (const key of counters) {
    const raw = value[key];
    if (Array.isArray(raw) && key === "errors") detail[key] = raw.length;
    else if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) detail[key] = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw));
  }
  return detail;
}

export function classifyWorkerResult(value: Record<string, unknown>): "ok" | "partial" | "failed" {
  const detail = safeWorkerDetail(value);
  const failures = (detail.errors ?? 0) + (detail.failed ?? 0) + (detail.dead ?? 0);
  if (!failures) return "ok";
  const successes = (detail.processed ?? 0) + (detail.done ?? 0) + (detail.sent ?? 0) + (detail.dividendProcessed ?? 0);
  return successes > 0 ? "partial" : "failed";
}

export function workerRunSummary(status: WorkerRunStatus | "unknown", detail: Record<string, unknown>): string {
  if (status === "unknown") return "尚未取得运行记录";
  if (status === "running") return "任务正在执行";
  if (status === "ok") return "上次执行成功";
  const counts = safeWorkerDetail(detail);
  const reasons = [];
  if ((counts.dividendErrors ?? 0) > 0) reasons.push("分红更新异常");
  if ((counts.holdingQuoteErrors ?? 0) > 0) reasons.push("持仓行情更新异常");
  if ((counts.monitorErrors ?? 0) > 0) reasons.push("监控数据校验或处理异常");
  if ((counts.failed ?? 0) + (counts.dead ?? 0) > 0) reasons.push("部分任务或投递未完成");
  return `${status === "partial" ? "部分执行失败" : "上次执行失败"}${reasons.length ? `：${reasons.join("；")}` : "，请检查服务器日志"}`;
}
