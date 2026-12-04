// Runs only inside an isolated restore container network, never against the live DB.
import { readdir } from 'node:fs/promises';
import pg from 'pg';
import { Decimal } from 'decimal.js';
import { calculateLedger } from '../packages/core/src/ledger.ts';

const pool = new pg.Pool({connectionString:'postgresql://postgres:drill@127.0.0.1:5432/drill'});
try {
  const expected = (await readdir('/app/database/migrations')).filter(name=>/^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
  const applied = new Set((await pool.query('select name from schema_migrations')).rows.map(row=>row.name));
  if (expected.some(name=>!applied.has(name))) throw new Error('恢复库缺少当前版本迁移，需检查备份版本');
  const counts = {};
  for (const table of ['app_users','profiles','watchlists','watchlist_stocks','positions','investment_accounts','investment_entries','investment_opening_changes','dividend_receipts','dividend_receipt_requests','buy_levels','alert_history']) {
    counts[table] = Number((await pool.query(`select count(*)::text as n from ${table}`)).rows[0].n);
  }
  if (counts.app_users !== counts.profiles) throw new Error('恢复库账户与资料数量不一致');
  const accounts = (await pool.query(`select a.user_id,a.stock_id,a.opening_shares::text,a.opening_average_cost::text,a.opening_as_of::text,
    p.shares::text,p.average_cost::text from investment_accounts a left join positions p using(user_id,stock_id)`)).rows;
  const entries = (await pool.query(`select user_id,stock_id,kind,shares::text,price::text,fee::text,amount::text,occurred_on::text
    from investment_entries where voided_at is null order by occurred_on,sequence_at,created_at,id`)).rows;
  let mismatches=0;
  for (const account of accounts) {
    const transactions=entries.filter(e=>e.user_id===account.user_id && e.stock_id===account.stock_id);
    if (account.opening_as_of && transactions.some(e=>e.occurred_on<=account.opening_as_of)) {
      throw new Error('恢复库存在期初日期及以前的有效流水，不能验证账本边界');
    }
    const balance=calculateLedger({shares:account.opening_shares,averageCost:account.opening_average_cost},transactions);
    // Zero-opening follow-only accounts need not have a materialized position yet.
    if (account.shares===null && transactions.length===0 && new Decimal(balance.shares).isZero()) continue;
    if (account.shares===null || !new Decimal(balance.shares).eq(account.shares)
      || (balance.averageCost===null ? account.average_cost!==null : account.average_cost===null || !new Decimal(balance.averageCost).eq(account.average_cost))) mismatches++;
  }
  if (mismatches) throw new Error(`${mismatches} 个账户的账本重算与持仓不一致`);
  const receiptMismatch=await pool.query(`select count(*)::int as n from (
    select r.user_id,r.stock_id,e.user_id as entry_user,e.stock_id as entry_stock
      from dividend_receipts r join investment_entries e on e.id=r.root_entry_id
    union all
    select r.user_id,r.stock_id,e.user_id,e.stock_id
      from dividend_receipt_requests r join investment_entries e on e.id=r.entry_id
  ) links where user_id<>entry_user or stock_id<>entry_stock`);
  if(receiptMismatch.rows[0].n)throw new Error('恢复库的分红到账关联与账本账户不一致');
  console.log(JSON.stringify({schemaVersions:applied.size,counts,ledgerAccountsChecked:accounts.length,ledgerConsistent:true}));
} finally { await pool.end(); }
