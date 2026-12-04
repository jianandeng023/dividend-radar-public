import { Pool } from "pg";
import { createApp } from "./app.ts";
import { createPasswordResetMailer } from "./auth/reset-mailer.ts";

const databaseUrl = process.env.DATABASE_URL;
const sessionSecret = process.env.SESSION_SECRET;
const appOrigin = process.env.APP_ORIGIN;
const appOrigins = (process.env.APP_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
if (!databaseUrl || !sessionSecret || !appOrigin) {
  throw new Error("DATABASE_URL, SESSION_SECRET and APP_ORIGIN are required");
}

const port = Number(process.env.PORT ?? "3001");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT is invalid");
const host = process.env.HOST ?? "127.0.0.1";
const pool = new Pool({ connectionString: databaseUrl, max: 10 });
const app = createApp({
  pool, sessionSecret, appOrigin, appOrigins, secureCookies: appOrigin.startsWith("https://"),
  passwordResetMailer: createPasswordResetMailer(process.env),
});
const server = app.listen(port, host, () => console.log(`API listening on ${host}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => void pool.end().then(() => process.exit(0)));
  });
}
