import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Pool } from "pg";

// Dedicated, disposable DB only. Reset allows this integration suite to rerun.
const url = process.env.TEST_MIGRATION_DATABASE_URL;
describe.skipIf(!url)("legacy notification kind migration", () => {
  if (url && new URL(url).pathname !== "/radar_migration_test") throw new Error("Migration tests require the dedicated radar_migration_test database");
  const pool = new Pool({connectionString:url});
  beforeAll(async () => {
    await pool.query("drop schema if exists public cascade");
    await pool.query("create schema public");
    const files=(await readdir("database/migrations")).filter(f=>/^0(0[1-9]|1[0-4])_.*\.sql$/.test(f)).sort();
    for(const file of files) await pool.query(await readFile(`database/migrations/${file}`,"utf8"));
  });
  afterAll(async()=>{ await pool.end(); });
  it("only classifies unambiguous ServerChan titles and skips duplicate same-channel queued approaches",async()=>{
    const userId=randomUUID(),stockId=randomUUID();
    await pool.query("insert into profiles(id,email) values($1,$2)",[userId,`${userId}@migration.example.test`]);
    await pool.query("insert into stocks(id,symbol,exchange,name) values($1,'690001','SH','验收')",[stockId]);
    await pool.query("insert into dividend_profiles(user_id,stock_id,sustainable_dps) values($1,$2,0.5)",[userId,stockId]);
    const level=(await pool.query("insert into buy_levels(user_id,stock_id,name,target_yield,target_amount) values($1,$2,'一级',0.05,1000) returning id",[userId,stockId])).rows[0].id;
    async function history(title:string, channel:string, status:string) {
      const h=(await pool.query("insert into alert_history(user_id,stock_id,buy_level_id,price,dividend_yield,sustainable_dps,message,quote_source,triggered_at) values($1,$2,$3,10,0.049,0.5,'正文','tencent',now()) returning id",[userId,stockId,level])).rows[0].id;
      const d=(await pool.query("insert into notification_deliveries(user_id,alert_history_id,channel,target,payload,status) values($1,$2,$3,'device',$4,$5) returning id",[userId,h,channel,{title,body:"正文"},status])).rows[0].id;
      return {h,d};
    }
    const sent=await history("验收接近一级买入区","serverchan","sent");
    const pending=await history("验收接近一级买入区","serverchan","pending");
    const failed=await history("验收接近一级买入区","serverchan","failed");
    const triggered=await history("验收进入一级买入区","serverchan","pending");
    const ambiguous=await history("进入公司接近一级买入区","serverchan","pending");
    const bark=await history("股息雷达买入提醒","bark","pending");
    const barkTitle=await history("验收接近一级买入区","bark","pending");
    await pool.query(await readFile("database/migrations/015_alert_notification_kind.sql","utf8"));
    const kinds=await pool.query("select id,notification_kind from alert_history where user_id=$1",[userId]);
    const byId=new Map(kinds.rows.map(r=>[r.id,r.notification_kind]));
    expect(byId.get(sent.h)).toBe("approaching");expect(byId.get(pending.h)).toBe("approaching");
    expect(byId.get(triggered.h)).toBe("triggered");expect(byId.get(ambiguous.h)).toBeNull();
    expect(byId.get(bark.h)).toBeNull();expect(byId.get(barkTitle.h)).toBeNull();
    const delivery=await pool.query("select id,status from notification_deliveries where user_id=$1",[userId]);
    const statuses=new Map(delivery.rows.map(r=>[r.id,r.status]));
    expect(statuses.get(sent.d)).toBe("sent");expect(statuses.get(pending.d)).toBe("skipped");expect(statuses.get(failed.d)).toBe("skipped");
    expect(statuses.get(triggered.d)).toBe("pending");expect(statuses.get(ambiguous.d)).toBe("pending");expect(statuses.get(bark.d)).toBe("pending");
  });
});
