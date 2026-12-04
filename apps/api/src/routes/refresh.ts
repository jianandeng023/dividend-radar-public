import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { createRefreshJobSchema } from "@dividend-radar/contracts";

interface JobRow {
  id: string;
  kind: string;
  status: string;
  result: unknown;
  error: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

function iso(value: Date | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function toJob(row: JobRow) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    result: row.result ?? null,
    error: row.error ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

export function refreshRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();

  // Enqueue instead of running third-party calls inside the HTTP request.
  router.post("/jobs", requireOrigin, async (req, res) => {
    const parsed = createRefreshJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "刷新类型无效" });
      return;
    }
    const userId = req.session.userId!;
    const kind = parsed.data.kind;
    const findActive = () => pool.query<{ id: string }>(
      "select id from refresh_jobs where user_id = $1 and kind = $2 and status in ('pending', 'running') order by created_at desc limit 1",
      [userId, kind],
    );
    const existing = await findActive();
    if (existing.rowCount) {
      res.status(202).json({ jobId: existing.rows[0].id });
      return;
    }
    try {
      const inserted = await pool.query<{ id: string }>(
        "insert into refresh_jobs (user_id, kind) values ($1, $2) returning id", [userId, kind],
      );
      res.status(202).json({ jobId: inserted.rows[0].id });
    } catch (error) {
      // A concurrent click created the same job; reuse it instead of failing.
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        const raced = await findActive();
        if (raced.rowCount) {
          res.status(202).json({ jobId: raced.rows[0].id });
          return;
        }
      }
      throw error;
    }
  });

  router.get("/jobs/:jobId", async (req, res) => {
    const result = await pool.query<JobRow>(
      "select id, kind, status, result, error, created_at, started_at, finished_at from refresh_jobs where id = $1 and user_id = $2",
      [req.params.jobId, req.session.userId],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: "刷新任务不存在" });
      return;
    }
    res.json(toJob(result.rows[0]));
  });

  return router;
}
