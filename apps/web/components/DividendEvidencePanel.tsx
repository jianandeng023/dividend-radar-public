"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, RefreshCw } from "lucide-react";
import { loadDividendEvidence, type DividendEvidence } from "../lib/dividend-evidence-api";
import { dashboardKeys } from "../lib/dashboard-cache";
import { formatFullDateTime } from "../lib/time-format";
import styles from "./PortfolioDialog.module.css";

const basisLabels: Record<string, string> = {
  three_year_average: "完整三年历史均值", available_year_average: "已获取分红年度均值", trailing_12m: "近十二个月实际分红",
};
const money = (value: number) => `¥${value.toLocaleString("zh-CN", {minimumFractionDigits: 2, maximumFractionDigits: 4})}`;
const sourceLink = (value: string) => /^https:\/\//i.test(value) ? value : undefined;

function AnnualDividends({ stock }: { stock: DividendEvidence["coverage"][number] }) {
  const annual = stock.annualDividends ?? [];
  const conflictYears = stock.annualConflictYears ?? [];
  const coveredYears = [...new Set([...annual.map((item) => item.year), ...conflictYears])].sort((a, b) => a - b);
  const currentYear = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric" }).format(new Date()));
  const referenceYears = [...new Set([...stock.years, ...stock.missingYears])].sort((a, b) => a - b);
  const primaryYears = referenceYears.length ? referenceYears : coveredYears.filter((year) => year < currentYear).slice(-3);
  const otherYears = coveredYears.filter((year) => !primaryYears.includes(year));
  const renderYear = (year: number) => {
    const value = annual.find((item) => item.year === year);
    const conflict = conflictYears.includes(year);
    const estimateLabel = stock.refreshError ? " · 计入上次估算" : " · 计入均值";
    return <div className={styles.annualDividend} key={year}>
      <span>{year} 年{year === currentYear ? " · 年内累计" : ""}</span>
      <strong className={styles.numeric}>{conflict ? "待核实" : value ? `¥${Number(value.perShare).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 })} / 股` : "尚未获取"}</strong>
      <small>{conflict ? "同一除息日有多个候选金额，暂不计算该年合计"
        : value ? `${value.eventCount} 次分红合计${stock.years.includes(year) ? estimateLabel : ""}` : "缺少年度明细，不能按零分红计算"}</small>
    </div>;
  };
  return <div className={styles.annualBreakdown}>
    <p>各年每股分红（税前，按除息年度合计）</p>
    {primaryYears.length ? <div className={styles.annualDividends}>{primaryYears.map(renderYear)}</div> : <p>尚未获取年度分红明细。</p>}
    {otherYears.length > 0 && <details className={styles.otherYears}><summary>查看其他年度分红（{otherYears.length} 年）</summary>
      <div className={styles.annualDividends}>{otherYears.map(renderYear)}</div>
    </details>}
  </div>;
}

export type DividendEvidenceView = "calendar" | "history" | "changes";

