"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { RefreshCw } from "lucide-react";
import { loadKline } from "../lib/kline-api";
import type { KLineData } from "klinecharts";
import type { KlineData, KlinePeriod } from "@dividend-radar/core";
import type { ChartTheme, TargetPriceLine } from "./KlineChart";
import styles from "./StockForms.module.css";

const KlineChart = dynamic(() => import("./KlineChart").then((module) => module.KlineChart), {
  ssr: false,
  loading: () => <p className="kline-status" role="status">正在绘制走势图…</p>,
});

interface ChartPayload {
  data: KLineData[];
  previousClose: number | null;
}

function toChartData(payload: KlineData): ChartPayload {
  if (payload.kind === "intraday") {
    return {
      previousClose: payload.previousClose,
      data: payload.bars.map((bar) => ({
        timestamp: bar.timestamp,
        date: bar.time ?? payload.tradingDay,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume ?? undefined,
        turnover: bar.turnover ?? undefined,
        averagePrice: bar.averagePrice ?? undefined,
      })),
    };
  }

  return {
    previousClose: null,
    data: payload.bars.map((bar) => ({
      timestamp: bar.timestamp,
      date: bar.date ?? "",
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume ?? undefined,
      turnover: bar.turnover ?? undefined,
    })),
  };
}

const PERIOD_TABS: Array<{ key: KlinePeriod; label: string }> = [
  { key: "intraday", label: "分时" },
  { key: "day", label: "日K" },
  { key: "week", label: "周K" },
  { key: "month", label: "月K" },
];

const TARGET_LINE_COLORS = {
  light: ["#806039", "#42677f", "#2d6b58", "#984941", "#526b8a", "#785384"],
  dark: ["#e7b87e", "#a6c7df", "#8bd5bb", "#f0a19a", "#a6b9d6", "#d7ade4"],
  warm: ["#84592e", "#426579", "#3b6952", "#9b453a", "#566582", "#785487"],
  sage: ["#795b28", "#3e617e", "#356a4c", "#96453d", "#565f88", "#78517e"],
  ocean: ["#785b2d", "#385f83", "#326a53", "#96473e", "#5b5f8b", "#78527e"],
  lavender: ["#7b5a2e", "#3e6280", "#356a52", "#974642", "#5d5c8a", "#79507d"],
} satisfies Record<ChartTheme, string[]>;
const INTRADAY_REFRESH_MS = 30_000;

interface KlineSectionProps {
  symbol: string;
  exchange: string;
  theme: ChartTheme;
  targetLevels: ReadonlyArray<{ id: string; name: string; price: number }>;
  demo: boolean;
}

function isTradingHours(now: Date): boolean {
  const shanghai = new Date(now.getTime() + 8 * 60 * 60 * 1_000);
  const day = shanghai.getUTCDay();
  if (day === 0 || day === 6) return false;

  const minutes = shanghai.getUTCHours() * 60 + shanghai.getUTCMinutes();

  return (minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 35)
    || (minutes >= 12 * 60 + 55 && minutes <= 15 * 60 + 5);
}

