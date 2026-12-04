import { writeFile } from "node:fs/promises";
import type { Pool } from "pg";
import { safeWorkerDetail, type WorkerRunStatus } from "@dividend-radar/core/worker-health";

/** A per-task lease also prevents a restarted worker from masking a fresh active run. */
export async function beginWorkerRun(pool: Pool, task: string, intervalMs: number, timeoutMs: number): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtextextended('worker-task:' || $1::text, 0))", [task]);
    const previous = await client.query<{run_id: string | null; active: boolean; status: string}>(
      `select run_id,status,status='running' and started_at > now()-timeout_ms*interval '1 millisecond' as active
       from worker_task_status where task=$1 for update`, [task]);
    if (previous.rows[0]?.active) { await client.query("rollback"); return null; }
    if (previous.rows[0]?.status === "running") {
      await client.query("update worker_runs set status='failed',finished_at=now() where id=$1 and status='running'", [previous.rows[0].run_id]);
      await client.query("update worker_task_status set consecutive_failures=consecutive_failures+1 where task=$1", [task]);
    }
    const run = await client.query<{id:string}>("insert into worker_runs(task,status) values($1,'running') returning id::text", [task]);
    const id = run.rows[0].id;
    await client.query(`insert into worker_task_status(task,run_id,status,started_at,expected_interval_ms,timeout_ms)
      values($1,$2,'running',now(),$3,$4) on conflict(task) do update set
        run_id=excluded.run_id,status='running',detail='{}'::jsonb,duration_ms=0,started_at=now(),finished_at=null,
        expected_interval_ms=excluded.expected_interval_ms,timeout_ms=excluded.timeout_ms`, [task,id,intervalMs,timeoutMs]);
    await client.query("commit");
    return id;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally { client.release(); }
}

export async function finishWorkerRun(pool: Pool, id: string, status: Exclude<WorkerRunStatus,"running">,
  detail: Record<string, unknown>, durationMs: number): Promise<void> {
  const safe = JSON.stringify(safeWorkerDetail(detail));
  const duration = Math.min(2_147_483_647, Math.max(0, Math.round(durationMs)));
  const client = await pool.connect();
  try {
    await client.query("begin");
    const owner = await client.query<{task:string}>("select task from worker_runs where id=$1",[id]);
    if (!owner.rowCount) { await client.query("rollback"); return; }
    // Same lock order as beginWorkerRun: task advisory lock, history, task summary.
    // A completion racing timeout takeover cannot deadlock on opposite row locks.
    await client.query("select pg_advisory_xact_lock(hashtextextended('worker-task:' || $1::text, 0))",[owner.rows[0].task]);
    // A timed-out stale run may have been replaced. Its late completion cannot
    // overwrite the replacement or turn a historical timeout into a success.
    const result = await client.query<{task:string}>(`update worker_runs set status=$2,detail=$3::jsonb,duration_ms=$4,finished_at=now()
      where id=$1 and status='running' returning task`, [id,status,safe,duration]);
    if (result.rowCount) await client.query(`update worker_task_status set status=$2,detail=$3::jsonb,duration_ms=$4,finished_at=now(),
      last_success_at=case when $2='ok' then now() else last_success_at end,
      consecutive_failures=case when $2='ok' then 0 else consecutive_failures+1 end where run_id=$1`,[id,status,safe,duration]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally { client.release(); }
}

/** Completion telemetry failure must not retry an otherwise completed business task. */
export async function recordWorkerCompletion(pool: Pool, id: string, status: Exclude<WorkerRunStatus,"running">,
  detail: Record<string, unknown>, durationMs: number): Promise<void> {
  try { await finishWorkerRun(pool,id,status,detail,durationMs); }
  catch (error) { console.error("worker run completion failed", error); }
}

export async function cleanupDue(pool: Pool): Promise<boolean> {
  const result = await pool.query<{due:boolean}>(`select not exists(select 1 from worker_task_status
    where task='maintenance-cleanup' and last_success_at > now()-interval '1 day') as due`);
  return result.rows[0].due;
}

export async function cleanupOperationalHistory(pool: Pool, options: {batchSize?:number; maxBatches?:number; now?:Date} = {}) {
  const batchSize = options.batchSize ?? 1000;
  const maxBatches = options.maxBatches ?? 20;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5000 || !Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 100) {
    throw new RangeError("Invalid cleanup batch limits");
  }
  const now = options.now ?? new Date();
  const rules = [
    {key:"deletedRuns",sql:`delete from worker_runs where id in(select id from worker_runs
      where status<>'running' and created_at<$1 and id not in(select run_id from worker_task_status where run_id is not null)
      order by created_at,id limit $2)`,days:30},
    {key:"deletedRefreshJobs",sql:`delete from refresh_jobs where id in(select id from refresh_jobs
      where status in('done','failed') and finished_at<$1 order by finished_at,id limit $2)`,days:7},
    {key:"deletedTelemetry",sql:`delete from experience_events where id in(select id from experience_events
      where created_at<$1 order by created_at,id limit $2)`,days:90},
  ];
  const result: Record<string, number> = {deletedRuns:0,deletedRefreshJobs:0,deletedTelemetry:0};
  for (const rule of rules) for (let batch=0;batch<maxBatches;batch++) {
    const deleted = await pool.query(rule.sql,[new Date(now.getTime()-rule.days*86_400_000),batchSize]);
    result[rule.key] += deleted.rowCount ?? 0;
    if ((deleted.rowCount ?? 0)<batchSize) break;
  }
  return result;
}

export async function writeHeartbeat(path: string): Promise<void> {
  try {
    await writeFile(path, new Date().toISOString(), "utf8");
  } catch (error) {
    console.error("worker heartbeat failed", error);
  }
}
