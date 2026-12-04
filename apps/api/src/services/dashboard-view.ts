import { isUsableDps } from "@dividend-radar/core/market-data";
import { calculateDividendRadar } from "@dividend-radar/core/dividend";
import { serializeDividendRadarSnapshot } from "@dividend-radar/core/snapshot-view";
import { deriveDashboardStatus } from "@dividend-radar/core/dashboard-status";
import type {
  DashboardRows, DashboardView, DashboardStockView, DashboardAlertView, DashboardHistoryView,
} from "@dividend-radar/contracts";

type BuyLevelRow = DashboardRows["levels"][number];
type HistoryRow = DashboardRows["history"][number];
type StockRow = DashboardRows["stocks"][number];

function toBuyLevel(row: BuyLevelRow): DashboardView["stocks"][number]["buyLevels"][number] {
  return {
    id: row.id,
    name: row.name,
    targetYield: String(row.target_yield),
    targetAmount: String(row.target_amount),
    sortOrder: row.sort_order,
    enabled: row.enabled,
  };
}

function toHistory(row: HistoryRow, stock: StockRow | undefined, levelName: string | null): DashboardHistoryView {
  return {
    id: row.id,
    stockId: row.stock_id,
    stockName: stock?.name ?? stock?.symbol ?? "未知股票",
    symbol: stock?.symbol ?? "未知代码",
    levelName,
    notificationKind: row.notification_kind,
    price: Number(row.price),
    dividendYield: Number(row.dividend_yield),
    sustainableDps: Number(row.sustainable_dps),
    message: row.message,
    quoteSource: row.quote_source,
    triggeredAt: row.triggered_at,
    readAt: row.read_at,
    resolution: row.resolution,
    resolutionNote: row.resolution_note,
    resolvedAt: row.resolved_at,
    snoozedUntil: row.snoozed_until ?? null,
  };
}

/**
 * The dashboard aggregation and all financial calculations live on the server.
 * The browser only renders the resulting view model.
 */
