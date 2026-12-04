import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { telemetryEventSchema } from "@dividend-radar/contracts";

export function telemetryRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();
  router.use(requireOrigin);

  router.post("/", async (req, res) => {
    const parsed = telemetryEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "事件格式无效" });
      return;
    }
    await pool.query(
      "insert into experience_events (user_id, event, properties) values ($1, $2, $3::jsonb)",
      [req.session.userId, parsed.data.event, JSON.stringify(parsed.data.properties ?? {})],
    );
    res.status(204).end();
  });

  return router;
}
