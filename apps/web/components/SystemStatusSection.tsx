"use client";

import { useQuery } from "@tanstack/react-query";
import { Activity, LoaderCircle } from "lucide-react";
import { loadSystemStatus } from "../lib/system-api";
import { dashboardKeys } from "../lib/dashboard-cache";
import { formatFullDateTime } from "../lib/time-format";
import { ProtectionStatus } from "./ProtectionStatus";

const TASK_LABELS: Record<string, string> = {
  "dividend-refresh": "自动 DPS 刷新",
  "dividend-monitor": "行情监控与提醒",
  "notification-delivery": "通知投递",
  "refresh-jobs": "手动刷新任务",
  "maintenance-cleanup": "运行记录保留清理",
};

export function SystemStatusSection({ isDemo }: { isDemo: boolean }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...dashboardKeys.all, "system-status"],
    queryFn: ({ signal }) => loadSystemStatus(signal),
    enabled: !isDemo,
    refetchInterval: 30_000,
  });

  return (
    <>{!isDemo && <ProtectionStatus />}<section className="settings-section">
      <div className="settings-section-heading"><strong>最近任务执行结果</strong><span>每 30 秒更新</span></div>
      {isDemo ? <div className="feed-empty">演示模式不连接后台服务。</div> : isLoading ? (
        <div className="feed-empty"><LoaderCircle size={15} className="spin" /> 正在读取…</div>
      ) : isError || !data ? (
        <div className="settings-load-error" role="alert">
          <span>暂时无法读取运行状态。</span>
          <button className="outline-button" type="button" onClick={() => void refetch()}>重试</button>
        </div>
      ) : (
        <>
          <div className="notification-status"><Activity size={18} /><div>
            <strong>投递重试中 {data.deliveryFailures} 条 · 最终失败 {data.deliveryDead} 条</strong>
            <span>待处理刷新任务 {data.pendingRefreshes} 个；最终失败会保留原因，可在最近投递里查看。</span>
          </div></div>
          {data.runs.length > 0 && (
            <div className="delivery-list">
              {data.runs.map((run) => (
                <div className="delivery-row" key={run.task}>
                  <strong>{TASK_LABELS[run.task] ?? run.task}</strong>
                  <em className={run.status === "ok" && !run.stale ? "delivery-sent" : run.status === "running" && !run.stale || run.status === "unknown" ? "delivery-skipped" : "delivery-dead"}>
                    {run.summary ?? (run.status === "ok" ? "上次执行成功" : run.status === "partial" ? "部分执行失败" : run.status === "running" ? "正在执行" : run.status === "unknown" ? "尚无记录" : "上次执行失败")}
                  </em>
                  <span>{run.createdAt ? `${formatFullDateTime(run.createdAt)} · ${run.durationMs} ms` : "等待首次执行"}</span>
                  <span>最近成功：{run.lastSuccessAt ? formatFullDateTime(run.lastSuccessAt) : "暂无"}{(run.consecutiveFailures ?? 0) > 0 ? ` · 连续异常 ${run.consecutiveFailures} 次` : ""}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section></>
  );
}
