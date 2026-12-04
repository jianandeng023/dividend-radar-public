import type { PoolClient } from "pg";

export function lockWatchlistChanges(client: PoolClient, userId: string | undefined) {
  return client.query("select pg_advisory_xact_lock(hashtextextended('watchlists:' || $1::text, 0))", [userId]);
}

/** Match the monitor's row-lock order before changing monitoring eligibility. */
export async function lockStockPlans(client: PoolClient, userId: string | undefined, stockId: string) {
  await client.query("select id from buy_levels where user_id=$1 and stock_id=$2 order by id for update", [userId, stockId]);
  await client.query("select id from dividend_profiles where user_id=$1 and stock_id=$2 for update", [userId, stockId]);
}

export async function retainUngroupedFollow(client: PoolClient, userId: string | undefined, stockId: string) {
  await client.query(`insert into watchlist_stocks(user_id,stock_id,watchlist_id,enabled)
    select $1,$2,null,true where not exists(
      select 1 from watchlist_stocks where user_id=$1 and stock_id=$2 and enabled)
    on conflict(user_id,stock_id) where watchlist_id is null do update set enabled=true`, [userId, stockId]);
}

export async function clearUngroupedFollow(client: PoolClient, userId: string | undefined, stockId: string) {
  await client.query("delete from watchlist_stocks where user_id=$1 and stock_id=$2 and watchlist_id is null", [userId, stockId]);
}

/** SQL builds snapshots with timestamp text so sub-millisecond edits are detectable. */
export async function watchlistSnapshot(client: PoolClient, userId: string | undefined, stockId: string) {
  const result = await client.query<{ state: WatchlistSnapshot }>(`select jsonb_build_object(
    'memberships', coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'watchlist_id',watchlist_id,'enabled',enabled,'sort_order',sort_order,'updated_at',updated_at::text) order by id)
      from watchlist_stocks where user_id=$1 and stock_id=$2),'[]'::jsonb),
    'levels', coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'enabled',enabled,'updated_at',updated_at::text) order by id)
      from buy_levels where user_id=$1 and stock_id=$2),'[]'::jsonb)
    ) as state`, [userId, stockId]);
  return result.rows[0].state;
}
export interface WatchlistSnapshot {
  memberships: { id: string; watchlist_id: string | null; enabled: boolean; sort_order: number; updated_at: string }[];
  levels: { id: string; enabled: boolean; updated_at: string }[];
}

export async function saveWatchlistUndo(client: PoolClient, userId: string | undefined, stockId: string, before: WatchlistSnapshot) {
  const after = await watchlistSnapshot(client, userId, stockId);
  await client.query("delete from watchlist_undo_actions where user_id=$1 and expires_at<=now()", [userId]);
  const result = await client.query<{ token: string; expiresAt: Date }>(`insert into watchlist_undo_actions(user_id,stock_id,before_state,after_state)
    values($1,$2,$3,$4) returning id as token, expires_at as "expiresAt"`, [userId, stockId, JSON.stringify(before), JSON.stringify(after)]);
  return result.rows[0];
}

/** Serialize plan edits with follow/unfollow and undo, including creation of new rows. */
export async function withWatchlistChanges<T>(pool: import("pg").Pool, userId: string | undefined, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await lockWatchlistChanges(client, userId);
    const result = await action(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
