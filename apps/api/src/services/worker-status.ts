import type { Pool } from "pg";
import { safeWorkerDetail, workerRunSummary, WORKER_TASKS, type WorkerRunStatus } from "@dividend-radar/core/worker-health";

interface TaskStatusRow {
  task: string; status: WorkerRunStatus; detail: Record<string, unknown>; duration_ms: number;
  started_at: Date; finished_at: Date | null; last_success_at: Date | null; consecutive_failures: number;
  expected_interval_ms: number; timeout_ms: number;
}

export async function workerTaskStatus(pool: Pool, now = Date.now()) {
  const result = await pool.query<TaskStatusRow>(`select task,status,detail,duration_ms,started_at,finished_at,last_success_at,
    consecutive_failures,expected_interval_ms,timeout_ms from worker_task_status where task=any($1::text[])`,
    [WORKER_TASKS.map(item => item.task)]);
  return WORKER_TASKS.map(definition => {
    const row = result.rows.find(item => item.task === definition.task);
    if (!row) return {task:definition.task,status:"unknown" as const,state:"unknown" as const,detail:{},durationMs:0,
      createdAt:null,startedAt:null,finishedAt:null,lastSuccessAt:null,consecutiveFailures:0,stale:false,summary:"尚未取得运行记录"};
    const startedAt = new Date(row.started_at).toISOString();
    const finishedAt = row.finished_at ? new Date(row.finished_at).toISOString() : null;
    const observedAt = Date.parse(finishedAt ?? startedAt);
    const timeout = row.status === "running" && now - Date.parse(startedAt) > row.timeout_ms;
    const stale = row.status !== "running" && now - observedAt > Math.max(row.expected_interval_ms * 3,60_000);
    const detail = safeWorkerDetail(row.detail ?? {});
    return {task:definition.task,status:row.status,state:timeout?"timeout" as const:stale?"stale" as const:row.status,
      detail,durationMs:row.status === "running" ? Math.max(0,now-Date.parse(startedAt)):Number(row.duration_ms),
      createdAt:finishedAt ?? startedAt,startedAt,finishedAt,
      lastSuccessAt:row.last_success_at ? new Date(row.last_success_at).toISOString():null,
      consecutiveFailures:Number(row.consecutive_failures),stale:stale||timeout,
      summary:timeout?"任务超过预期执行时间，请检查后台进程":stale?"任务长时间未更新，请检查后台服务":workerRunSummary(row.status,detail)};
  });
}
