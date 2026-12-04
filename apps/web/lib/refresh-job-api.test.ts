import { afterEach, describe, expect, it, vi } from "vitest";
import { runRefreshJob } from "./refresh-job-api.ts";
import { refreshQuoteSnapshots } from "./quote-api.ts";

const JOB = "44444444-4444-4444-8444-444444444444";

afterEach(() => vi.unstubAllGlobals());

function mockFetch(steps: Array<{ status: number; body: unknown }>) {
  let index = 0;
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => {
    const step = steps[Math.min(index++, steps.length - 1)];
    return {
      ok: step.status >= 200 && step.status < 300,
      status: step.status,
      json: async () => step.body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function job(status: "pending" | "done" | "failed", overrides: Record<string, unknown> = {}) {
  return {
    id: JOB,
    kind: "quotes",
    status,
    result: null,
    error: null,
    createdAt: "2026-11-06T01:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

describe("runRefreshJob", () => {
  it("enqueues a job and returns its result once done", async () => {
    const fetchMock = mockFetch([
      { status: 202, body: { jobId: JOB } },
      { status: 200, body: job("done", { result: { processed: 2, quotes: [] } }) },
    ]);

    await expect(runRefreshJob("quotes")).resolves.toEqual({ processed: 2, quotes: [] });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/refresh/jobs");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/refresh/jobs/${JOB}`);
  });

  it("surfaces job failures as errors", async () => {
    mockFetch([
      { status: 202, body: { jobId: JOB } },
      { status: 200, body: job("failed", { error: "行情源不可达" }) },
    ]);
    await expect(runRefreshJob("quotes")).rejects.toThrow("行情源不可达");
  });

  it("passes missing-symbol details through the manual quote refresh response", async () => {
    const result = {
      processed: 1,
      quotes: [{ symbol: "600519.SH", price: 10, source: "tencent", timestamp: "2026-11-06T01:00:00.000Z" }],
      errors: [{ symbol: "000001.SZ", message: "行情暂不可用" }],
    };
    mockFetch([
      { status: 202, body: { jobId: JOB } },
      { status: 200, body: job("done", { result }) },
    ]);

    await expect(refreshQuoteSnapshots()).resolves.toEqual(result);
  });
});
