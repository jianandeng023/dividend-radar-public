"use client";

import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "../lib/api-client";
import { formatFullDateTime } from "../lib/time-format";
import { dashboardKeys } from "../lib/dashboard-cache";

interface Check { id: string; label: string; message: string; attention: boolean; checkedAt: string | null; lastSuccessAt: string | null; }
export function ProtectionStatus() {
  const query = useQuery({ queryKey: [...dashboardKeys.all, "protection"],
    queryFn: ({signal}) => apiRequest<{checks: Check[]}>("/api/system/protection", "GET", undefined, {signal}), refetchInterval: 30_000 });
  return <section className="settings-section" aria-label="服务恢复与数据备份">
    <div className="settings-section-heading"><strong>服务恢复与数据备份</strong></div>
    <p>备份保存在这台电脑；本机备份不能防止整机或磁盘损坏。自动恢复需要电脑和 WSL 正常运行。</p>
    {query.isPending ? <p role="status">正在读取运行记录…</p> : query.isError ? <div role="alert">无法读取备份状态。<button className="text-button" onClick={() => void query.refetch()}>重试</button></div>
      : <div className="delivery-list">{query.data.checks.map(check => <div key={check.id} className="delivery-row">
        <strong>{check.label}</strong><em className={check.attention ? "delivery-dead" : "delivery-sent"} role={check.attention ? "status" : undefined}>{check.message}</em>
        <span>最近检查：{check.checkedAt ? formatFullDateTime(check.checkedAt) : "暂无"}</span>
        <span>最近成功：{check.lastSuccessAt ? formatFullDateTime(check.lastSuccessAt) : "暂无"}</span>
      </div>)}</div>}
  </section>;
}
