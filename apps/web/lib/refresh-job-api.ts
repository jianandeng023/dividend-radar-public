import { refreshJobSchema, type RefreshJob, type RefreshJobKind } from "@dividend-radar/contracts";
import { apiRequest } from "./api-client";

export async function createRefreshJob(kind: RefreshJobKind): Promise<string> {
  const payload = await apiRequest<{ jobId: string }>("/api/refresh/jobs", "POST", { kind });
  return payload.jobId;
}

export async function getRefreshJob(jobId: string, signal?: AbortSignal): Promise<RefreshJob> {
  return refreshJobSchema.parse(
    await apiRequest<unknown>(`/api/refresh/jobs/${encodeURIComponent(jobId)}`, "GET", undefined, { signal }),
  );
}

/** Keep the existing UI contract: wait for the queued job, but never block an HTTP handler. */
export async function runRefreshJob<T>(kind: RefreshJobKind, timeoutMs = 120_000): Promise<T> {
  const jobId = await createRefreshJob(kind);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await getRefreshJob(jobId);
    if (job.status === "done") return job.result as T;
    if (job.status === "failed") throw new Error(job.error ?? "刷新任务失败");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("刷新任务超时，请稍后重试");
}
