import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { hashPassword, verifyPassword } from "./auth/password.ts";
import type { Pool } from "pg";
import { watchlistRoutes } from "./routes/watchlists.ts";
import { dashboardRoutes } from "./routes/dashboard.ts";
import { dividendRoutes } from "./routes/dividends.ts";
import { investmentRoutes } from "./routes/investments.ts";
import { portfolioRoutes } from "./routes/portfolio.ts";
import { refreshRoutes } from "./routes/refresh.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { telemetryRoutes } from "./routes/telemetry.ts";
import { systemRoutes } from "./routes/system.ts";
import { loadProfile, profileRoutes } from "./routes/profile.ts";
import { passwordResetRoutes } from "./routes/password-reset.ts";
import { dividendReceivableRoutes } from "./routes/dividend-receivables.ts";
import type { PasswordResetMailer } from "./auth/reset-mailer.ts";
import { requireUser } from "./middleware/auth.ts";
import { loginSchema, registrationSchema, type Credentials } from "@dividend-radar/contracts";

declare module "express-session" {
  interface SessionData {
    userId?: string;
    authVersion?: number;
  }
}

export interface AppConfig {
  pool: Pool;
  sessionSecret: string;
  appOrigin: string;
  appOrigins?: string[];
  secureCookies: boolean;
  passwordResetMailer?: PasswordResetMailer | null;
}

function parseCredentials(body: unknown, schema: typeof registrationSchema | typeof loginSchema): Credentials | null {
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

export function createApp(config: AppConfig) {
  if (Buffer.byteLength(config.sessionSecret) < 32) throw new Error("SESSION_SECRET must contain at least 32 bytes");
  const allowedOrigins = new Set([config.appOrigin, ...(config.appOrigins ?? [])]);
  for (const allowedOrigin of allowedOrigins) {
    let origin: URL;
    try {
      origin = new URL(allowedOrigin);
    } catch {
      throw new Error("APP_ORIGINS must contain valid HTTP or HTTPS origins");
    }
    if (origin.origin !== allowedOrigin || !["http:", "https:"].includes(origin.protocol)) {
      throw new Error("APP_ORIGINS must contain HTTP or HTTPS origins without paths");
    }
  }
  const primaryOrigin = new URL(config.appOrigin);
  if (config.secureCookies && primaryOrigin.protocol !== "https:") throw new Error("Secure cookies require an HTTPS APP_ORIGIN");

  const app = express();
  const PgStore = connectPgSimple(session);
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use("/api/profile", express.json({ limit: "700kb" }));
  app.use("/api/investments/import", express.json({ limit: "1mb" }));
  app.use(express.json({ limit: "16kb" }));
  app.use(session({
    store: new PgStore({ pool: config.pool, tableName: "app_sessions", createTableIfMissing: false }),
    secret: config.sessionSecret,
    name: "dividend.sid",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "strict", secure: config.secureCookies ? true : "auto", maxAge: 7 * 24 * 60 * 60 * 1000 },
  }));

  const requireOrigin: RequestHandler = (req, res, next) => {
    if (!allowedOrigins.has(req.get("origin") ?? "")) {
      res.status(403).json({ error: "请求来源无效" });
      return;
    }
    next();
  };
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false });

  app.get("/api/health", async (_req, res) => {
    await config.pool.query("select 1");
    res.json({ ok: true });
  });

  app.post("/api/auth/register", requireOrigin, authLimiter, async (req, res) => {
    const credentials = parseCredentials(req.body, registrationSchema);
    if (!credentials) {
      res.status(400).json({ error: "邮箱无效或密码长度不符合要求" });
      return;
    }
    const passwordHash = await hashPassword(credentials.password);
    const client = await config.pool.connect();
    try {
      await client.query("begin");
      const result = await client.query<{ id: string }>(
        "insert into profiles (id, email) values (gen_random_uuid(), $1) returning id", [credentials.email],
      );
      await client.query("insert into app_users (id, email, password_hash) values ($1, $2, $3)", [result.rows[0].id, credentials.email, passwordHash]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "该邮箱已注册" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
    res.status(201).json({ message: "注册成功，请登录" });
  });

  app.post("/api/auth/login", requireOrigin, authLimiter, async (req, res) => {
    const credentials = parseCredentials(req.body, loginSchema);
    if (!credentials) {
      res.status(401).json({ error: "邮箱或密码错误" });
      return;
    }
    const result = await config.pool.query<{ id: string; email: string; password_hash: string | null; auth_version: number }>(
      "select id, email, password_hash, auth_version from app_users where email = $1", [credentials.email],
    );
    const user = result.rows[0];
    if (!user?.password_hash || !(await verifyPassword(user.password_hash, credentials.password))) {
      res.status(401).json({ error: "邮箱或密码错误" });
      return;
    }
    if (!user.password_hash.startsWith("$argon2")) {
      const upgradedHash = await hashPassword(credentials.password);
      await config.pool.query("update app_users set password_hash = $1 where id = $2 and password_hash = $3", [upgradedHash, user.id, user.password_hash]);
    }
    await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
    req.session.userId = user.id;
    req.session.authVersion = user.auth_version;
    await new Promise<void>((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
    const profile = await loadProfile(config.pool, user.id);
    if (!profile) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    res.set("Cache-Control", "private, no-store").json({ user: profile });
  });

  app.get("/api/auth/session", requireUser(config.pool), async (req, res) => {
    const user = await loadProfile(config.pool, req.session.userId!);
    if (!user) {
      res.status(401).json({ error: "请先登录" });
      return;
    }
    res.set("Cache-Control", "private, no-store").json({ user });
  });

  app.post("/api/auth/logout", requireOrigin, async (req, res) => {
    await new Promise<void>((resolve, reject) => req.session.destroy((error) => error ? reject(error) : resolve()));
    res.clearCookie("dividend.sid", { httpOnly: true, sameSite: "strict", secure: config.secureCookies || req.secure });
    res.status(204).end();
  });

  app.use("/api/auth/password-reset", passwordResetRoutes(config.pool, config.passwordResetMailer ?? null, requireOrigin));
  app.use("/api/watchlists", requireUser(config.pool), watchlistRoutes(config.pool, requireOrigin));
  app.use("/api/profile", requireUser(config.pool), profileRoutes(config.pool, requireOrigin));
  app.use("/api/dashboard", requireUser(config.pool), dashboardRoutes(config.pool));
  app.use("/api/dividends", requireUser(config.pool), dividendRoutes(config.pool));
  app.use("/api/investments/receivables", requireUser(config.pool), dividendReceivableRoutes(config.pool, requireOrigin));
  app.use("/api/investments", requireUser(config.pool), investmentRoutes(config.pool, requireOrigin));
  app.use("/api/portfolio", requireUser(config.pool), portfolioRoutes(config.pool, requireOrigin));
  app.use("/api/refresh", requireUser(config.pool), refreshRoutes(config.pool, requireOrigin));
  app.use("/api/notifications", requireUser(config.pool), notificationRoutes(config.pool, requireOrigin));
  app.use("/api/telemetry", requireUser(config.pool), telemetryRoutes(config.pool, requireOrigin));
  app.use("/api/system", requireUser(config.pool), systemRoutes(config.pool));

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
      res.status(413).json({ error: "请求内容过大" });
      return;
    }
    if (error instanceof SyntaxError && "body" in error) {
      res.status(400).json({ error: "请求格式无效" });
      return;
    }
    console.error("API request failed", error);
    res.status(500).json({ error: "服务暂时不可用" });
  };
  app.use(handleError);
  return app;
}
