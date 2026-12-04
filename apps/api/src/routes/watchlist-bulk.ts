import { Router, type RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { uuidSchema } from "@dividend-radar/contracts";
import { clearUngroupedFollow, lockWatchlistChanges } from "../services/watchlist-lifecycle.ts";

const batchSchema = z.object({
  stockIds: z.array(uuidSchema).min(1).max(200),
  destinationGroupId: uuidSchema,
  mode: z.enum(["add", "move", "replace"]),
  sourceGroupId: uuidSchema.nullable().optional(),
}).strict();

interface Membership {
  id: string; stock_id: string; watchlist_id: string | null;
  enabled: boolean; sort_order: number; created_at: string; updated_at: string;
}
interface Snapshot { stockId: string; memberships: Membership[] }

/** Both versions use PostgreSQL JSONB ordering and microsecond timestamps. */
async function snapshot(client: PoolClient, userId: string | undefined, stockIds: string[]): Promise<Snapshot[]> {
  const result = await client.query<{ stock_id: string; memberships: Membership[] }>(
    `select stock_id, jsonb_agg(jsonb_build_object(
      'id', id, 'stock_id', stock_id, 'watchlist_id', watchlist_id,
      'enabled', enabled, 'sort_order', sort_order,
      'created_at', created_at::text, 'updated_at', updated_at::text) order by id) as memberships
     from watchlist_stocks where user_id=$1 and stock_id=any($2::uuid[])
     group by stock_id order by stock_id`, [userId, stockIds],
  );
  return result.rows.map((row) => ({ stockId: row.stock_id, memberships: row.memberships }));
}

export function watchlistBulkRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();

  router.post('/stocks/bulk-group', requireOrigin, async (req, res) => {
    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({error:'请选择 1 至 200 只股票和有效的目标分组'}); return; }
    const {mode} = parsed.data;
    const stockIds = parsed.data.stockIds.map((id) => id.toLowerCase()).sort();
    const destination = parsed.data.destinationGroupId.toLowerCase();
    const source = parsed.data.sourceGroupId?.toLowerCase() ?? null;
    if (new Set(stockIds).size !== stockIds.length ||
      (mode === 'move' && parsed.data.sourceGroupId === undefined) ||
      (mode !== 'move' && parsed.data.sourceGroupId !== undefined) ||
      (mode === 'move' && source === destination)) {
      res.status(400).json({error:'股票或分组选择无效'}); return;
    }
    const userId = req.session.userId;
    const client = await pool.connect();
    try {
      await client.query('begin');
      await lockWatchlistChanges(client, userId);
      const groupIds = source && mode === 'move' ? [source,destination] : [destination];
      const groups = await client.query('select id from watchlists where user_id=$1 and id=any($2::uuid[])', [userId,groupIds]);
      if (groups.rowCount !== groupIds.length) {
        await client.query('rollback'); res.status(404).json({error:'来源或目标分组不存在，请重新选择'}); return;
      }
      const beforeAll = await snapshot(client, userId, stockIds);
      const byStock = new Map(beforeAll.map((item) => [item.stockId, item.memberships]));
      if (stockIds.some((id) => !byStock.get(id)?.some((item) => item.enabled))) {
        await client.query('rollback'); res.status(409).json({error:'所选股票已不在自选中，请刷新后重试'}); return;
      }
      if (mode === 'move' && stockIds.some((id) => !byStock.get(id)?.some((item) => item.enabled && item.watchlist_id === source))) {
        await client.query('rollback'); res.status(409).json({error:'部分股票已不在所选来源分组中，请刷新后重新选择'}); return;
      }
      let alreadyInTarget = 0;
      const changedIds: string[] = [];
      for (const id of stockIds) {
        const members = byStock.get(id)!;
        const inTarget = members.some((item) => item.enabled && item.watchlist_id === destination);
        if (inTarget) alreadyInTarget++;
        const needsChange = mode === 'add' ? !inTarget : mode === 'move' ? true
          : !inTarget || members.some((item) => item.watchlist_id !== destination);
        if (!needsChange) continue;
        changedIds.push(id);
        const sourceRow = members.find((item) => item.enabled && item.watchlist_id === source);
        const sortOrder = mode === 'move' ? sourceRow?.sort_order ?? 0 : members.find((item) => item.enabled)?.sort_order ?? 0;
        await client.query(`insert into watchlist_stocks(user_id,stock_id,watchlist_id,enabled,sort_order)
          values($1,$2,$3,true,$4) on conflict(user_id,watchlist_id,stock_id)
          do update set enabled=true where not watchlist_stocks.enabled`, [userId,id,destination,sortOrder]);
        if (mode === 'move') {
          await client.query('delete from watchlist_stocks where user_id=$1 and stock_id=$2 and watchlist_id is not distinct from $3::uuid', [userId,id,source]);
        } else if (mode === 'replace') {
          await client.query('delete from watchlist_stocks where user_id=$1 and stock_id=$2 and watchlist_id is distinct from $3::uuid', [userId,id,destination]);
        }
        await clearUngroupedFollow(client,userId,id);
      }
      let undo: {token:string; expiresAt:Date} | undefined;
      if (changedIds.length) {
        const changed = new Set(changedIds);
        const before = beforeAll.filter((item) => changed.has(item.stockId));
        const after = await snapshot(client,userId,changedIds);
        await client.query('delete from watchlist_bulk_undo_actions where user_id=$1 and expires_at<=clock_timestamp()', [userId]);
        const result = await client.query<{token:string;expiresAt:Date}>(`insert into watchlist_bulk_undo_actions(user_id,before_state,after_state)
          values($1,$2,$3) returning id as token,expires_at as "expiresAt"`, [userId,JSON.stringify(before),JSON.stringify(after)]);
        undo = result.rows[0];
      }
      await client.query('commit');
      res.json({selected:stockIds.length,changed:changedIds.length,alreadyInTarget,...(undo ? {undo} : {})});
    } catch(error) { await client.query('rollback'); throw error; } finally { client.release(); }
  });

  router.post('/bulk-actions/:token/undo', requireOrigin, async (req,res) => {
    const token=uuidSchema.safeParse(req.params.token);
    if(!token.success){res.status(400).json({error:'撤销凭证无效'});return;}
    const userId=req.session.userId;
    const client=await pool.connect();
    try {
      await client.query('begin');
      await lockWatchlistChanges(client,userId);
      const result=await client.query<{before_state:Snapshot[];after_state:Snapshot[];expired:boolean}>(
        'select before_state,after_state,expires_at<=clock_timestamp() as expired from watchlist_bulk_undo_actions where id=$1 and user_id=$2 for update',[token.data,userId]);
      const action=result.rows[0];
      if(!action){await client.query('rollback');res.status(404).json({error:'撤销操作不存在或已经撤销'});return;}
      if(action.expired){await client.query('rollback');res.status(410).json({error:'撤销时间已过，请重新调整分组'});return;}
      const stockIds=action.after_state.map((item)=>item.stockId);
      const current=await snapshot(client,userId,stockIds);
      // JSONB returns object keys in canonical order in both persisted and fresh snapshots.
      if(JSON.stringify(current)!==JSON.stringify(action.after_state)){
        await client.query('rollback');res.status(409).json({error:'部分股票分组已发生变化，无法撤销此前操作'});return;
      }
      const groupIds=[...new Set(action.before_state.flatMap((item)=>item.memberships.map((m)=>m.watchlist_id).filter((id):id is string=>id!==null)))];
      const groups=await client.query('select id from watchlists where user_id=$1 and id=any($2::uuid[])',[userId,groupIds]);
      if(groups.rowCount!==groupIds.length){await client.query('rollback');res.status(409).json({error:'原分组已删除，无法撤销此前操作'});return;}
      await client.query('delete from watchlist_stocks where user_id=$1 and stock_id=any($2::uuid[])',[userId,stockIds]);
      for(const item of action.before_state) for(const member of item.memberships) {
        await client.query(`insert into watchlist_stocks(id,user_id,stock_id,watchlist_id,enabled,sort_order,created_at)
          values($1,$2,$3,$4,$5,$6,$7::timestamptz)`,[member.id,userId,item.stockId,member.watchlist_id,member.enabled,member.sort_order,member.created_at]);
      }
      await client.query('delete from watchlist_bulk_undo_actions where id=$1 and user_id=$2',[token.data,userId]);
      await client.query('commit');res.json({restored:stockIds.length});
    } catch(error){await client.query('rollback');throw error;} finally {client.release();}
  });
  return router;
}