export function DividendEvidencePanel({ initialStockId, initialView = "calendar" }: {
  initialStockId?: string;
  initialView?: DividendEvidenceView;
}) {
  const [stockId, setStockId] = useState(initialStockId ?? "");
  const [view, setView] = useState<DividendEvidenceView>(initialView);
  const evidence = useQuery({queryKey: [...dashboardKeys.all, "dividend-evidence"], queryFn: ({signal}) => loadDividendEvidence(signal)});
  if (evidence.isPending) return <p className={styles.empty} role="status">正在读取分红资料…</p>;
  if (evidence.isError) return <div className={styles.error} role="alert">暂时无法读取分红资料。<button className="text-button" type="button" onClick={() => void evidence.refetch()}>重新读取</button></div>;
  const data = evidence.data;
  const matches = (event: {stockId: string}) => !stockId || event.stockId === stockId;
  const coverage = data.coverage.filter(matches);
  const events = (view === "calendar" ? data.calendar : data.events).filter(matches);
  const changes = data.changes.filter(matches);
  return <>
    <div className={styles.toolbar}>
      <label>查看股票 <select className={styles.filter} aria-label="分红资料股票" value={stockId} onChange={(event) => setStockId(event.target.value)}>
        <option value="">全部股票</option>
        {data.coverage.map((stock) => <option value={stock.stockId} key={stock.stockId}>{stock.name} · {stock.symbol}</option>)}
      </select></label>
      <button className="outline-button" type="button" disabled={evidence.isFetching} onClick={() => void evidence.refetch()}><RefreshCw size={14} />刷新资料</button>
    </div>
    <p className={styles.hint}>历史分红用于估算参考股息率。未来派息以公司披露为准；日历仅列出已获取的未来日期，未披露的登记日和到账日不会推测。</p>
    <div className={styles.actions} role="group" aria-label="分红资料类型">
      {([ ["calendar", "分红日历"], ["history", "历史明细"], ["changes", "估算变更"] ] as const).map(([id,label]) => <button type="button" key={id} className={view === id ? "primary-button" : "outline-button"} aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
    </div>
    {view === "changes" ? changes.length ? <ul className={styles.recordList}>{changes.map((change) => <li className={styles.record} key={change.id}>
      <div className={styles.recordHeader}><strong>{change.name} · {change.symbol}</strong><time dateTime={change.changedAt}>{formatFullDateTime(change.changedAt)}</time></div>
      <p>计算用每股分红：{change.previousDps === null ? "首次获取" : money(change.previousDps)} → {money(change.newDps)}</p>
      <p>{change.note || basisLabels[change.basis] || "历史分红估算"}。同一目标股息率下，参考价会随计算用分红变化。</p>
    </li>)}</ul> : <p className={styles.empty}>暂无估算变更记录。后续数据更新产生的变化会保存在这里。</p>
      : events.length ? <ul className={styles.recordList}>{events.map((event) => <li key={event.id} className={styles.record}>
        <div className={styles.recordHeader}><strong>{event.name} · {event.symbol}</strong><span className={styles.numeric}>{event.amountConflict
          ? `候选金额 ${money(event.perShare)} / 股（待核实）`
          : `每股 ${money(event.perShare)}（税前）`}</span></div>
        <div className={styles.recordMeta}><span>除息日 {event.exDividendDate || "尚未获取"}</span><span>登记日 {event.recordDate || "尚未获取"}</span><span>派息日 {event.paymentDate || "数据源暂未提供"}</span></div>
        <div className={styles.recordMeta}>
        {event.paymentDateSourceUrl && sourceLink(event.paymentDateSourceUrl) && <a className={styles.source} href={event.paymentDateSourceUrl} target="_blank" rel="noopener noreferrer">派息日期来源 <ExternalLink size={12} style={{display:"inline"}} /></a>}
        {sourceLink(event.sourceUrl) && <a className={styles.source} href={event.sourceUrl} target="_blank" rel="noopener noreferrer">查看数据来源 <ExternalLink size={12} style={{display:"inline"}} /></a>}
        </div>
      </li>)}</ul> : <p className={styles.empty}>{view === "calendar" ? "暂无已获取的未来分红日期。可以在历史明细查看已实施分红。" : "暂无历史分红明细，刷新分红数据后再查看。"}</p>}
    <section className={styles.section} aria-labelledby="dividend-coverage-title"><h3 id="dividend-coverage-title">计算依据与数据完整度</h3>
      {coverage.length ? <ul className={styles.recordList}>{coverage.map((stock) => {
        const conflictYears = stock.annualConflictYears ?? [];
        const unverifiedYears = [...new Set([...stock.missingYears, ...conflictYears])].sort((a, b) => a - b);
        let basisLabel = basisLabels[stock.basis] || "等待分红资料";
        if (conflictYears.some((year) => stock.years.includes(year))) basisLabel = "估算依据待核实";
        if (stock.refreshError) basisLabel = stock.updatedAt ? "保留上次估算" : "分红资料待核实";
        return <li key={stock.stockId} className={styles.record}>
          <div className={styles.recordHeader}><strong>{stock.name} · {stock.symbol}</strong><span className={styles.badge}>{basisLabel}</span></div>
          {stock.refreshError && <p className={styles.error} role="status">最近一次刷新未成功。{stock.refreshError}</p>}
          <p>{stock.note ? `${stock.refreshError ? "上次估算依据为" : ""}${stock.note}` : "尚未获取完整计算依据。"}</p>
          <AnnualDividends stock={stock} />
          <p>{stock.refreshError ? "上次估算采用年份" : "采用年份"} {stock.years.length ? stock.years.join("、") : "暂无完整年度"}。未核实年份 {unverifiedYears.length ? unverifiedYears.join("、") : "无"}。</p>
          {unverifiedYears.length > 0 && <p>未核实不代表当年零分红，估算可能受历史数据不完整影响。</p>}
          <p>上次估算更新时间 {formatFullDateTime(stock.updatedAt)}</p>
        </li>;
      })}</ul> : <p className={styles.empty}>添加自选股后，可查看对应的分红计算依据。</p>}
    </section>
  </>;
}
