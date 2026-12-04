import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import sharp from "sharp";
import { updateProfileSchema } from "@dividend-radar/contracts";

const MAX_AVATAR_BYTES = 512 * 1024;
const MAX_AVATAR_PIXELS = 16_000_000;
const AVATAR_PATTERN = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

interface ProfileRow {
  id: string;
  email: string;
  displayName: string | null;
  avatar: Buffer | null;
}

export async function loadProfile(pool: Pool, userId: string) {
  const result = await pool.query<ProfileRow>(
    `select u.id, u.email, p.display_name as "displayName", p.avatar
       from app_users u join profiles p on p.id = u.id where u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  return row ? {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    avatar: row.avatar ? `data:image/webp;base64,${row.avatar.toString("base64")}` : null,
  } : null;
}

async function encodeAvatar(dataUrl: string): Promise<Buffer> {
  const match = dataUrl.match(AVATAR_PATTERN);
  if (!match) throw new Error("头像格式无效");
  const data = Buffer.from(match[2], "base64");
  if (data.length === 0 || data.length > MAX_AVATAR_BYTES || data.toString("base64") !== match[2]) {
    throw new Error("头像大小或格式无效");
  }
  const image = sharp(data, { limitInputPixels: MAX_AVATAR_PIXELS, failOn: "warning" });
  const metadata = await image.metadata();
  if (metadata.format !== match[1] || !metadata.width || !metadata.height ||
      metadata.width * metadata.height > MAX_AVATAR_PIXELS || (metadata.pages ?? 1) !== 1) {
    throw new Error("头像格式无效");
  }
  const output = await image.rotate().resize(256, 256, { fit: "cover" }).webp({ quality: 80 }).toBuffer();
  if (output.length > 262144) throw new Error("头像太大");
  return output;
}

export function profileRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();
  router.get("/", async (req, res) => {
    const user = await loadProfile(pool, req.session.userId!);
    if (!user) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    res.set("Cache-Control", "private, no-store").json({ user });
  });

  router.patch("/", requireOrigin, async (req, res) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "个人资料无效，请检查昵称和头像" });
      return;
    }
    const { displayName, avatar } = parsed.data;
    let encoded: Buffer | null = null;
    if (typeof avatar === "string") {
      try {
        encoded = await encodeAvatar(avatar);
      } catch {
        res.status(400).json({ error: "头像无效，请选择不超过 512 KB 的 JPEG、PNG 或 WebP 图片" });
        return;
      }
    }
    const result = await pool.query(
      `update profiles set
         display_name = case when $1 then $2 else display_name end,
         avatar = case when $3 then $4 else avatar end
       where id = $5 returning id`,
      [displayName !== undefined, displayName ?? null, avatar !== undefined, encoded, req.session.userId],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: "个人资料不存在" });
      return;
    }
    const user = await loadProfile(pool, req.session.userId!);
    if (!user) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    res.set("Cache-Control", "private, no-store").json({ user });
  });
  return router;
}
