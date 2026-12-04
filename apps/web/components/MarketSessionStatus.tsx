"use client";

import { useEffect, useState } from "react";
import { getMarketSession } from "@dividend-radar/core/trading-calendar";
import styles from "./MarketSessionStatus.module.css";

export function MarketSessionStatus() {
  const [now,setNow]=useState<number|null>(null);
  useEffect(()=>{
    const update=()=>setNow(Date.now());
    update();const timer=window.setInterval(update,60_000);
    document.addEventListener("visibilitychange",update);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",update);};
  },[]);
  if(now===null)return null;
  const market=getMarketSession(now);
  return <details className={styles.context} data-attention={market.state==="calendar_unknown"}>
    <summary aria-label="交易时段与日历依据"><span className={styles.dot} data-active={market.state==="trading"} />{market.label}<span className={styles.hint}>交易日历</span></summary>
    <div className={styles.explanation}>
      <p>{market.state==="trading"?"盘中仍会逐只检查行情和分红时效，符合条件才生成提醒。":market.state==="calendar_unknown"?"当前年份尚无已核实的交易日历，更新日历后才恢复生成新提醒。":"休市期间展示参考行情，不生成新的买入信号。"}</p>
      <p>已核实 {market.coverage.years.join("、")} 年沪深交易所休市安排，覆盖至 {market.coverage.verifiedThrough}。</p>
      <div className={styles.sources}>{market.coverage.sources.map(source=><a key={`${source.year}-${source.exchange}`} href={source.url} target="_blank" rel="noopener noreferrer">{source.title} ↗</a>)}</div>
    </div>
  </details>;
}
