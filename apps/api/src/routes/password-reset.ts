import { createHash, randomBytes } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { Pool } from "pg";
import { passwordResetConfirmSchema, passwordResetRequestSchema } from "@dividend-radar/contracts";
import { hashPassword } from "../auth/password.ts";
import type { PasswordResetMailer } from "../auth/reset-mailer.ts";

const REQUEST_MESSAGE = "如果该邮箱已注册，将收到一封密码重置邮件。";
const TOKEN_LIFETIME_MINUTES = 30;
const REQUEST_COOLDOWN_SECONDS = 60;
const MAX_PENDING_REQUESTS = 20;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function sendResetLink(pool: Pool, mailer: PasswordResetMailer, email: string, origin: string): Promise<void> {
  const client = await pool.connect();
  let token: string | undefined;
  try {
    await client.query("begin");
    const result = await client.query<{ id: string }>(
      "select id from app_users where email = $1 for update",
      [email],
    );
    const user = result.rows[0];
    if (user) {
      await client.query("delete from password_reset_tokens where user_id = $1 and expires_at <= now()", [user.id]);
      const recent = await client.query(
        "select 1 from password_reset_tokens where user_id = $1 and created_at > now() - ($2::int * interval '1 second') limit 1",
        [user.id, REQUEST_COOLDOWN_SECONDS],
      );
      if (!recent.rowCount) {
        token = randomBytes(32).toString("base64url");
        await client.query(
          `insert into password_reset_tokens (user_id, token_hash, expires_at)
           values ($1, $2, now() + ($3::int * interval '1 minute'))`,
          [user.id, hashToken(token), TOKEN_LIFETIME_MINUTES],
        );
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  if (token) {
    const url = new URL("/reset-password", origin);
    url.hash = `token=${token}`;
    await mailer.send(email, url.toString());
  }
}

export function passwordResetRoutes(pool: Pool, mailer: PasswordResetMailer | null, requireOrigin: RequestHandler) {
  const router = Router();
  const requestLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });
  const confirmLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false });
  let pending = 0;

  router.post("/request", requireOrigin, requestLimiter, (req, res) => {
    const parsed = passwordResetRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "请输入有效的邮箱地址" });
      return;
    }
    if (!mailer) {
      res.status(503).json({ error: "密码重置邮件尚未配置，请联系站点管理员" });
      return;
    }
    const origin = req.get("origin")!;
    if (pending < MAX_PENDING_REQUESTS) {
      pending += 1;
      setImmediate(() => {
        void sendResetLink(pool, mailer, parsed.data.email, origin)
          .catch(() => console.error("Password reset delivery failed"))
          .finally(() => { pending -= 1; });
      });
    }
    res.status(202).json({ message: REQUEST_MESSAGE });
  });

  router.post("/confirm", requireOrigin, confirmLimiter, async (req, res) => {
    const parsed = passwordResetConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "重置链接或新密码无效" });
      return;
    }
    const tokenHash = hashToken(parsed.data.token);
    const candidate = await pool.query(
      "select 1 from password_reset_tokens where token_hash = $1 and expires_at > now()",
      [tokenHash],
    );
    if (!candidate.rowCount) {
      res.status(400).json({ error: "重置链接无效或已过期，请重新申请" });
      return;
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const client = await pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query<{ user_id: string }>(
        `select t.user_id from password_reset_tokens t join app_users u on u.id = t.user_id
          where t.token_hash = $1 and t.expires_at > now() for update of u`,
        [tokenHash],
      );
      const userId = locked.rows[0]?.user_id;
      if (!userId) {
        await client.query("rollback");
        res.status(400).json({ error: "重置链接无效或已过期，请重新申请" });
        return;
      }
      const consumed = await client.query(
        "delete from password_reset_tokens where token_hash = $1 and user_id = $2 and expires_at > now() returning id",
        [tokenHash, userId],
      );
      if (!consumed.rowCount) {
        await client.query("rollback");
        res.status(400).json({ error: "重置链接无效或已过期，请重新申请" });
        return;
      }
      await client.query("update app_users set password_hash = $1, auth_version = auth_version + 1 where id = $2", [passwordHash, userId]);
      await client.query("delete from password_reset_tokens where user_id = $1", [userId]);
      await client.query("delete from app_sessions where sess::jsonb ->> 'userId' = $1::text", [userId]);
      await client.query("commit");
      res.json({ message: "密码已重置，请使用新密码登录" });
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });
  return router;
}
