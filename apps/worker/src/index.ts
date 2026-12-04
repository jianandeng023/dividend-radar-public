import { Pool } from "pg";
import { monitorDividendYield } from "@dividend-radar/core/monitor";
import { createNotificationProvider } from "@dividend-radar/core/notification-providers";
import { FallbackQuoteProvider, SinaQuoteProvider, TencentQuoteProvider } from "@dividend-radar/core/providers/quote";
import { refreshDividends, refreshQuotes, type DividendDpsCache } from "./services/refresh.ts";
import { dispatchPendingDeliveries, type DeliveryProviderFactory } from "./delivery-dispatcher.ts";
import { dispatchRefreshJobs, type RefreshDispatchResult } from "./refresh-job-dispatcher.ts";
import { PostgresMonitorRepository } from "./monitor-repository.ts";
import { DedupeQuoteProvider } from "./dedupe-quote-provider.ts";
import { beginWorkerRun, recordWorkerCompletion, writeHeartbeat, cleanupDue, cleanupOperationalHistory } from "./worker-runs.ts";
import { classifyWorkerResult, WORKER_TASKS } from "@dividend-radar/core/worker-health";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const intervalMs = Number(process.env.MONITOR_INTERVAL_MS ?? "900000");
if (!Number.isSafeInteger(intervalMs) || intervalMs < 60000) throw new Error("MONITOR_INTERVAL_MS must be at least 60000");
const deliveryIntervalMs = Number(process.env.DELIVERY_INTERVAL_MS ?? "60000");
if (!Number.isSafeInteger(deliveryIntervalMs) || deliveryIntervalMs < 10000) throw new Error("DELIVERY_INTERVAL_MS must be at least 10000");
const refreshJobIntervalMs = Number(process.env.REFRESH_JOB_INTERVAL_MS ?? "10000");
if (!Number.isSafeInteger(refreshJobIntervalMs) || refreshJobIntervalMs < 5000) throw new Error("REFRESH_JOB_INTERVAL_MS must be at least 5000");
const heartbeatPath = process.env.WORKER_HEARTBEAT_PATH ?? "/tmp/dividend-radar-worker.heartbeat";

const pool = new Pool({ connectionString: databaseUrl, max: 5 });
let running = false;
let deliveryRunning = false;
let refreshRunning = false;
let stopping = false;

const deliveryProviderFactory: DeliveryProviderFactory = (channel, target) =>
  createNotificationProvider(channel, target, process.env.BARK_DEVICE_KEY);

async function runTask<T extends object>(task: string, work: () => Promise<T>): Promise<T | null> {
  const started = Date.now();
  const metadata = WORKER_TASKS.find((item) => item.task === task)!;
  const expectedInterval = task === "dividend-monitor" ? intervalMs : task === "notification-delivery" ? deliveryIntervalMs : task === "refresh-jobs" ? refreshJobIntervalMs : metadata.intervalMs;
  const id = await beginWorkerRun(pool, task, expectedInterval, metadata.timeoutMs);
  if (!id) { await writeHeartbeat(heartbeatPath); return null; }
  try {
    const result = await work();
    await recordWorkerCompletion(pool, id, classifyWorkerResult(result as Record<string, unknown>), result as Record<string, unknown>, Date.now() - started);
    await writeHeartbeat(heartbeatPath);
    return result;
  } catch (error) {
    await recordWorkerCompletion(pool, id, "failed", { errors: 1 }, Date.now() - started);
    await writeHeartbeat(heartbeatPath);
    throw error;
  }
}

