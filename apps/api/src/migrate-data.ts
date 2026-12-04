import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";
import { watchlistGroupPalette } from "./services/watchlist-colors.ts";

const exportFile = process.env.LEGACY_EXPORT_FILE;
const targetUrl = process.env.DATABASE_URL;
if (!exportFile || !targetUrl) throw new Error("LEGACY_EXPORT_FILE and DATABASE_URL are required");

interface CopyStep { table: string; columns: readonly string[] }
interface LegacyExport {
  version: 1;
  users: Array<{ id: string; email: string; password_hash: string | null }>;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const steps: readonly CopyStep[] = [
  { table: "profiles", columns: ["id", "email", "created_at"] },
  { table: "stocks", columns: ["id", "symbol", "exchange", "name", "sector", "created_at", "updated_at"] },
  { table: "watchlists", columns: ["id", "user_id", "name", "sort_order", "color", "created_at", "updated_at"] },
  { table: "watchlist_stocks", columns: ["id", "user_id", "watchlist_id", "stock_id", "enabled", "sort_order", "created_at", "updated_at"] },
  { table: "dividend_profiles", columns: ["id", "user_id", "stock_id", "auto_dps", "sustainable_dps", "dps_source", "dps_note", "dps_updated_at", "created_at", "updated_at"] },
  { table: "buy_levels", columns: ["id", "user_id", "stock_id", "name", "target_yield", "target_amount", "sort_order", "enabled", "created_at", "updated_at"] },
  { table: "positions", columns: ["id", "user_id", "stock_id", "shares", "average_cost", "target_amount", "note", "updated_at"] },
  { table: "alert_states", columns: ["id", "user_id", "stock_id", "buy_level_id", "state", "last_yield", "last_triggered_at", "rearmed_at", "updated_at"] },
  { table: "alert_history", columns: ["id", "user_id", "stock_id", "buy_level_id", "price", "dividend_yield", "sustainable_dps", "message", "quote_source", "triggered_at", "read_at"] },
  { table: "quote_snapshots", columns: ["id", "stock_id", "price", "quote_source", "quoted_at", "created_at"] },
];
const batchSize = 300;

// Keep decimal values as strings so JavaScript cannot round PostgreSQL numerics.
function parseExport(text: string): LegacyExport {
  let quotedNumbers = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length;) {
    const char = text[index];
    if (inString) {
      quotedNumbers += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      quotedNumbers += char;
      index += 1;
      continue;
    }
    if (char === "-" || (char >= "0" && char <= "9")) {
      const match = text.slice(index).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (match) {
        quotedNumbers += /[.eE]/.test(match[0]) ? JSON.stringify(match[0]) : match[0];
        index += match[0].length;
        continue;
      }
    }
    quotedNumbers += char;
    index += 1;
  }
  const parsed: unknown = JSON.parse(quotedNumbers);
  if (!parsed || typeof parsed !== "object") throw new Error("Legacy export must be a JSON object");
  const data = parsed as Partial<LegacyExport>;
  if (data.version !== 1 || !Array.isArray(data.users) || !data.tables || typeof data.tables !== "object") {
    throw new Error("Legacy export must use version 1 and contain users and tables");
  }
  for (const { table } of steps) {
    if (!Array.isArray(data.tables[table])) throw new Error(`Legacy export is missing the ${table} table`);
  }
  return data as LegacyExport;
}

async function ensureEmptyTarget(client: PoolClient) {
  const tables = ["profiles", "app_users", "stocks", "watchlists", "watchlist_stocks", "dividend_profiles", "buy_levels", "positions", "alert_states", "alert_history", "quote_snapshots", "app_sessions"];
  for (const table of tables) {
    const result = await client.query(`select exists (select 1 from public.${table}) as has_rows`);
    if (result.rows[0].has_rows) throw new Error(`Target database table ${table} is not empty. Import requires a fresh target database.`);
  }
}

function validateUsers(data: LegacyExport) {
  const profileIds = new Set(data.tables.profiles.map((profile) => String(profile.id)));
  const emails = new Set<string>();
  for (const user of data.users) {
    const email = user.email?.trim().toLowerCase();
    if (!user.id || !email) throw new Error("Legacy export contains an account without an ID or email");
    if (!profileIds.has(user.id)) throw new Error("A legacy account has no matching profiles row");
    if (emails.has(email)) throw new Error("Legacy export contains duplicate normalized emails");
    emails.add(email);
    user.email = email;
  }
}

async function insertRows(client: PoolClient, step: CopyStep, rows: Array<Record<string, unknown>>): Promise<void> {
  const columns = step.columns.join(", ");
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const values: unknown[] = [];
    const placeholders = batch.map((row, rowIndex) => {
      const rowValues = step.columns.map((column) => row[column] ?? null);
      values.push(...rowValues);
      return `(${step.columns.map((_, columnIndex) => `$${rowIndex * step.columns.length + columnIndex + 1}`).join(", ")})`;
    });
    if (placeholders.length) await client.query(`insert into public.${step.table} (${columns}) values ${placeholders.join(", ")}`, values);
  }
}

async function main() {
  const data = parseExport(await readFile(exportFile!, "utf8"));
  validateUsers(data);
  const positions = new Map<string, number>();
  const watchlists = [...data.tables.watchlists].sort((a, b) =>
    Number(a.sort_order) - Number(b.sort_order) || String(a.id).localeCompare(String(b.id)),
  );
  for (const group of watchlists) {
    const userId = String(group.user_id);
    const position = positions.get(userId) ?? 0;
    group.color ??= watchlistGroupPalette[position % watchlistGroupPalette.length];
    positions.set(userId, position + 1);
  }
  const targetPool = new Pool({ connectionString: targetUrl, max: 1, application_name: "dividend-radar-data-import" });
  try {
    const target = await targetPool.connect();
    try {
      await target.query("begin");
      await ensureEmptyTarget(target);
      for (const step of steps) {
        const rows = data.tables[step.table];
        await insertRows(target, step, rows);
        console.log(JSON.stringify({ table: step.table, copied: rows.length }));
      }
      const values: unknown[] = [];
      const placeholders = data.users.map((user, index) => {
        values.push(user.id, user.email, user.password_hash);
        const start = index * 3;
        return `($${start + 1}, $${start + 2}, $${start + 3})`;
      });
      if (placeholders.length) {
        await target.query(`insert into public.app_users (id, email, password_hash) values ${placeholders.join(", ")}`, values);
      }
      await target.query("commit");
      console.log(JSON.stringify({ task: "user-auth", copied: data.users.length, passwordHashesPreserved: true, accountsWithoutPassword: data.users.filter((user) => !user.password_hash).length }));
    } catch (error) {
      await target.query("rollback").catch(() => {});
      throw error;
    } finally {
      target.release();
    }
  } finally {
    await targetPool.end();
  }
}

await main();
