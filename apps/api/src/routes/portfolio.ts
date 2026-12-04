import { withWatchlistChanges } from "../services/watchlist-lifecycle.ts";
import { Router, type RequestHandler } from "express";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { parseBuyLevelConfig } from "@dividend-radar/core/buy-level";
import { resolveAlertSchema, saveBuyLevelSchema, savePositionSchema, setLevelEnabledSchema, uuidSchema } from "@dividend-radar/contracts";
import { investmentDaySchema } from "@dividend-radar/contracts/investments";
import { openingBalanceView } from "../services/investments.ts";
import { z } from "zod";

export function portfolioRoutes(pool: Pool, requireOrigin: RequestHandler) {
  const router = Router();
  router.use(requireOrigin);

  router.put("/stocks/:stockId/position", async (req, res) => {
    const stockId = req.params.stockId;
    const parsed = savePositionSchema.extend({openingAsOf:investmentDaySchema.nullable().optional(),revision:z.number().int().nonnegative().optional()}).safeParse(req.body);
    if (!uuidSchema.safeParse(stockId).success || !parsed.success) {
      res.status(400).json({ error: "持仓信息无效，请检查股数、成本和目标金额" });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      // Opening balances and ledger entries share the membership lock.
      await client.query("select pg_advisory_xact_lock(hashtextextended('watchlists:' || $1::text, 0))", [req.session.userId]);
      const ledger = await client.query("select 1 from investment_entries where user_id=$1 and stock_id=$2 limit 1", [req.session.userId, stockId]);
      if (ledger.rowCount) {
        await client.query("rollback");
        res.status(409).json({ error: "已有成交流水，请在持仓与股息中记录买卖或作废更正，避免覆盖账本" });
        return;
      }
      const previous=await openingBalanceView(client,req.session.userId!,String(stockId));
      if(parsed.data.revision!==undefined&&parsed.data.revision!==(previous?.revision??0)){
        await client.query("rollback");res.status(409).json({error:"期初已被其他操作修改，请重新读取后核对"});return;
      }
      const openingAsOf=parsed.data.openingAsOf===undefined?previous?.openingAsOf??null:parsed.data.openingAsOf;
      if(Number(parsed.data.shares)>0&&previous?.openingAsOf&&!openingAsOf){
        await client.query("rollback");res.status(400).json({error:"正持仓不能清除已确认的期初日期，请在期初管理中核对"});return;
      }
      const result = await client.query(
        `insert into positions (user_id, stock_id, shares, average_cost, target_amount)
         select $1, $2, $3, $4, $5
          where exists (select 1 from watchlist_stocks where user_id = $1 and stock_id = $2 and enabled)
             or exists (select 1 from investment_accounts where user_id = $1 and stock_id = $2)
         on conflict (user_id, stock_id) do update
           set shares = excluded.shares, average_cost = excluded.average_cost, target_amount = excluded.target_amount
         returning shares, average_cost, target_amount`,
        [req.session.userId, stockId, parsed.data.shares, parsed.data.averageCost, parsed.data.targetAmount],
      );
      if (result.rowCount) {
        await client.query(`insert into investment_accounts(user_id,stock_id,opening_shares,opening_average_cost,target_amount,opening_as_of,opening_revision)
          values($1,$2,$3,$4,$5,$6,1) on conflict(user_id,stock_id) do update
          set opening_shares=excluded.opening_shares,opening_average_cost=excluded.opening_average_cost,target_amount=excluded.target_amount,
            opening_as_of=excluded.opening_as_of,opening_revision=investment_accounts.opening_revision+1`,
          [req.session.userId,stockId,parsed.data.shares,parsed.data.averageCost,parsed.data.targetAmount,openingAsOf]);
        const opening=await openingBalanceView(client,req.session.userId!,String(stockId));
        await client.query(`insert into investment_opening_changes(user_id,stock_id,request_id,input_hash,previous_value,new_value,reason)
          values($1,$2,gen_random_uuid(),'legacy-position',$3::jsonb,$4::jsonb,'持仓入口设置期初')`,
          [req.session.userId,stockId,JSON.stringify(previous),JSON.stringify(opening)]);
      }
      await client.query("commit");
      if (!result.rowCount) {
        res.status(404).json({ error: "股票不在自选列表中" });
        return;
      }
      const row = result.rows[0];
      res.json({ position: {
        shares: Number(row.shares),
        averageCost: row.average_cost === null ? null : Number(row.average_cost),
        targetAmount: row.target_amount === null ? null : Number(row.target_amount),
        openingAsOf,needsDateVerification:Number(row.shares)>0&&!openingAsOf,
      } });
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  });

  router.delete("/stocks/:stockId/position", async (req, res) => {
    if (!uuidSchema.safeParse(req.params.stockId).success) {
      res.status(400).json({ error: "股票信息无效" });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtextextended('watchlists:' || $1::text, 0))", [req.session.userId]);
      const entries = await client.query("select 1 from investment_entries where user_id=$1 and stock_id=$2 limit 1",[req.session.userId,req.params.stockId]);
      if (entries.rowCount) {
        await client.query("rollback");res.status(409).json({error:"已有账本记录，请记录卖出清仓或归档，历史记录将保留"});return;
      }
      const result = await client.query("delete from positions where user_id = $1 and stock_id = $2", [req.session.userId, req.params.stockId]);
      await client.query("delete from investment_accounts where user_id=$1 and stock_id=$2",[req.session.userId,req.params.stockId]);
      await client.query("commit");
      if (!result.rowCount) {res.status(404).json({error:"持仓记录不存在"});return;}
      res.status(204).end();
    } catch(error) {await client.query("rollback");throw error;} finally {client.release();}
  });

  const saveLevel: RequestHandler = async (req, res) => {
    const stockId = req.params.stockId;
    const levelId = req.params.levelId ?? randomUUID();
    const parsed = saveBuyLevelSchema.safeParse(req.body);
    if (!uuidSchema.safeParse(stockId).success || !uuidSchema.safeParse(levelId).success || !parsed.success) {
      res.status(400).json({ error: "买入档位信息无效" });
      return;
    }
    const { name, targetYield, targetAmount, sortOrder } = parsed.data;
    let config;
    try {
      config = parseBuyLevelConfig(name, targetYield, targetAmount);
      if (config.targetYield >= 1e4 || config.targetAmount >= 1e18) throw new RangeError("level out of range");
    } catch {
      res.status(400).json({ error: "买入档位信息无效" });
      return;
    }
    try {
      const result = await withWatchlistChanges(pool, req.session.userId, client => client.query(
        `insert into buy_levels (id, user_id, stock_id, name, target_yield, target_amount, sort_order, enabled)
         select $1, $2, $3, $4, $5, $6, $7, true
          where exists (select 1 from dividend_profiles where user_id = $2 and stock_id = $3 and sustainable_dps > 0)
            and exists (select 1 from watchlist_stocks where user_id = $2 and stock_id = $3 and enabled)
         on conflict (id) do update set name = excluded.name, target_yield = excluded.target_yield,
           target_amount = excluded.target_amount, sort_order = excluded.sort_order, enabled = true
           where buy_levels.user_id = excluded.user_id and buy_levels.stock_id = excluded.stock_id
         returning id, name, target_yield, target_amount, sort_order, enabled`,
        [levelId, req.session.userId, stockId, config.name, config.targetYield, config.targetAmount, sortOrder],
      ));
      if (!result.rowCount) {
        res.status(404).json({ error: "股票、档位或可持续每股分红不存在" });
        return;
      }
      const row = result.rows[0];
      res.json({ level: { id: row.id, name: row.name, targetYield: String(row.target_yield), targetAmount: String(row.target_amount), sortOrder: row.sort_order, enabled: row.enabled } });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505") {
        res.status(409).json({ error: "档位名称已存在" });
        return;
      }
      throw error;
    }
  };
  router.post("/stocks/:stockId/levels", saveLevel);
  router.put("/stocks/:stockId/levels/:levelId", saveLevel);

  router.delete("/stocks/:stockId/levels/:levelId", async (req, res) => {
    const { stockId, levelId } = req.params;
    if (!uuidSchema.safeParse(stockId).success || !uuidSchema.safeParse(levelId).success) {
      res.status(400).json({ error: "档位信息无效" });
      return;
    }
    const result = await withWatchlistChanges(pool, req.session.userId, client => client.query("delete from buy_levels where id = $1 and stock_id = $2 and user_id = $3", [levelId, stockId, req.session.userId]));
    if (!result.rowCount) {
      res.status(404).json({ error: "档位不存在" });
      return;
    }
    res.status(204).end();
  });

  router.patch("/stocks/:stockId/levels/:levelId/enabled", async (req, res) => {
    const { stockId, levelId } = req.params;
    const parsed = setLevelEnabledSchema.safeParse(req.body);
    if (!uuidSchema.safeParse(stockId).success || !uuidSchema.safeParse(levelId).success || !parsed.success) {
      res.status(400).json({ error: "档位信息无效" });
      return;
    }
    const result = await withWatchlistChanges(pool, req.session.userId, client => client.query(`update buy_levels set enabled = $1
      where id = $2 and stock_id = $3 and user_id = $4 and (not $1::boolean or exists(
        select 1 from watchlist_stocks where user_id=$4 and stock_id=$3 and enabled))`, [parsed.data.enabled, levelId, stockId, req.session.userId]));
    if (!result.rowCount) {
      res.status(404).json({ error: "档位不存在" });
      return;
    }
    res.status(204).end();
  });

  router.patch("/alerts/:alertId/read", async (req, res) => {
    const { alertId } = req.params;
    if (!uuidSchema.safeParse(alertId).success) {
      res.status(400).json({ error: "提醒信息无效" });
      return;
    }
    const result = await pool.query("update alert_history set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2", [alertId, req.session.userId]);
    if (!result.rowCount) {
      res.status(404).json({ error: "提醒不存在" });
      return;
    }
    res.status(204).end();
  });


  router.patch("/alerts/:alertId/resolution", async (req, res) => {
    if (!uuidSchema.safeParse(req.params.alertId).success) {
      res.status(400).json({ error: "提醒信息无效" });
      return;
    }
    const parsed = resolveAlertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "处理方式无效" });
      return;
    }
    const result = await pool.query(
      `update alert_history
          set resolution = $3, resolution_note = $4,
              resolved_at = case when $3::text = 'pending' then null else now() end,
              snoozed_until = case when $3::text = 'later' then $5::timestamptz else null end
        where id = $1 and user_id = $2`,
      [req.params.alertId, req.session.userId, parsed.data.resolution, parsed.data.note ?? null, parsed.data.snoozedUntil ?? null],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: "提醒不存在" });
      return;
    }
    res.status(204).end();
  });

  return router;
}
