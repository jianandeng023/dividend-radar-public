"use client";

import { useEffect, useRef } from "react";
import type { KlinePeriod } from "@dividend-radar/core";
import {
  dispose,
  init,
  registerIndicator,
  registerOverlay,
  type Chart,
  type DeepPartial,
  type KLineData,
  type OverlayCreateFiguresCallbackParams,
  type Styles,
} from "klinecharts";

export interface TargetPriceLine {
  id: string;
  name: string;
  price: number;
  color: string;
}

export type ChartTheme = "light" | "dark" | "warm" | "sage" | "ocean" | "lavender";

interface ChartPalette {
  axisText: string;
  grid: string;
  crosshair: string;
  up: string;
  down: string;
  noChange: string;
  areaLine: string;
  ma: [string, string, string];
  average: string;
}

const PALETTES: Record<ChartTheme, ChartPalette> = {
  light: {
    axisText: "#52616d",
    grid: "#e6edf1",
    crosshair: "#8a94a0",
    // A-share convention: red for rising, green for falling.
    up: "#c0564c",
    down: "#3f8f6b",
    noChange: "#8a94a0",
    areaLine: "#54748a",
    ma: ["#b15d56", "#3f8f6b", "#9d794a"],
    average: "#c49a47",
  },
  dark: {
    axisText: "#adb9c5",
    grid: "#232c35",
    crosshair: "#788390",
    up: "#e07a73",
    down: "#5fb793",
    noChange: "#8a94a0",
    areaLine: "#89a4bb",
    ma: ["#e07a73", "#5fb793", "#c49a64"],
    average: "#d9b15a",
  },
  warm: {
    axisText: "#695845",
    grid: "#e9dfd1",
    crosshair: "#806e5b",
    up: "#ae4c41",
    down: "#3e7557",
    noChange: "#746858",
    areaLine: "#87603d",
    ma: ["#ae4c41", "#3e7557", "#8a602e"],
    average: "#90652d",
  },
  sage: {
    axisText: "#475f52",
    grid: "#e0ece2",
    crosshair: "#788d7d",
    up: "#b54a42",
    down: "#377b57",
    noChange: "#728779",
    areaLine: "#4b785e",
    ma: ["#b54a42", "#377b57", "#987039"],
    average: "#91671e",
  },
  ocean: {
    axisText: "#4d6072",
    grid: "#e1eaf2",
    crosshair: "#7e92a2",
    up: "#b84c45",
    down: "#397d60",
    noChange: "#748697",
    areaLine: "#4a779b",
    ma: ["#b84c45", "#397d60", "#987039"],
    average: "#916b25",
  },
  lavender: {
    axisText: "#5b546b",
    grid: "#ebe5f3",
    crosshair: "#8d829a",
    up: "#b34a48",
    down: "#397f5e",
    noChange: "#81798c",
    areaLine: "#796091",
    ma: ["#b34a48", "#397f5e", "#977039"],
    average: "#906624",
  },
};

const TARGET_LINE_OVERLAY = "dividend-target-price-line";
const TARGET_LINE_GROUP = "target-price-lines";
const PREVIOUS_CLOSE_GROUP = "previous-close-line";
const VOLUME_PANE_ID = "volume-pane";
const INTRADAY_AVERAGE_INDICATOR = "dividend-intraday-average";

interface TargetLineExtendData {
  name: string;
  color: string;
}

let overlaysRegistered = false;

function registerChartExtensions(): void {
  if (overlaysRegistered) return;

  registerOverlay({
    name: TARGET_LINE_OVERLAY,
    totalStep: 1,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: true,
    createPointFigures: ({
      coordinates,
      bounding,
      overlay,
    }: OverlayCreateFiguresCallbackParams<TargetLineExtendData>) => {
      if (coordinates.length === 0) return [];

      const { color = "#9d794a", name = "" } = overlay.extendData ?? {};

      return [
        {
          type: "line",
          ignoreEvent: true,
          attrs: { coordinates: [{ x: 0, y: coordinates[0].y }, { x: bounding.width, y: coordinates[0].y }] },
          styles: { color, size: 1, style: "dashed" },
        },
        {
          type: "text",
          ignoreEvent: true,
          attrs: { x: 8, y: coordinates[0].y - 5, text: name, align: "left", baseline: "bottom" },
          styles: { color, size: 10, family: '"Avenir Next", "PingFang SC", system-ui, sans-serif' },
        },
      ];
    },
  });

  // Volume is normalized to lots while turnover stays in CNY, so the built-in
  // AVP indicator cannot be reused; the feed supplies the average price directly.
  registerIndicator({
    name: INTRADAY_AVERAGE_INDICATOR,
    shortName: "均价",
    series: "price",
    precision: 2,
    figures: [{ key: "averagePrice", title: "均价: ", type: "line" }],
    calc: (dataList: Array<KLineData & { averagePrice?: number | null }>) =>
      dataList.map((bar) => ({ averagePrice: bar.averagePrice ?? null })),
  });

  overlaysRegistered = true;
}

