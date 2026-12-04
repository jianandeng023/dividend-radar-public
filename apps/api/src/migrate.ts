import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
const migrationsDirectory = fileURLToPath(new URL("../../../database/migrations/", import.meta.url));

try {
  const migrations = (await readdir(migrationsDirectory)).filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
  const client = await pool.connect();
  try {
    await client.query("create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const lock = await client.query<{ locked: boolean }>("select pg_try_advisory_lock(1827314704) as locked");
    if (!lock.rows[0].locked) throw new Error("Another schema migration is already running");
    try {
      for (const name of migrations) {
        const applied = await client.query("select 1 from public.schema_migrations where name = $1", [name]);
        if (applied.rowCount) continue;
        const sql = await readFile(path.join(migrationsDirectory, name), "utf8");
        try {
          await client.query("begin");
          await client.query(sql);
          await client.query("insert into public.schema_migrations (name) values ($1)", [name]);
          await client.query("commit");
          console.log(`Applied ${name}`);
        } catch (error) {
          await client.query("rollback");
          throw error;
        }
      }
    } finally {
      await client.query("select pg_advisory_unlock(1827314704)");
    }
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