export function KlineSection({ symbol, exchange, theme, targetLevels, demo }: KlineSectionProps) {
  const [period, setPeriod] = useState<KlinePeriod>("intraday");
  const canonicalSymbol = `${symbol}.${exchange}`;
  const intraday = period === "intraday";
  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ["kline", canonicalSymbol, period],
    queryFn: () => loadKline({ symbol: canonicalSymbol, period, limit: 320 }),
    enabled: !demo,
    retry: false,
  });

  useEffect(() => {
    if (demo || !intraday) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && isTradingHours(new Date())) {
        void refetch({ cancelRefetch: false });
      }
    }, INTRADAY_REFRESH_MS);

    return () => window.clearInterval(timer);
  }, [demo, intraday, refetch]);

  const chartPayload = useMemo(() => (data ? toChartData(data) : { data: [], previousClose: null }), [data]);

  const lineColors = TARGET_LINE_COLORS[theme];
  const targetLines = useMemo<TargetPriceLine[]>(
    () => targetLevels.map((level, index) => ({
      id: level.id,
      name: level.name,
      price: level.price,
      color: lineColors[index % lineColors.length],
    })),
    [targetLevels, lineColors],
  );

  const lastBar = chartPayload.data.at(-1) ?? null;
  const previousClose = chartPayload.previousClose;
  const change = lastBar && previousClose ? lastBar.close - previousClose : null;
  const changePercent = lastBar && previousClose ? ((lastBar.close - previousClose) / previousClose) * 100 : null;

  return (
    <div className="detail-section kline-section">
      <div className="detail-section-heading kline-heading">
        <div>
          <span className="panel-kicker">行情走势</span>
          <strong>K 线</strong>
        </div>
        <div className={`kline-tabs ${styles.klineControls}`} role="group" aria-label="K 线周期" hidden={demo}>
          {PERIOD_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={period === tab.key}
              className={`kline-tab${period === tab.key ? " active" : ""}`}
              onClick={() => setPeriod(tab.key)}
            >
              {tab.label}
            </button>
          ))}
          <button
            type="button"
            className="icon-button kline-refresh"
            title="刷新K线"
            aria-label="刷新K线"
            disabled={demo || isFetching}
            onClick={() => void refetch()}
          >
            <RefreshCw size={14} className={isFetching ? "spin" : undefined} />
          </button>
        </div>
      </div>

      {!demo && lastBar && (
        <div className="kline-quote-strip">
          <span className={change === null ? "" : change > 0 ? "quote-up" : change < 0 ? "quote-down" : ""}>{lastBar.close.toFixed(2)}</span>
          {change !== null && changePercent !== null && (
            <span className={change > 0 ? "quote-up" : change < 0 ? "quote-down" : ""}>
              {change > 0 ? "+" : ""}{change.toFixed(2)} ({change > 0 ? "+" : ""}{changePercent.toFixed(2)}%)
            </span>
          )}
          <span>{data?.kind === "intraday" ? data.tradingDay : data?.bars.at(-1)?.date}</span>
          <span>开 {lastBar.open.toFixed(2)}</span>
          <span>高 <em className="quote-up">{lastBar.high.toFixed(2)}</em></span>
          <span>低 <em className="quote-down">{lastBar.low.toFixed(2)}</em></span>
          <span>量 {formatVolume(lastBar.volume ?? 0)}</span>
        </div>
      )}

      {demo && <p className="kline-demo-note">演示模式不加载实盘 K 线；登录后可查看分时 / 日 K / 周 K / 月 K，以及买入档位目标价。</p>}
      {!demo && lastBar && isFetching && <p className={styles.chartNotice} role="status">正在更新当前周期…</p>}
      {!demo && lastBar && isError && <p className={styles.chartNotice} role="status">更新失败，仍显示上次成功读取的行情。</p>}
      <div className="kline-body" hidden={demo}>
        {!demo && isPending ? (
          <p className="kline-status" role="status">正在读取当前周期行情…</p>
        ) : !demo && !lastBar && isError ? (
          <div className="kline-status">
            <p role="alert">暂时无法读取当前周期行情。</p>
            <button type="button" className="outline-button" onClick={() => void refetch()}>重试</button>
          </div>
        ) : !demo && lastBar ? (
          <KlineChart
            key={`${canonicalSymbol}-${period}`}
            period={period}
            data={chartPayload.data}
            previousClose={chartPayload.previousClose}
            targetLines={targetLines}
            theme={theme}
          />
        ) : !demo && <p className="kline-status">当前周期暂无行情。</p>}
      </div>
      {!demo && lastBar && !intraday && targetLines.length > 0 && (
        <div className="kline-legend">
          {targetLines.map((line) => (
            <span key={line.id}><i style={{ color: line.color }} />{line.name} {line.price.toFixed(2)}</span>
          ))}
          <span className="kline-legend-note">虚线为你的买入档位目标价</span>
        </div>
      )}
    </div>
  );
}

function formatVolume(lots: number): string {
  if (lots >= 100_000_000) return `${(lots / 100_000_000).toFixed(2)}亿手`;
  if (lots >= 10_000) return `${(lots / 10_000).toFixed(1)}万手`;
  return `${Math.round(lots).toLocaleString("zh-CN")}手`;
}