async function runMonitor(): Promise<Record<string, unknown>> {
  if (running || stopping) return { skipped: true };
  running = true;
  const client = await pool.connect().catch((error) => {
    running = false;
    throw error;
  });
  let locked = false;
  try {
    const lock = await client.query<{ locked: boolean }>("select pg_try_advisory_lock(1827314705) as locked");
    locked = lock.rows[0].locked;
    if (!locked) {
      console.log("Monitor run skipped because another worker is running");
      return { skipped: true };
    }
    const users = await client.query<{ user_id: string }>("select user_id from watchlist_stocks where enabled union select user_id from positions");
    const dpsCache: DividendDpsCache = new Map();
    let dividendProcessed = 0, dividendSkipped = 0, dividendErrors = 0;
    for (const { user_id: userId } of users.rows) {
      try {
        const result = await refreshDividends(pool, userId, dpsCache);
        dividendProcessed += result.processed;
        dividendSkipped += result.skipped;
        dividendErrors += result.errors.length;
      } catch { dividendErrors++; }
    }
    // Stocks retained only in the ledger still need valuation quotes, without
    // enabling their old watchlist alerts again.
    let holdingQuoteErrors = 0;
    try { holdingQuoteErrors = (await refreshQuotes(pool, undefined, true)).errors?.length ?? 0; }
    catch { holdingQuoteErrors = 1; }
    const repository = new PostgresMonitorRepository(client);
    const provider = new DedupeQuoteProvider(new FallbackQuoteProvider(new TencentQuoteProvider(), new SinaQuoteProvider()));
    // Outbound notifications are queued in the same transaction as alert history;
    // the delivery dispatcher below owns sending, retries and dead-lettering.
    const result = await monitorDividendYield(repository, provider, undefined, { approachEnabled: true });
    // A planned lunch/holiday/closed session is a reference state, not an execution failure.
    const monitorErrors = result.errors.filter(error => error.code !== "outside_session").length;
    return {
      dividendUsers: users.rowCount ?? 0,
      dividendProcessed, dividendSkipped, dividendErrors, holdingQuoteErrors, monitorErrors,
      processed: result.processed,
      skipped: result.skipped,
      alertsRecorded: result.alertsRecorded,
      errors: monitorErrors + holdingQuoteErrors + dividendErrors,
    };
  } finally {
    if (locked) await client.query("select pg_advisory_unlock(1827314705)").catch(() => {});
    client.release();
    running = false;
  }
}

async function runDelivery() {
  if (deliveryRunning || stopping) {
    return { claimed: 0, sent: 0, failed: 0, dead: 0, skipped: 0 };
  }
  deliveryRunning = true;
  try {
    return await dispatchPendingDeliveries(pool, deliveryProviderFactory);
  } finally {
    deliveryRunning = false;
  }
}

async function runRefreshJobs(): Promise<RefreshDispatchResult> {
  if (refreshRunning || stopping) return { claimed: 0, done: 0, failed: 0, partial: 0, processed: 0, errors: 0 };
  refreshRunning = true;
  try {
    const cache: DividendDpsCache = new Map();
    return await dispatchRefreshJobs(pool, cache);
  } finally {
    refreshRunning = false;
  }
}

const activeRuns = new Set<Promise<void>>();
const activeTasks = new Set<string>();
function tracked<T extends object>(task: string, work: () => Promise<T>) {
  if (stopping || activeTasks.has(task)) return;
  activeTasks.add(task);
  const promise = runTask(task, work)
    .then((detail) => { console.log(JSON.stringify({ task, ...detail })); })
    .catch((error) => { console.error(`${task} failed`, error); });
  activeRuns.add(promise);
  void promise.finally(() => { activeRuns.delete(promise); activeTasks.delete(task); });
}

function scheduleCleanup() {
  if (stopping || activeTasks.has("maintenance-cleanup")) return;
  void cleanupDue(pool).then(due => { if (due) tracked("maintenance-cleanup", () => cleanupOperationalHistory(pool)); })
    .catch(error => console.error("cleanup schedule failed", error));
}

tracked("dividend-monitor", runMonitor);
tracked("notification-delivery", runDelivery);
tracked("refresh-jobs", runRefreshJobs);
scheduleCleanup();
const timer = setInterval(() => tracked("dividend-monitor", runMonitor), intervalMs);
const deliveryTimer = setInterval(() => tracked("notification-delivery", runDelivery), deliveryIntervalMs);
const refreshTimer = setInterval(() => tracked("refresh-jobs", runRefreshJobs), refreshJobIntervalMs);
const cleanupTimer = setInterval(scheduleCleanup, 3_600_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    clearInterval(timer);
    clearInterval(deliveryTimer);
    clearInterval(refreshTimer);
    clearInterval(cleanupTimer);
    void Promise.allSettled([...activeRuns])
      .finally(() => pool.end())
      .then(() => process.exit(0));
  });
}
