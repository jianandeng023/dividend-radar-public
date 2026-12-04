"use client";

import { describeStockState, type StockStateDescriptor } from "@dividend-radar/experience";
import type { DashboardStock } from "../lib/demo-data";

export function describeStock(stock: DashboardStock): StockStateDescriptor {
  return describeStockState({
    price: stock.price,
    sustainableDps: stock.sustainableDps,
    buyLevelCount: stock.buyLevels.length,
    enabled: stock.buyLevels.length === 0 || stock.buyLevels.some((level) => level.enabled),
    status: stock.status,
  });
}

export function ExperienceStateBadge({ descriptor }: { descriptor: StockStateDescriptor }) {
  return (
    <span className={`experience-state experience-${descriptor.state}`} title={descriptor.explanation}>
      {descriptor.label}
    </span>
  );
}