function buildStyles(palette: ChartPalette, intraday: boolean): DeepPartial<Styles> {
  return {
    grid: {
      horizontal: { color: palette.grid },
      vertical: { color: palette.grid },
    },
    candle: {
      type: intraday ? "area" : "candle_solid",
      bar: {
        upColor: palette.up,
        downColor: palette.down,
        noChangeColor: palette.noChange,
        upBorderColor: palette.up,
        downBorderColor: palette.down,
        noChangeBorderColor: palette.noChange,
        upWickColor: palette.up,
        downWickColor: palette.down,
        noChangeWickColor: palette.noChange,
      },
      area: {
        lineColor: palette.areaLine,
        lineSize: 1.5,
        value: "close",
        backgroundColor: [
          { offset: 0, color: `${palette.areaLine}26` },
          { offset: 1, color: `${palette.areaLine}00` },
        ],
      },
      tooltip: { showRule: "none" },
      priceMark: {
        last: {
          upColor: palette.up,
          downColor: palette.down,
          noChangeColor: palette.noChange,
        },
      },
    },
    indicator: {
      lines: [{ color: palette.ma[0] }, { color: palette.ma[1] }, { color: palette.ma[2] }, { color: palette.average, style: "dashed" }],
      tooltip: { showRule: "none" },
    },
    xAxis: {
      axisLine: { color: palette.grid },
      tickLine: { color: palette.grid },
      tickText: { color: palette.axisText },
    },
    yAxis: {
      axisLine: { color: palette.grid },
      tickLine: { color: palette.grid },
      tickText: { color: palette.axisText },
    },
    crosshair: {
      horizontal: {
        line: { color: palette.crosshair, style: "dashed" },
        text: { backgroundColor: palette.areaLine },
      },
      vertical: {
        line: { color: palette.crosshair, style: "dashed" },
        text: { backgroundColor: palette.areaLine },
      },
    },
  };
}

interface KlineChartProps {
  period: KlinePeriod;
  data: KLineData[];
  previousClose: number | null;
  targetLines: TargetPriceLine[];
  theme: ChartTheme;
}

export function KlineChart({ period, data, previousClose, targetLines, theme }: KlineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const intraday = period === "intraday";

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    registerChartExtensions();
    const chart = init(container, { styles: buildStyles(PALETTES[theme], intraday) });
    if (!chart) return;

    chart.setSymbol({ ticker: "ashare", pricePrecision: 2, volumePrecision: 0 });
    chart.setPeriod({ type: intraday ? "minute" : period, span: 1 });
    chart.setLocale("zh-CN");
    chart.setTimezone("Asia/Shanghai");
    chart.setOffsetRightDistance(12);
    chart.setDataLoader({ getBars: ({ callback }) => callback([]) });
    chart.createIndicator(
      intraday
        ? { name: INTRADAY_AVERAGE_INDICATOR, id: "intraday-average", paneId: "candle_pane" }
        : { name: "MA", id: "main-ma", paneId: "candle_pane", calcParams: [5, 10, 20] },
      true,
    );
    chart.createIndicator({ name: "VOL", id: "volume-indicator", paneId: VOLUME_PANE_ID });
    chart.setPaneOptions({ id: VOLUME_PANE_ID, height: 90, minHeight: 60 });
    chartRef.current = chart;

    const resizeObserver = new ResizeObserver(() => chart.resize());
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chartRef.current = null;
      dispose(chart);
    };
    // The chart is bound to one render mode; period switches remount through the parent key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intraday, period]);

  useEffect(() => {
    chartRef.current?.setStyles(buildStyles(PALETTES[theme], intraday));
  }, [theme, intraday]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || data.length === 0) return;

    chart.setDataLoader({ getBars: ({ callback }) => callback(data) });
  }, [data]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || data.length === 0) return;

    chart.removeOverlay({ groupId: TARGET_LINE_GROUP });
    if (intraday || targetLines.length === 0) return;

    const anchorTimestamp = data[0]?.timestamp ?? 0;
    chart.createOverlay(
      targetLines.map((line) => ({
        name: TARGET_LINE_OVERLAY,
        groupId: TARGET_LINE_GROUP,
        lock: true,
        points: [{ timestamp: anchorTimestamp, value: line.price }],
        extendData: { name: `${line.name} ${line.price.toFixed(2)}`, color: line.color } satisfies TargetLineExtendData,
      })),
    );
  }, [targetLines, intraday, data]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.removeOverlay({ groupId: PREVIOUS_CLOSE_GROUP });
    if (data.length === 0 || !intraday || previousClose === null) return;
    chart.createOverlay({
      name: TARGET_LINE_OVERLAY,
      groupId: PREVIOUS_CLOSE_GROUP,
      lock: true,
      points: [{ timestamp: data[0]?.timestamp ?? 0, value: previousClose }],
      extendData: { name: "昨收", color: PALETTES[theme].noChange },
    });
  }, [intraday, previousClose, theme, data]);

  return <div ref={containerRef} className="kline-canvas" data-theme={theme} style={theme !== "light" && theme !== "dark" ? { backgroundColor: "var(--panel)" } : undefined} role="img" aria-label="K 线走势图" />;
}