export function buildDashboardView(rows: DashboardRows, now = Date.now()): DashboardView {
  const { memberships, stocks, watchlists, profiles, positions, levels, snapshots, alertStates, history, unreadCount } = rows;

  const stockById = new Map(stocks.map((stock) => [stock.id, stock]));
  const watchlistById = new Map(watchlists.map((item) => [item.id, item]));
  const profileByStock = new Map(profiles.map((item) => [item.stock_id, item]));
  const positionByStock = new Map(positions.map((item) => [item.stock_id, item]));
  const levelsByStock = new Map<string, BuyLevelRow[]>();
  const latestSnapshotByStock = new Map<string, (typeof snapshots)[number]>();
  const alertStateByLevel = new Map<string, (typeof alertStates)[number]>();
  const levelNames = new Map(levels.map((level) => [level.id, level.name]));
  const stockNames = new Map(stocks.map((stock) => [stock.id, stock.name ?? stock.symbol]));
  const groupsByStock = new Map<string, DashboardRows["watchlists"]>();
  for (const membership of memberships) {
    const group = membership.watchlist_id ? watchlistById.get(membership.watchlist_id) : undefined;
    if (!group) continue;
    const groups = groupsByStock.get(membership.stock_id) ?? [];
    groups.push(group);
    groupsByStock.set(membership.stock_id, groups);
  }

  for (const level of levels) {
    const entries = levelsByStock.get(level.stock_id) ?? [];
    entries.push(level);
    levelsByStock.set(level.stock_id, entries);
  }
  for (const snapshot of snapshots) {
    if (!latestSnapshotByStock.has(snapshot.stock_id)) {
      latestSnapshotByStock.set(snapshot.stock_id, snapshot);
    }
  }
  for (const state of alertStates) {
    alertStateByLevel.set(`${state.stock_id}:${state.buy_level_id}`, state);
  }

  const dashboardStocks: DashboardStockView[] = [];
  const dashboardAlerts: DashboardAlertView[] = [];
  const seenStocks = new Set<string>();

  for (const membership of memberships) {
    if (seenStocks.has(membership.stock_id)) continue;
    seenStocks.add(membership.stock_id);

    const stock = stockById.get(membership.stock_id);
    if (!stock) continue;

    const profile = profileByStock.get(membership.stock_id);
    const quote = latestSnapshotByStock.get(membership.stock_id);
    const effectiveDps = profile?.sustainable_dps ?? null;
    const buyLevels = (levelsByStock.get(membership.stock_id) ?? [])
      .map(toBuyLevel)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
    const position = positionByStock.get(membership.stock_id);
    const groups = groupsByStock.get(stock.id) ?? [];

    const base = {
      id: stock.id,
      symbol: stock.symbol,
      name: stock.name ?? stock.symbol,
      exchange: stock.exchange,
      group: groups.map((group) => group.name).join("、") || "未分组",
      groupIds: groups.map((group) => group.id),
      quoteSource: quote?.quote_source ?? null,
      quotedAt: quote?.quoted_at ?? null,
      autoDps: profile?.auto_dps === null || profile?.auto_dps === undefined ? null : String(profile.auto_dps),
      sustainableDps: effectiveDps === null || effectiveDps === undefined ? null : String(effectiveDps),
      dpsNote: profile?.dps_note ?? null,
      dpsUpdatedAt: profile?.dps_updated_at ?? null,
      dpsRefreshError: profile?.dps_refresh_error ?? null,
      buyLevels,
      position: position ? {
        shares: Number(position.shares),
        averageCost: position.average_cost === null ? null : Number(position.average_cost),
        targetAmount: position.target_amount === null ? null : Number(position.target_amount),
        netInvestment: position.net_investment,
        dilutedCost: position.diluted_cost,
        sellAdjustedCost: position.sell_adjusted_cost,
      } : null,
    };

    for (const level of buyLevels) {
      const state = alertStateByLevel.get(`${membership.stock_id}:${level.id}`);
      dashboardAlerts.push({
        id: level.id,
        stockId: membership.stock_id,
        stockName: base.name,
        symbol: base.symbol,
        levelName: level.name,
        targetYield: String(level.targetYield),
        targetAmount: String(level.targetAmount),
        enabled: level.enabled,
        state: state?.state ?? "waiting",
        lastYield: state?.last_yield ?? null,
        lastTriggeredAt: state?.last_triggered_at ?? null,
        rearmedAt: state?.rearmed_at ?? null,
      });
    }

    if (!effectiveDps || !quote) {
      dashboardStocks.push({
        ...base,
        price: quote ? Number(quote.price) : null,
        snapshot: null,
        status: "pending",
        statusLabel: "待配置",
      });
      continue;
    }

    const snapshot = calculateDividendRadar(String(effectiveDps), String(quote.price), buyLevels);
    dashboardStocks.push({
      ...base,
      price: Number(quote.price),
      snapshot: serializeDividendRadarSnapshot(snapshot),
      ...deriveDashboardStatus(snapshot),
      ...(!isUsableDps(profile?.dps_updated_at, profile?.dps_refresh_error, now) ? { status: "error" as const, statusLabel: "分红数据待核验" } : {}),
    });
  }

  return {
    stocks: dashboardStocks,
    notifications: history.slice(0, 3).map((row) => ({
      stock: stockNames.get(row.stock_id) ?? "未知股票",
      detail: row.message.split("\n")[0] ?? "股息率提醒",
      type: row.notification_kind ?? "unknown",
      triggeredAt: row.triggered_at,
    })),
    alerts: dashboardAlerts,
    history: history.map((row) => toHistory(
      row,
      stockById.get(row.stock_id),
      row.buy_level_id ? levelNames.get(row.buy_level_id) ?? null : null,
    )),
    unreadCount,
    pendingCount: rows.pendingCount,
  };
}
