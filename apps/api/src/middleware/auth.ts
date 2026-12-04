import type { RequestHandler } from "express";
import type { Pool } from "pg";

export function requireUser(pool: Pool): RequestHandler {
  return async (req, res, next) => {
    if (!req.session.userId) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    const result = await pool.query<{ auth_version: number }>("select auth_version from app_users where id = $1", [req.session.userId]);
    if (result.rowCount !== 1 || result.rows[0].auth_version !== (req.session.authVersion ?? 0)) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    next();
  };
}
