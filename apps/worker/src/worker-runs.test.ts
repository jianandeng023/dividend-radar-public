import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { beginWorkerRun, cleanupDue, cleanupOperationalHistory, finishWorkerRun } from "./worker-runs.ts";
import { workerTaskStatus } from "../../api/src/services/worker-status.ts";

const databaseUrl = process.env.TEST_OPS_DATABASE_URL;
describe.skipIf(!databaseUrl)("isolated worker observability and retention", () => {
  const pool = new Pool({connectionString:databaseUrl});
  const userId = randomUUID(),stockId=randomUUID();
  beforeAll(async () => {
    await pool.query("insert into profiles(id,email) values($1,'ops-test@example.test')",[userId]);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,'998876','SH','运维保留测试')",[stockId]);
  });
  beforeEach(async () => { await pool.query("delete from worker_task_status"); await pool.query("delete from worker_runs"); });
  afterAll(async () => {
    await pool.query("delete from worker_task_status"); await pool.query("delete from worker_runs");
    await pool.query("delete from profiles where id=$1",[userId]);await pool.query("delete from stocks where id=$1",[stockId]);await pool.end();
  });
  it("shows unknown before first run, serializes fresh runs, and retains last success on failures", async () => {
    expect((await workerTaskStatus(pool)).every(run=>run.state==="unknown")).toBe(true);
    const id = (await beginWorkerRun(pool,"refresh-jobs",10000,60000))!;
    expect(await beginWorkerRun(pool,"refresh-jobs",10000,60000)).toBeNull();
    expect((await workerTaskStatus(pool)).find(run=>run.task==="refresh-jobs")?.state).toBe("running");
    await finishWorkerRun(pool,id,"ok",{done:2,userId:"private",message:"secret-key"},15);
    const success = (await workerTaskStatus(pool)).find(run=>run.task==="refresh-jobs")!;
    expect(success).toMatchObject({state:"ok",consecutiveFailures:0,detail:{done:2}});
    expect(success.lastSuccessAt).not.toBeNull();
    const partial = (await beginWorkerRun(pool,"refresh-jobs",10000,60000))!;
    await finishWorkerRun(pool,partial,"partial",{done:1,failed:1,message:"secret"},20);
    const failed = (await beginWorkerRun(pool,"refresh-jobs",10000,60000))!;
    await finishWorkerRun(pool,failed,"failed",{failed:1},21);
    const snapshot = (await workerTaskStatus(pool)).find(run=>run.task==="refresh-jobs")!;
    expect(snapshot).toMatchObject({state:"failed",consecutiveFailures:2,lastSuccessAt:success.lastSuccessAt});
    expect(JSON.stringify(snapshot)).not.toMatch(/secret|private/);
    expect((await workerTaskStatus(pool,Date.now()+61000)).find(run=>run.task==="refresh-jobs")?.state).toBe("stale");
  });
  it("marks hung runs as timed out and prevents their late completion from replacing a new run", async () => {
    const old=(await beginWorkerRun(pool,"notification-delivery",60000,1000))!;
    await pool.query("update worker_task_status set started_at=now()-interval '5 minutes' where task='notification-delivery'");
    expect((await workerTaskStatus(pool)).find(run=>run.task==="notification-delivery")?.state).toBe("timeout");
    const current=(await beginWorkerRun(pool,"notification-delivery",60000,1000))!;
    expect(current).not.toBe(old);
    await finishWorkerRun(pool,old,"ok",{sent:1},1);
    expect((await pool.query("select status from worker_runs where id=$1",[old])).rows[0].status).toBe("failed");
    expect((await workerTaskStatus(pool)).find(run=>run.task==="notification-delivery")).toMatchObject({state:"running",consecutiveFailures:1});
    await finishWorkerRun(pool,current,"ok",{sent:1},1);
    expect((await workerTaskStatus(pool)).find(run=>run.task==="notification-delivery")).toMatchObject({state:"ok",consecutiveFailures:0});
  });
  it("serializes a late completion racing timeout takeover without reversing the task lock order", async () => {
    const old=(await beginWorkerRun(pool,"refresh-jobs",10000,1000))!;
    await pool.query("update worker_task_status set started_at=now()-interval '5 minutes' where task='refresh-jobs'");
    const [,current] = await Promise.all([
      finishWorkerRun(pool,old,"ok",{done:1},1),
      beginWorkerRun(pool,"refresh-jobs",10000,1000),
    ]);
    expect(current).not.toBeNull();
    expect((await pool.query("select run_id::text,status from worker_task_status where task='refresh-jobs'")).rows[0])
      .toEqual({run_id:current,status:"running"});
    await finishWorkerRun(pool,current!,"ok",{done:1},1);
    expect((await workerTaskStatus(pool)).find(run=>run.task==="refresh-jobs")).toMatchObject({state:"ok",consecutiveFailures:0});
  });
  it("cleans only expired operational records in bounded batches and preserves live work and financial history", async () => {
    const now=new Date("2030-01-01T00:00:00Z");
    const current=(await beginWorkerRun(pool,"refresh-jobs",10000,60000))!;
    await finishWorkerRun(pool,current,"ok",{done:1},1);
    await pool.query("insert into worker_runs(task,status,created_at) select 'retention-test','ok','2000-01-01'::timestamptz from generate_series(1,4)");
    await pool.query("insert into refresh_jobs(user_id,kind,status,finished_at) select $1,'quotes','done','2000-01-01' from generate_series(1,4)",[userId]);
    await pool.query("insert into refresh_jobs(user_id,kind,status,started_at,finished_at) values($1,'quotes','pending',null,'2000-01-01'),($1,'dividends','running','2000-01-01','2000-01-01')",[userId]);
    await pool.query("insert into experience_events(user_id,event,created_at) select $1,'test','2000-01-01' from generate_series(1,4)",[userId]);
    await pool.query("insert into investment_accounts(user_id,stock_id) values($1,$2)",[userId,stockId]);
    const entry = await pool.query("insert into investment_entries(user_id,stock_id,request_id,kind,occurred_on,amount,created_at) values($1,$2,$3,'dividend','2000-01-01',100,'2000-01-01') returning id",[userId,stockId,randomUUID()]);
    const alert = await pool.query("insert into alert_history(user_id,stock_id,price,dividend_yield,sustainable_dps,message,quote_source,triggered_at) values($1,$2,10,0.05,0.5,'old business history','tencent','2000-01-01') returning id",[userId,stockId]);
    expect(await cleanupOperationalHistory(pool,{now,batchSize:2,maxBatches:1})).toEqual({deletedRuns:2,deletedRefreshJobs:2,deletedTelemetry:2});
    expect(await cleanupOperationalHistory(pool,{now,batchSize:2,maxBatches:10})).toEqual({deletedRuns:2,deletedRefreshJobs:2,deletedTelemetry:2});
    expect((await pool.query("select status from refresh_jobs where user_id=$1 order by status",[userId])).rows.map(row=>row.status)).toEqual(["pending","running"]);
    expect((await pool.query("select 1 from investment_entries where id=$1",[entry.rows[0].id])).rowCount).toBe(1);
    expect((await pool.query("select 1 from alert_history where id=$1",[alert.rows[0].id])).rowCount).toBe(1);
    expect((await pool.query("select 1 from worker_runs where id=$1",[current])).rowCount).toBe(1);
    expect(await cleanupDue(pool)).toBe(true);
    const cleanup=(await beginWorkerRun(pool,"maintenance-cleanup",86400000,300000))!;
    await finishWorkerRun(pool,cleanup,"ok",{deletedRuns:4},1);
    expect(await cleanupDue(pool)).toBe(false);
    await expect(cleanupOperationalHistory(pool,{batchSize:0})).rejects.toThrow("Invalid cleanup");
  });
});
