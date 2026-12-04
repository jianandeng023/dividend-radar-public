import { Router } from "express";
import type { Pool } from "pg";
import { protectionStatus } from "../services/protection-status.ts";
import { workerTaskStatus } from "../services/worker-status.ts";

/** Worker runs are global operational info; all user-scoped counts stay isolated. */
export function systemRoutes(pool: Pool) {
  const router = Router();
  router.get("/protection", async (_req, res) => {
    res.set("Cache-Control", "private, no-store").json({ checks: await protectionStatus() });
  });
  router.get("/status", async (req, res) => {
    const userId = req.session.userId!;
    const [runs, deliveries, refreshes] = await Promise.all([
      workerTaskStatus(pool),
      pool.query<{ failures: number; dead: number }>(
        `select count(*) filter (where status = 'failed')::int as failures,
                count(*) filter (where status = 'dead')::int as dead
           from public.notification_deliveries where user_id = $1`, [userId],
      ),
      pool.query<{ count: number }>(
        "select count(*)::int as count from public.refresh_jobs where user_id = $1 and status in ('pending', 'running')",
        [userId],
      ),
    ]);

    res.set("Cache-Control", "private, no-store").json({
      runs,
      deliveryFailures: deliveries.rows[0].failures,
      deliveryDead: deliveries.rows[0].dead,
      pendingRefreshes: refreshes.rows[0].count,
    });
  });
  return router;
}
