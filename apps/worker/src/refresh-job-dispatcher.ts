import type { Pool } from "pg";
import { refreshDividends, refreshQuotes, type DividendDpsCache } from "./services/refresh.ts";

interface ClaimedJob {
  id: string;
  kind: "quotes" | "dividends";
  user_id: string;
}

export interface RefreshDispatchResult {
  claimed: number;
  done: number;
  failed: number;
  partial: number;
  processed: number;
  errors: number;
}

export interface RefreshDispatchOptions {
  batchSize?: number;
  staleMinutes?: number;
}

export async function dispatchRefreshJobs(
  pool: Pool,
  dpsCache?: DividendDpsCache,
  options: RefreshDispatchOptions = {},
): Promise<RefreshDispatchResult> {
  const result: RefreshDispatchResult = { claimed: 0, done: 0, failed: 0, partial: 0, processed: 0, errors: 0 };

  await pool.query(
    `update public.refresh_jobs
        set status = 'failed', error = '执行超时', finished_at = now()
      where status = 'running' and started_at < now() - ($1::int * interval '1 minute')`,
    [options.staleMinutes ?? 10],
  );

  const client = await pool.connect();
  let jobs: ClaimedJob[];
  try {
    await client.query("begin");
    const rows = await client.query<ClaimedJob>(
      `select id, kind, user_id from public.refresh_jobs
        where status = 'pending' order by created_at limit $1 for update skip locked`,
      [options.batchSize ?? 5],
    );
    jobs = rows.rows;
    if (jobs.length > 0) {
      await client.query(
        "update public.refresh_jobs set status = 'running', started_at = now() where id = any($1::uuid[])",
        [jobs.map((job) => job.id)],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }

  result.claimed = jobs.length;
  for (const job of jobs) {
    try {
      const payload = job.kind === "quotes"
        ? await refreshQuotes(pool, job.user_id)
        : await refreshDividends(pool, job.user_id, dpsCache);
      const payloadErrors = payload.errors?.length ?? 0;
      await pool.query(
        "update public.refresh_jobs set status = 'done', result = $2::jsonb, finished_at = now() where id = $1",
        [job.id, JSON.stringify(payload)],
      );
      result.processed += payload.processed;
      result.errors += payloadErrors;
      if (payloadErrors) result.partial += 1;
      else result.done += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "刷新任务执行失败";
      await pool.query(
        "update public.refresh_jobs set status = 'failed', error = $2, finished_at = now() where id = $1",
        [job.id, message],
      );
      result.failed += 1;
    }
  }
  return result;
}
