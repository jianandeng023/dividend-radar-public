import { Router, type RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { EastmoneyStockSearchProvider } from "@dividend-radar/core/providers/stock-search";
import { FallbackQuoteProvider, SinaQuoteProvider, TencentQuoteProvider } from "@dividend-radar/core/providers/quote";
import { parseWatchlistCommand } from "@dividend-radar/core/watchlist";
import { addWatchlistStockSchema, createWatchlistGroupSchema, renameWatchlistGroupSchema, searchQuerySchema, uuidSchema } from "@dividend-radar/contracts";
import { watchlistGroupPalette } from "../services/watchlist-colors.ts";
import { clearUngroupedFollow, lockStockPlans, lockWatchlistChanges, retainUngroupedFollow, saveWatchlistUndo, watchlistSnapshot, type WatchlistSnapshot } from "../services/watchlist-lifecycle.ts";
import { watchlistBulkRoutes } from "./watchlist-bulk.ts";

async function nextGroupColor(client: PoolClient, userId: string | undefined): Promise<string> {
  const result = await client.query<{ color: string }>("select color from watchlists where user_id = $1", [userId]);
  const colors = new Set(result.rows.map((row) => row.color.toLowerCase()));
  return watchlistGroupPalette.find((color) => !colors.has(color)) ?? watchlistGroupPalette[result.rows.length % watchlistGroupPalette.length];
}

export function watchlistRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();
  router.use(watchlistBulkRoutes(pool, requireOrigin));

  router.get("/", async (req, res) => {
    const result = await pool.query(
      `select w.id, w.name, w.color, w.sort_order as "sortOrder",
              count(ws.id)::integer as "stockCount"
         from watchlists w
         left join watchlist_stocks ws on ws.watchlist_id = w.id and ws.user_id = w.user_id and ws.enabled
        where w.user_id = $1
        group by w.id
        order by w.sort_order, w.id`, [req.session.userId],
    );
    res.json({ groups: result.rows });
  });

  router.post("/", requireOrigin, async (req, res) => {
    const parsed = createWatchlistGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "分组名称或排序无效" });
      return;
    }
    const { name, sortOrder, color } = parsed.data;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client, req.session.userId);
      const selectedColor = color ?? await nextGroupColor(client, req.session.userId);
      const result = await client.query(
        `insert into watchlists (user_id, name, sort_order, color) values ($1, $2, $3, $4)
         returning id, name, color, sort_order as "sortOrder", 0 as "stockCount"`,
        [req.session.userId, name, sortOrder, selectedColor],
      );
      await client.query("commit");
      res.status(201).json({ group: result.rows[0] });
    } catch (error) {
      await client.query("rollback");
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "分组名称已存在" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/stocks/search", async (req, res) => {
    let command;
    try {
      const parsed = searchQuerySchema.safeParse({ query: req.query.query });
      if (!parsed.success) throw new RangeError("invalid search query");
      command = parseWatchlistCommand({ action: "search", query: parsed.data.query });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      res.status(400).json({ error: "搜索内容无效" });
      return;
    }
    if (command.action !== "search") throw new Error("Unexpected watchlist command");
    const stocks = await new EastmoneyStockSearchProvider().search(command.query);
    res.json({ stocks });
  });

  router.post("/stocks", requireOrigin, async (req, res) => {
    const parsed = addWatchlistStockSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "股票信息无效" });
      return;
    }
    const { symbol: submittedSymbol, watchlistId, watchlistName = "默认自选" } = parsed.data;
    const userId = req.session.userId;
    const provider = new FallbackQuoteProvider(new TencentQuoteProvider(), new SinaQuoteProvider());
    const quote = await provider.getQuote(submittedSymbol);
    const symbol = quote.symbol.match(/^(\d{6})\.(SH|SZ)$/);
    if (!symbol) throw new Error("Quote provider returned an invalid symbol");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client, userId);
      const group = watchlistId
        ? await client.query<{ id: string; name: string }>(
          "select id, name from watchlists where user_id = $1 and id = $2", [userId, watchlistId],
        )
        : await client.query<{ id: string; name: string }>(
          `insert into watchlists (user_id, name, sort_order, color) values ($1, $2, 0, $3)
           on conflict (user_id, name) do update set name = excluded.name returning id, name`,
          [userId, watchlistName, await nextGroupColor(client, userId)],
        );
      const watchlist = group.rows[0];
      if (!watchlist) {
        await client.query("rollback");
        res.status(404).json({ error: "分组不存在，请重新选择" });
        return;
      }
      const stock = await client.query(
        `insert into stocks (symbol, exchange, name) values ($1, $2, $3)
         on conflict (symbol, exchange) do update set name = excluded.name
         returning id, symbol, exchange, name`, [symbol[1], symbol[2], quote.name ?? symbol[1]],
      );
      const previousMembership = await client.query(
        "select 1 from watchlist_stocks where user_id = $1 and stock_id = $2 and enabled limit 1",
        [userId, stock.rows[0].id],
      );
      const membership = await client.query(
        `insert into watchlist_stocks (user_id, watchlist_id, stock_id, enabled, sort_order)
         values ($1, $2, $3, true, 0)
         on conflict (user_id, watchlist_id, stock_id) do update set enabled = true
         returning id, stock_id, watchlist_id, enabled`,
        [userId, watchlist.id, stock.rows[0].id],
      );
      await clearUngroupedFollow(client, userId, stock.rows[0].id);
      await client.query("commit");
      res.status(201).json({
        membership: membership.rows[0],
        stock: stock.rows[0],
        watchlist,
        quote,
        isNewStock: previousMembership.rowCount === 0,
      });
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });

  const changeStockGroup: RequestHandler = async (req, res) => {
    const stock = uuidSchema.safeParse(req.params.stockId);
    const from = uuidSchema.safeParse(req.params.groupId);
    const to = req.method === "PATCH" ? uuidSchema.safeParse(req.body?.destinationGroupId) : null;
    if (!stock.success || !from.success || to?.success === false || to?.data === from.data) {
      res.status(400).json({ error: "股票或分组信息无效" });
      return;
    }
    const userId = req.session.userId;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client, userId);
      await lockStockPlans(client, userId, stock.data);
      const before = await watchlistSnapshot(client, userId, stock.data);
      const memberships = await client.query<{ watchlist_id: string | null; sort_order: number }>(
        "select watchlist_id, sort_order from watchlist_stocks where user_id = $1 and stock_id = $2 and enabled",
        [userId, stock.data],
      );
      const source = memberships.rows.find((membership) => membership.watchlist_id === from.data);
      if (!source) {
        await client.query("rollback");
        res.status(404).json({ error: "股票不在所选分组中" });
        return;
      }
      if (to?.data) {
        const destination = await client.query("select id from watchlists where user_id = $1 and id = $2", [userId, to.data]);
        if (!destination.rowCount) {
          await client.query("rollback");
          res.status(404).json({ error: "目标分组不存在" });
          return;
        }
        await client.query(
          `insert into watchlist_stocks (user_id, watchlist_id, stock_id, enabled, sort_order)
           values ($1, $2, $3, true, $4)
           on conflict (user_id, watchlist_id, stock_id) do update set enabled = true`,
          [userId, to.data, stock.data, source.sort_order],
        );
      }
      await client.query(
        "delete from watchlist_stocks where user_id = $1 and stock_id = $2 and watchlist_id = $3",
        [userId, stock.data, from.data],
      );
      if (to?.data) await clearUngroupedFollow(client, userId, stock.data);
      else await retainUngroupedFollow(client, userId, stock.data);
      const undo = to?.data ? null : await saveWatchlistUndo(client, userId, stock.data, before);
      await client.query("commit");
      if (undo) res.json({ undo });
      else res.status(204).end();
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  };
  router.route("/stocks/:stockId/groups/:groupId")
    .patch(requireOrigin, changeStockGroup)
    .delete(requireOrigin, changeStockGroup);

  router.delete("/stocks/:stockId", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.stockId).success) {
      res.status(400).json({ error: "股票信息无效" });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client, req.session.userId);
      await lockStockPlans(client, req.session.userId, String(req.params.stockId));
      const before = await watchlistSnapshot(client, req.session.userId, String(req.params.stockId));
      const membership = await client.query(
        "delete from watchlist_stocks where user_id = $1 and stock_id = $2 returning id",
        [req.session.userId, req.params.stockId],
      );
      if (!membership.rowCount) {
        await client.query("rollback");
        res.status(404).json({ error: "股票不存在" });
        return;
      }
      // Unfollowing never destroys investment records. Pause plans so re-following is explicit.
      await client.query("update buy_levels set enabled=false where user_id=$1 and stock_id=$2", [req.session.userId,req.params.stockId]);
      await client.query(`update notification_deliveries d set status='skipped',last_error='已取消自选，停止买入提醒',updated_at=now()
        where d.user_id=$1 and d.status in ('pending','failed') and exists(
          select 1 from alert_history h where h.id=d.alert_history_id and h.user_id=$1 and h.stock_id=$2 and h.buy_level_id is not null)`,
        [req.session.userId,req.params.stockId]);
      const undo = await saveWatchlistUndo(client, req.session.userId, String(req.params.stockId), before);
      await client.query("commit");
      res.json({ removed: true, stockId: req.params.stockId, undo });
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });

  router.post("/stocks/:stockId/follow", requireOrigin, async (req, res) => {
    const stock = uuidSchema.safeParse(req.params.stockId);
    const parsed = z.object({watchlistId: uuidSchema.optional()}).strict().safeParse(req.body ?? {});
    if (!stock.success || !parsed.success) { res.status(400).json({error:"股票或分组信息无效"}); return; }
    const userId = req.session.userId;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client,userId);
      const accessible = await client.query(`select 1 where
        exists(select 1 from watchlist_stocks where user_id=$1 and stock_id=$2 and enabled)
        or exists(select 1 from positions where user_id=$1 and stock_id=$2)
        or exists(select 1 from investment_accounts where user_id=$1 and stock_id=$2)`,[userId,stock.data]);
      if (!accessible.rowCount) {await client.query("rollback");res.status(404).json({error:"股票不在你的自选或持仓中"});return;}
      const groupId = parsed.data.watchlistId;
      if (groupId) {
        const group = await client.query("select id from watchlists where user_id=$1 and id=$2",[userId,groupId]);
        if (!group.rowCount) {await client.query("rollback");res.status(404).json({error:"分组不存在"});return;}
        await client.query(`insert into watchlist_stocks(user_id,stock_id,watchlist_id,enabled) values($1,$2,$3,true)
          on conflict(user_id,watchlist_id,stock_id) do update set enabled=true`,[userId,stock.data,groupId]);
        await clearUngroupedFollow(client,userId,stock.data);
      } else {
        await retainUngroupedFollow(client,userId,stock.data);
        // An explicit follow choice supersedes a previous undo even if already followed.
        await client.query("update watchlist_stocks set enabled=true where user_id=$1 and stock_id=$2 and enabled",[userId,stock.data]);
      }
      await client.query("commit");
      res.json({followed:true,stockId:stock.data});
    } catch(error) {await client.query("rollback");throw error;} finally {client.release();}
  });

  router.post("/actions/:token/undo", requireOrigin, async (req,res) => {
    const token = uuidSchema.safeParse(req.params.token);
    if (!token.success) {res.status(400).json({error:"撤销凭证无效"});return;}
    const userId = req.session.userId;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client,userId);
      const actionResult = await client.query<{stock_id:string;before_state:WatchlistSnapshot;after_state:WatchlistSnapshot;expired:boolean}>(
        "select stock_id,before_state,after_state,expires_at<=now() as expired from watchlist_undo_actions where id=$1 and user_id=$2 for update",[token.data,userId]);
      const action = actionResult.rows[0];
      if (!action) {await client.query("rollback");res.status(404).json({error:"撤销操作不存在或已经撤销"});return;}
      if (action.expired) {await client.query("rollback");res.status(410).json({error:"撤销时间已过，请重新加入自选或分组"});return;}
      await lockStockPlans(client,userId,action.stock_id);
      const current = await watchlistSnapshot(client,userId,action.stock_id);
      if (JSON.stringify(current)!==JSON.stringify(action.after_state)) {
        await client.query("rollback");res.status(409).json({error:"股票或计划已发生新变化，无法撤销此前操作"});return;
      }
      const groupIds = [...new Set(action.before_state.memberships.map(item=>item.watchlist_id).filter((id):id is string=>id!==null))];
      const groups = await client.query("select id from watchlists where user_id=$1 and id=any($2::uuid[])",[userId,groupIds]);
      if (groups.rowCount!==groupIds.length) {await client.query("rollback");res.status(409).json({error:"原分组已删除，无法撤销此前操作"});return;}
      await client.query("delete from watchlist_stocks where user_id=$1 and stock_id=$2",[userId,action.stock_id]);
      for (const membership of action.before_state.memberships) await client.query(`insert into watchlist_stocks(id,user_id,stock_id,watchlist_id,enabled,sort_order)
        values($1,$2,$3,$4,$5,$6)`,[membership.id,userId,action.stock_id,membership.watchlist_id,membership.enabled,membership.sort_order]);
      for (const level of action.before_state.levels) await client.query("update buy_levels set enabled=$1 where user_id=$2 and stock_id=$3 and id=$4",[level.enabled,userId,action.stock_id,level.id]);
      await client.query("delete from watchlist_undo_actions where id=$1 and user_id=$2",[token.data,userId]);
      await client.query("commit");
      res.json({restored:true,stockId:action.stock_id});
    } catch(error) {await client.query("rollback");throw error;} finally {client.release();}
  });

  router.patch("/:id", requireOrigin, async (req, res) => {
    const parsed = renameWatchlistGroupSchema.safeParse(req.body);
    if (!uuidSchema.safeParse(req.params.id).success || !parsed.success) {
      res.status(400).json({ error: "分组信息无效" });
      return;
    }
    const { name, color } = parsed.data;
    try {
      const result = await pool.query(
        `update watchlists set name = coalesce($1, name), color = coalesce($2, color) where id = $3 and user_id = $4
         returning id, name, color, sort_order as "sortOrder"`, [name ?? null, color ?? null, req.params.id, req.session.userId],
      );
      if (!result.rowCount) {
        res.status(404).json({ error: "分组不存在" });
        return;
      }
      res.json({ group: result.rows[0] });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "分组名称已存在" });
        return;
      }
      throw error;
    }
  });

  router.delete("/:id", requireOrigin, async (req, res) => {
    if (!uuidSchema.safeParse(req.params.id).success) {
      res.status(400).json({ error: "分组信息无效" });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      await lockWatchlistChanges(client, req.session.userId);
      const group = await client.query("select id from watchlists where id = $1 and user_id = $2 for update", [req.params.id, req.session.userId]);
      if (!group.rowCount) {
        await client.query("rollback");
        res.status(404).json({ error: "分组不存在" });
        return;
      }
      const stocks = await client.query<{stock_id:string}>(
        "select stock_id from watchlist_stocks where watchlist_id=$1 and user_id=$2 and enabled", [req.params.id,req.session.userId]);
      await client.query("delete from watchlists where id=$1 and user_id=$2", [req.params.id,req.session.userId]);
      for (const stock of stocks.rows) await retainUngroupedFollow(client, req.session.userId, stock.stock_id);
      await client.query("commit");
      res.status(204).end();
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });

  return router;
}
