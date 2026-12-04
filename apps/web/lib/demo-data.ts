import { calculateDividendRadar, type BuyLevel } from "@dividend-radar/core/dividend";

export interface DashboardStock {
  id: string;
  symbol: string;
  name: string;
  exchange: "SH" | "SZ";
  group: string;
  groupIds?: string[];
  price: number | null;
  quoteSource: string | null;
  quotedAt: string | null;
  sustainableDps: string | null;
  dpsNote?: string | null;
  dpsUpdatedAt?: string | null;
  dpsRefreshError?: string | null;
  autoDps: string | null;
  buyLevels: BuyLevel[];
  position: DashboardPosition | null;
  snapshot: ReturnType<typeof calculateDividendRadar> | null;
  status: "pending" | "waiting" | "approaching" | "triggered" | "opportunity" | "error";
  statusLabel: string;
}

export interface DashboardPosition {
  shares: number;
  averageCost: number | null;
  sellAdjustedCost?: number | null;
  targetAmount: number | null;
  dilutedCost?: number | null;
  netInvestment?: number | null;
}

interface DemoStockInput {
  id: string;
  symbol: string;
  name: string;
  exchange: "SH" | "SZ";
  group: string;
  price: string;
  sustainableDps: string;
  buyLevels: BuyLevel[];
}

const inputs: DemoStockInput[] = [
  {
    id: "stock-601728",
    symbol: "601728",
    name: "中国电信",
    exchange: "SH",
    group: "核心收息",
    price: "5.42",
    sustainableDps: "0.272",
    buyLevels: [
      { id: "601728-1", name: "一级", targetYield: "0.050", targetAmount: "10000", sortOrder: 1, enabled: true },
      { id: "601728-2", name: "二级", targetYield: "0.055", targetAmount: "15000", sortOrder: 2, enabled: true },
      { id: "601728-3", name: "三级", targetYield: "0.060", targetAmount: "15000", sortOrder: 3, enabled: true },
    ],
  },
  {
    id: "stock-600941",
    symbol: "600941",
    name: "中国移动",
    exchange: "SH",
    group: "核心收息",
    price: "106.80",
    sustainableDps: "6.83",
    buyLevels: [
      { id: "600941-1", name: "一级", targetYield: "0.060", targetAmount: "10000", sortOrder: 1, enabled: true },
      { id: "600941-2", name: "二级", targetYield: "0.065", targetAmount: "15000", sortOrder: 2, enabled: true },
      { id: "600941-3", name: "三级", targetYield: "0.070", targetAmount: "15000", sortOrder: 3, enabled: true },
    ],
  },
  {
    id: "stock-601398",
    symbol: "601398",
    name: "工商银行",
    exchange: "SH",
    group: "银行",
    price: "7.18",
    sustainableDps: "0.306",
    buyLevels: [
      { id: "601398-1", name: "一级", targetYield: "0.045", targetAmount: "8000", sortOrder: 1, enabled: true },
      { id: "601398-2", name: "二级", targetYield: "0.050", targetAmount: "10000", sortOrder: 2, enabled: true },
      { id: "601398-3", name: "三级", targetYield: "0.055", targetAmount: "12000", sortOrder: 3, enabled: true },
    ],
  },
  {
    id: "stock-601857",
    symbol: "601857",
    name: "中国石油",
    exchange: "SH",
    group: "能源",
    price: "9.62",
    sustainableDps: "0.436",
    buyLevels: [
      { id: "601857-1", name: "一级", targetYield: "0.045", targetAmount: "8000", sortOrder: 1, enabled: true },
      { id: "601857-2", name: "二级", targetYield: "0.050", targetAmount: "12000", sortOrder: 2, enabled: true },
      { id: "601857-3", name: "三级", targetYield: "0.055", targetAmount: "15000", sortOrder: 3, enabled: true },
    ],
  },
  {
    id: "stock-000333",
    symbol: "000333",
    name: "美的集团",
    exchange: "SZ",
    group: "核心收息",
    price: "68.20",
    sustainableDps: "4.80",
    buyLevels: [
      { id: "000333-1", name: "一级", targetYield: "0.065", targetAmount: "10000", sortOrder: 1, enabled: true },
      { id: "000333-2", name: "二级", targetYield: "0.070", targetAmount: "15000", sortOrder: 2, enabled: true },
      { id: "000333-3", name: "三级", targetYield: "0.075", targetAmount: "15000", sortOrder: 3, enabled: true },
    ],
  },
];

import { deriveDashboardStatus } from "@dividend-radar/core/dashboard-status";
export const deriveStatus = deriveDashboardStatus;

export const demoStocks: DashboardStock[] = inputs.map((input) => {
  const snapshot = calculateDividendRadar(input.sustainableDps, input.price, input.buyLevels);

  return {
    ...input,
    symbol: input.symbol,
    price: Number(input.price),
    quoteSource: "demo",
    quotedAt: "2026-08-08T09:42:00+08:00",
    autoDps: null,
    buyLevels: input.buyLevels,
    position: null,
    snapshot,
    ...deriveStatus(snapshot),
  };
});

export const demoNotifications = [
  { time: "08-08 09:42", stock: "中国电信", detail: "进入一级买入区", type: "triggered" as const },
  { time: "08-08 09:18", stock: "中国石油", detail: "接近二级买入区", type: "approaching" as const },
  { time: "08-07 15:10", stock: "工商银行", detail: "已重新武装", type: "rearmed" as const },
];

export type DashboardNotification = Omit<(typeof demoNotifications)[number], "type"> & { type: "approaching" | "triggered" | "rearmed" | "unknown" };
