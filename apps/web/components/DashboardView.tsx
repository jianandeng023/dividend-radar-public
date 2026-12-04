"use client";

import { useQuery } from "@tanstack/react-query";
import { loadDividendEvidence } from "../lib/dividend-evidence-api";
import { listNotificationChannels } from "../lib/notification-api";
import { dashboardKeys } from "../lib/dashboard-cache";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, CircleHelp, LayoutDashboard, ListChecks, Menu, Plus, RefreshCw, Search, Settings2 } from "lucide-react";
import type { DashboardStock } from "../lib/demo-data";
import type { DashboardAlert, DashboardAlertHistory } from "../lib/dashboard-data";
import type { StockSearchResult, WatchlistGroup, WatchlistTarget, WatchlistRemoval } from "../lib/watchlist-api";
import type { BuyLevelInput } from "../lib/buy-level-api";
import type { PositionInput } from "../lib/position-api";
import type { BuyLevel } from "@dividend-radar/core/dividend";
import type { AlertResolution, AppUser } from "@dividend-radar/contracts";
import { evaluateOnboarding } from "@dividend-radar/experience";
import { BrandIcon } from "./BrandIcon";
import { DashboardNotices, type DashboardNotice } from "./DashboardNotices";
import { MarketSessionStatus } from "./MarketSessionStatus";
import { StockRow } from "./StockRow";
import { GroupManager } from "./GroupManager";
import { StockGroupsDialog } from "./StockGroupsDialog";
import { SettingsDialog } from "./SettingsDialog";
import type { BrowserNotificationPermission } from "./BrowserNotificationDialog";
import { track } from "../lib/telemetry";
import { AddStockDialog } from "./AddStockDialog";
import { BuyLevelDialog } from "./BuyLevelDialog";
import { AlertCenterDialog } from "./AlertCenterDialog";
import { StockDetailDialog } from "./StockDetailDialog";
import { HelpDialog } from "./HelpDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { ResizableSidebar } from "./ResizableSidebar";
import { ThemePicker, useTheme } from "./ThemePicker";
import { formatFullDateTime, formatQuoteTime } from "../lib/time-format";
import { isReferenceQuote } from "../lib/quote-freshness";
import { PortfolioDialog } from "./PortfolioDialog";
import type { DividendEvidenceView } from "./DividendEvidencePanel";
import type { EntryKind } from "../lib/investment-api";
import { ProfileDialog, type ProfileInput } from "./ProfileDialog";
import profileStyles from "./ProfileDialog.module.css";
import { WatchlistUndoToast, type UndoNotice } from "./WatchlistUndoToast";
import { BulkGroupDialog } from "./BulkGroupDialog";
import bulkStyles from "./BulkSelectionBar.module.css";
import toolbarStyles from "./WatchlistToolbar.module.css";

const statusFilters = {
  all: "全部",
  reached: "已达目标",
  approaching: "接近目标",
  attention: "需关注",
  paused: "已暂停",
} as const;
type StockStatusFilter = keyof typeof statusFilters;

export interface DashboardViewProps {
  stocks: DashboardStock[];
  watchlistGroups: WatchlistGroup[];
  alerts: DashboardAlert[];
  history: DashboardAlertHistory[];
  unreadCount: number;
  pendingCount: number;
  isDemo: boolean;
  user: AppUser | null;
  onSaveProfile: (input: ProfileInput) => Promise<void>;
  onSignOut: () => Promise<void>;
  onExitDemo: () => void;
  onRefresh: () => Promise<string | null>;
  onRetryDashboard: () => Promise<void>;
  onAddStock: (symbol: string, target: WatchlistTarget) => Promise<string>;
  onSearchStocks: (query: string, signal?: AbortSignal) => Promise<StockSearchResult[]>;
  onSaveLevel: (stockId: string, input: BuyLevelInput, sortOrder: number) => Promise<BuyLevel>;
  onDeleteLevel: (stockId: string, levelId: string) => Promise<void>;
  onSavePosition: (stockId: string, input: PositionInput) => Promise<boolean>;
  onDeletePosition: (stockId: string) => Promise<boolean>;
  onToggleAlert: (stockId: string, levelId: string, enabled: boolean) => Promise<void>;
  onToggleStock: (stockId: string, enabled: boolean) => Promise<void>;
  onRemoveStock: (stock: DashboardStock) => Promise<WatchlistRemoval>;
  onMoveStock: (stockId: string, fromGroupId: string, toGroupId: string) => Promise<void>;
  onRemoveFromGroup: (stockId: string, groupId: string) => Promise<WatchlistRemoval>;
  onUndoWatchlist: (token: string) => Promise<void>;
  onJoinGroup: (stockId: string, groupId: string) => Promise<void>;
  onBulkGroup: (stockIds: string[], destinationGroupId: string, mode: "add" | "move" | "replace", sourceGroupId?: string | null) => Promise<{ selected: number; changed: number; alreadyInTarget: number; undo?: { token: string; expiresAt: string } }>;
  onUndoBulk: (token: string) => Promise<void>;
  onCreateGroup: (name: string, color: string) => Promise<void>;
  onRenameGroup: (groupId: string, name: string, color: string) => Promise<void>;
  onDeleteGroup: (group: WatchlistGroup) => Promise<void>;
  onMarkHistoryRead: (alertId: string) => Promise<void>;
  onResolveAlert: (alertId: string, resolution: AlertResolution, note?: string, snoozedUntil?: string | null) => Promise<void>;
  pollingError: string | null;
  refreshNotice: string | null;
  realtimeAlert: DashboardAlertHistory | null;
  onDismissRealtimeAlert: () => void;
  browserNotificationPermission: BrowserNotificationPermission;
  onRequestBrowserNotificationPermission: () => Promise<void>;
}

export function DashboardView({
  stocks, watchlistGroups, alerts, history, unreadCount, pendingCount, isDemo, user, onSaveProfile,
  onSignOut, onExitDemo, onRefresh, onRetryDashboard, onAddStock, onSearchStocks, onSaveLevel, onDeleteLevel, onSavePosition, onDeletePosition,
  onToggleAlert, onToggleStock, onRemoveStock, onMoveStock, onRemoveFromGroup, onUndoWatchlist, onJoinGroup, onBulkGroup, onUndoBulk,
  onCreateGroup, onRenameGroup, onDeleteGroup, onMarkHistoryRead, onResolveAlert, pollingError,
  refreshNotice, realtimeAlert, onDismissRealtimeAlert, browserNotificationPermission, onRequestBrowserNotificationPermission,
}: DashboardViewProps) {
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StockStatusFilter>("all");
  const [sortMode, setSortMode] = useState<"opportunity" | "distance">("opportunity");
  const [now, setNow] = useState(() => Date.now());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [removingStockId, setRemovingStockId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [undoNotice, setUndoNotice] = useState<UndoNotice | null>(null);
  const [undoKind, setUndoKind] = useState<"single" | "bulk">("single");
  const [isBulkSelecting, setIsBulkSelecting] = useState(false);
  const [selectedStockIds, setSelectedStockIds] = useState<Set<string>>(() => new Set());
  const [isBulkDialogOpen, setIsBulkDialogOpen] = useState(false);
  const previousBulkAccount = useRef(user?.id);
  const bulkEntryRef = useRef<HTMLButtonElement>(null);
  const bulkDoneRef = useRef<HTMLButtonElement>(null);
  const bulkSelectAllRef = useRef<HTMLInputElement>(null);
  const [groupActionBusy, setGroupActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNoticeValue] = useState<string | null>(null);
  const [actionNoticeRevision, setActionNoticeRevision] = useState(0);
  const setActionNotice = (notice: string | null) => {
    setActionNoticeValue(notice);
    if (notice) setActionNoticeRevision((value) => value + 1);
  };
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [detailStockId, setDetailStockId] = useState<string | null>(null);
  const [groupStockId, setGroupStockId] = useState<string | null>(null);
  const [isAlertCenterOpen, setIsAlertCenterOpen] = useState(false);
  const [portfolio, setPortfolio] = useState<{
    stockId?: string;
    alertId?: string;
    entryKind?: EntryKind;
    tab?: "overview" | "records" | "dividends" | "data";
    dividendView?: DividendEvidenceView;
  } | null>(null);
  const [heldOnly, setHeldOnly] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const previousMobileVerification = useRef<string | null>(null);
  const previousMobileAccount = useRef(user?.id);
  const [mobileVerificationUpdate, setMobileVerificationUpdate] = useState<string | null>(null);
  const theme = useTheme();
  const notificationChannels = useQuery({ queryKey: [...dashboardKeys.all, "notificationChannels"], queryFn: ({ signal }) => listNotificationChannels(signal), enabled: !isDemo, retry: false });
  const dividendEvidence = useQuery({ queryKey: [...dashboardKeys.all, "dividend-evidence"], queryFn: ({ signal }) => loadDividendEvidence(signal), enabled: !isDemo, staleTime: 60_000 });
  const recentDpsChanges = dividendEvidence.data?.changes.filter((change) => change.previousDps !== null && Date.now() - Date.parse(change.changedAt) < 7 * 86400000) ?? [];
  const mobileVerified = notificationChannels.data?.some((channel) => channel.enabled && channel.confirmedAt);
  const mobileVerification = notificationChannels.data?.filter((channel) => channel.enabled && channel.confirmedAt)
    .map((channel) => `${channel.id}:${channel.confirmedAt}`).sort().join("|");
  useEffect(() => {
    if (previousMobileAccount.current !== user?.id) {
      previousMobileVerification.current = null;
      previousMobileAccount.current = user?.id;
      setMobileVerificationUpdate(null);
    }
    if (mobileVerification === undefined) return;
    if (previousMobileVerification.current !== null && mobileVerification && mobileVerification !== previousMobileVerification.current) {
      setMobileVerificationUpdate(mobileVerification);
    }
    previousMobileVerification.current = mobileVerification;
  }, [mobileVerification, user?.id]);


  const activeGroup = watchlistGroups.find((group) => group.id === selectedGroupId);
  const groupColors = useMemo(() => new Map(watchlistGroups.map((group) => [
    group.id, group.color,
  ])), [watchlistGroups]);
  const stockById = useMemo(() => new Map(stocks.map((stock) => [stock.id, stock])), [stocks]);
  const detailStock = detailStockId ? stockById.get(detailStockId) : undefined;
  const editingStock = editingStockId ? stockById.get(editingStockId) : undefined;
  const groupStock = groupStockId ? stockById.get(groupStockId) : undefined;
  const removingStock = removingStockId ? stockById.get(removingStockId) : undefined;

  useEffect(() => {
    setSelectedStockIds((previous) => {
      const next = new Set([...previous].filter((id) => stockById.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [stockById]);

  useEffect(() => {
    if (previousBulkAccount.current !== user?.id) {
      previousBulkAccount.current = user?.id;
      setSelectedStockIds(new Set());
      setIsBulkSelecting(false);
      setIsBulkDialogOpen(false);
    }
  }, [user?.id]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1121px)");
    const closeOnDesktop = () => { if (desktop.matches) setIsMobileNavOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  useEffect(() => {
    const openStockFromHash = () => {
      const match = window.location.hash.match(/^#stock\/(.+)$/);
      if (!match) return;
      try {
        const stockId = decodeURIComponent(match[1]);
        if (!stockById.has(stockId)) return;
        setDetailStockId(stockId);
        window.history.replaceState(null, "", "#watchlist");
      } catch { /* invalid link */ }
    };
    window.addEventListener("hashchange", openStockFromHash);
    openStockFromHash();
    return () => window.removeEventListener("hashchange", openStockFromHash);
  }, [stockById]);

  const entries = useMemo(() => stocks.map((stock) => {
    const reference = !isDemo && isReferenceQuote(stock.quotedAt, now);
    const paused = stock.buyLevels.length > 0 && !stock.buyLevels.some((level) => level.enabled);
    const reached = !reference && !paused && stock.status !== "error" && Boolean(stock.snapshot?.levels.some((level) => level.reached));
    const approaching = !reference && stock.status === "approaching" && !paused;
    const attention = stock.status === "error" || reference || !stock.snapshot || stock.buyLevels.length === 0;
    return { stock, reference, paused, reached, approaching, attention };
  }), [stocks, now, isDemo]);
  const reachedCount = entries.filter((entry) => entry.reached).length;
  const attentionCount = entries.filter((entry) => entry.attention).length;
  const latestQuoteAt = stocks.reduce<string | null>((latest, stock) => {
    const timestamp = Date.parse(stock.quotedAt ?? "");
    return Number.isFinite(timestamp) && (!latest || timestamp > Date.parse(latest)) ? stock.quotedAt : latest;
  }, null);
  const onboarding = evaluateOnboarding({
    stockCount: stocks.length,
    dpsReadyCount: stocks.filter((stock) => stock.sustainableDps !== null).length,
    levelReadyCount: stocks.filter((stock) => stock.buyLevels.length > 0).length,
  });

  const groupEntries = entries.filter(({ stock }) => !activeGroup ||
    (stock.groupIds ? stock.groupIds.includes(activeGroup.id) : stock.group === activeGroup.name));
  const normalizedQuery = query.trim().toLowerCase();
  const filteredEntries = groupEntries
    .filter((entry) => {
      const { stock } = entry;
      const match = !normalizedQuery || [stock.name, stock.symbol, `${stock.symbol}.${stock.exchange}`]
        .some((value) => value.toLowerCase().includes(normalizedQuery));
      return match && (!heldOnly || Number(stock.position?.shares ?? 0) > 0) && (statusFilter === "all" || entry[statusFilter]);
    })
    .sort((left, right) => {
      if (sortMode === "opportunity") {
        const rank = (entry: typeof left) => entry.reached ? 0 : entry.approaching ? 1 : entry.paused ? 4 : entry.attention ? 3 : 2;
        const difference = rank(left) - rank(right);
        if (difference) return difference;
      }
      const distance = (entry: typeof left) => entry.stock.snapshot?.distanceToNext?.yield.toNumber() ?? Infinity;
      return distance(left) - distance(right) || left.stock.symbol.localeCompare(right.stock.symbol);
    });

  const selectedStocks = stocks.filter((stock) => selectedStockIds.has(stock.id));
  const visibleIds = filteredEntries.map(({ stock }) => stock.id);
  const visibleSelectedCount = visibleIds.filter((id) => selectedStockIds.has(id)).length;
  const hiddenSelectedCount = selectedStocks.length - visibleSelectedCount;
  const allVisibleSelected = visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;
  const canSelectAllVisible = allVisibleSelected || selectedStockIds.size + visibleIds.length - visibleSelectedCount <= 200;
  const selectionLimitReached = selectedStockIds.size >= 200 || (!allVisibleSelected && !canSelectAllVisible);

  const toggleStockSelection = (stockId: string, checked: boolean) => {
    setSelectedStockIds((previous) => {
      const next = new Set(previous);
      if (checked && next.size < 200 && stockById.has(stockId)) next.add(stockId);
      if (!checked) next.delete(stockId);
      return next;
    });
  };

  const toggleVisibleSelection = (checked: boolean) => {
    setSelectedStockIds((previous) => {
      const next = new Set(previous);
      if (checked && next.size + visibleIds.filter((id) => !next.has(id)).length > 200) return previous;
      for (const id of visibleIds) checked ? next.add(id) : next.delete(id);
      return next;
    });
  };

  const exitBulkMode = () => {
    setIsBulkDialogOpen(false);
    setIsBulkSelecting(false);
    setSelectedStockIds(new Set());
    requestAnimationFrame(() => bulkEntryRef.current?.focus());
  };

  const changeGroup = (groupId: string | null) => {
    if (groupId !== selectedGroupId && selectedStockIds.size > 0) {
      setSelectedStockIds(new Set());
      setActionNotice("已切换分组，之前选择的股票已清空。");
    }
    setSelectedGroupId(groupId);
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setActionError(null);
    setActionNotice(null);
    try {
      setActionNotice(await onRefresh());
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "刷新数据失败");
    } finally {
      setIsRefreshing(false);
    }
  };

  const removeStock = async (stock: DashboardStock) => {
    if (isRemoving) return;
    setIsRemoving(true);
    setRemoveError(null);
    setActionError(null);
    try {
      const result = await onRemoveStock(stock);
      setRemovingStockId(null);
      setGroupStockId(null);
      setUndoKind("single");
      setUndoNotice({ ...result.undo, message: `已取消自选「${stock.name}」。持仓与账本已保留，买入提醒已暂停。` });
    } catch (error) {
      const message = error instanceof Error ? error.message : "取消自选失败";
      setRemoveError(message);
      setActionError(message);
    } finally {
      setIsRemoving(false);
    }
  };

  const requestRemoveStock = (stock: DashboardStock) => {
    if (stock.position && stock.position.shares > 0 || stock.buyLevels.some((level) => level.enabled)) {
      setRemoveError(null);
      setRemovingStockId(stock.id);
    } else { void removeStock(stock); }
  };

  const removeFromGroup = async (stockId: string, groupId: string) => {
    const result = await onRemoveFromGroup(stockId, groupId);
    const stockName = stockById.get(stockId)?.name ?? "股票";
    const groupName = watchlistGroups.find((group) => group.id === groupId)?.name ?? "分组";
    setUndoKind("single");
    setUndoNotice({ ...result.undo, message: `已将「${stockName}」移出「${groupName}」，仍保留在全部自选。` });
  };

  const removeFromActiveGroup = async (stockId: string) => {
    if (!activeGroup || groupActionBusy) return;
    setGroupActionBusy(true); setActionError(null);
    try { await removeFromGroup(stockId, activeGroup.id); }
    catch (error) { setActionError(error instanceof Error ? error.message : "移出分组失败"); }
    finally { setGroupActionBusy(false); }
  };

  const signOut = async () => {
    setIsSigningOut(true);
    setActionError(null);
    try {
      await onSignOut();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "退出登录失败");
    } finally {
      setIsSigningOut(false);
    }
  };

  const openSettings = () => {
    track("settings_link_clicked");
    setIsMobileNavOpen(false);
    setIsSettingsOpen(true);
  };

  const clearFilters = () => {
    setQuery("");
    setStatusFilter("all");
    setHeldOnly(false);
  };

  const focusFilter = (filter: StockStatusFilter) => {
    changeGroup(null);
    setQuery("");
    setStatusFilter((current) => current === filter ? "all" : filter);
  };

  const dashboardNotices: DashboardNotice[] = [];
  if (actionNotice) dashboardNotices.push({ id: `action:${actionNoticeRevision}:${actionNotice}`, transient: true, content: <span>{actionNotice}</span> });
  if (refreshNotice && refreshNotice !== actionNotice) dashboardNotices.push({ id: `refresh:${refreshNotice}`, transient: true, content: <span>{refreshNotice}</span> });
  if (realtimeAlert) dashboardNotices.push({
    id: `alert:${realtimeAlert.id}`, updateKeys: [`alert:${realtimeAlert.id}`],
    content: <><span><strong>收到新的股息提醒</strong> · {realtimeAlert.message.split("\n")[0]}</span>
      <button className="text-button" type="button" onClick={() => {
        if (stockById.has(realtimeAlert.stockId)) setDetailStockId(realtimeAlert.stockId);
        else setIsAlertCenterOpen(true);
        onDismissRealtimeAlert();
      }}>查看提醒</button></>,
  });
  if (!isDemo && mobileVerified) dashboardNotices.push({
    id: "mobile-verified", updateKeys: mobileVerificationUpdate ? [`mobile:${mobileVerificationUpdate}`] : [],
    content: <><span>手机提醒已验证 · 可在设置查看渠道与投递状态</span><button className="text-button" type="button" onClick={openSettings}>查看设置</button></>,
  });
  if (!isDemo && onboarding.isComplete && notificationChannels.isSuccess && !mobileVerified) dashboardNotices.push({
    id: "mobile-unverified", content: <><span>站内监控已就绪 · 手机提醒尚未验证。连接微信或 Bark 并确认收到测试提醒。</span>
      <button className="text-button" type="button" onClick={openSettings}>配置通知</button></>,
  });
  if (recentDpsChanges.length > 0) dashboardNotices.push({
    id: "dps-changes", updateKeys: recentDpsChanges.map((change) => `dps:${change.id}`),
    content: <><span>近七天 {recentDpsChanges.length} 条分红估算变化，参考价可能调整。</span>
      <button className="text-button" type="button" onClick={() => setPortfolio({ tab: "dividends", dividendView: "changes" })}>查看变化与依据</button></>,
  });

  const renderNavigation = () => (
    <>
      <nav className="side-nav" aria-label="主导航">
        <a className="nav-item active" href="#watchlist" onClick={() => setIsMobileNavOpen(false)}><LayoutDashboard size={17} />自选看板</a>
        <button className="nav-item" type="button" onClick={() => { setIsMobileNavOpen(false); setIsAlertCenterOpen(true); }}>
          <Bell size={17} />提醒中心{pendingCount > 0 && <span className="nav-count" aria-label={`待处理 ${pendingCount} 条`}>{pendingCount > 99 ? "99+" : pendingCount}</span>}
        </button>
        {!isDemo && <button className="nav-item" type="button" onClick={() => { setIsMobileNavOpen(false); setPortfolio({}); }}><LayoutDashboard size={17} />持仓与股息</button>}
        <button className="nav-item" type="button" onClick={openSettings}><Settings2 size={17} />设置</button>
      </nav>
      <div className="sync-state">
        {isDemo ? "演示数据" : pollingError ? "看板同步失败" : latestQuoteAt ? `最近行情 ${formatQuoteTime(latestQuoteAt)}` : "暂无行情"}
      </div>
    </>
  );

  const emptyTitle = stocks.length === 0 ? "暂无自选股" : groupEntries.length === 0 ? "这个分组暂无股票" : "没有符合条件的股票";
  const emptyHint = stocks.length === 0
    ? "添加股票后，系统会获取行情和每股分红。"
    : groupEntries.length === 0 ? "可将已有自选股移入本组，也可以添加股票。" : "试试其他名称或代码，或清除当前筛选。";
  const setupStock = stocks.find((stock) => stock.sustainableDps !== null && !stock.buyLevels.length);

  return (
    <main className="app-shell">
      <ResizableSidebar>
        <div className="brand-lockup">
          <BrandIcon />
          <div><strong>股息雷达</strong><span>A 股股息看板</span></div>
        </div>
        {renderNavigation()}
      </ResizableSidebar>
      <section className="content-area">
        <header className="topbar">
          <button className="icon-button mobile-menu" type="button" aria-label="打开导航"
            aria-haspopup="dialog" aria-expanded={isMobileNavOpen} onClick={() => setIsMobileNavOpen(true)}><Menu size={20} /></button>
          <div className="breadcrumb"><strong>股息雷达</strong></div>
          <div className="topbar-actions">
            <ThemePicker />
            <button className="icon-button" type="button" title="查看帮助" aria-label="查看帮助" onClick={() => setIsHelpOpen(true)}><CircleHelp size={19} /></button>
            {!isDemo && <details className="account-menu">
              <summary className="top-avatar" aria-label="账户菜单">
                {user?.avatar ? <img className={profileStyles.menuAvatar} src={user.avatar} alt="" />
                  : Array.from(user?.displayName || user?.email || "账")[0].toUpperCase()}
              </summary>
              <div className="account-menu-panel">
                {user?.displayName && <strong>{user.displayName}</strong>}
                <span>{user?.email}</span>
                <button className="outline-button" type="button" onClick={() => setIsProfileOpen(true)}>个人资料</button>
                <button className="outline-button" type="button" disabled={isSigningOut} onClick={() => void signOut()}>
                  {isSigningOut ? "正在退出…" : "退出登录"}
                </button>
              </div>
            </details>}
          </div>
        </header>
        <div className={`page-content${isBulkSelecting ? ` ${bulkStyles.pageWithBulkBar}` : ""}`} id="watchlist">
          <div className="page-heading">
            <div>
              <h1>自选看板</h1>
              <p className="last-updated">
                {isDemo ? "演示行情 · 非实时" : latestQuoteAt ? `最近行情 ${formatFullDateTime(latestQuoteAt)}` : "等待行情数据"}
              </p>
              {!isDemo && <MarketSessionStatus />}
            </div>
            <div className="heading-actions">
              {isDemo ? <button className="primary-button" type="button" onClick={onExitDemo}>登录或注册</button> : <>
                <button className="outline-button heading-refresh" type="button" onClick={() => void handleRefresh()}
                  disabled={isRefreshing} aria-label="刷新行情和分红"><RefreshCw size={16} className={isRefreshing ? "spin" : ""} />{isRefreshing ? "刷新中…" : "刷新"}</button>
                <button className="primary-button" type="button" onClick={() => setIsAddOpen(true)}><Plus size={17} />添加股票</button>
              </>}
            </div>
          </div>
          {actionError && <p className="action-error" role="alert">{actionError}</p>}
          {pollingError && <div className="action-error" role="status">{pollingError} <button className="text-button" type="button" onClick={() => void onRetryDashboard()}>重试</button></div>}
          <DashboardNotices key={user?.id ?? "demo"} accountKey={user?.id ?? "demo"} notices={dashboardNotices} />

          {(stocks.length > 0 || pendingCount > 0) && <section className="metric-strip task-summary" aria-label="今日关注">
            <button className="metric-item" type="button" onClick={() => setIsAlertCenterOpen(true)}><span>待处理提醒</span><strong>{pendingCount}<small> 条</small></strong></button>
            <button className="metric-item" type="button" aria-pressed={statusFilter === "reached"} onClick={() => focusFilter("reached")}><span>已达目标</span><strong className="metric-green">{reachedCount}<small> 只</small></strong></button>
            <button className="metric-item" type="button" aria-pressed={statusFilter === "attention"} onClick={() => focusFilter("attention")}><span>需关注</span><strong className="metric-amber">{attentionCount}<small> 只</small></strong></button>
          </section>}

          {!isDemo && stocks.length > 0 && !onboarding.isComplete && <section className="onboarding-panel quick-start" aria-label="新手引导">
            <div><strong>{onboarding.current === "await_dps" ? "等待自动分红数据" : "设置第一个买入档位"}</strong>
              <p>{onboarding.current === "await_dps" ? "有分红数据后即可按目标股息率设置档位。" : "设置后，股息率达到目标时会收到站内提醒。"}</p></div>
            {onboarding.current === "await_dps" ? <button className="outline-button" type="button" disabled={isRefreshing} onClick={() => void handleRefresh()}>刷新数据</button>
              : setupStock && <button className="outline-button" type="button" onClick={() => setEditingStockId(setupStock.id)}>设置档位</button>}
          </section>}
          <section className="watchlist-section" aria-label="自选股票">
            <div className={`section-toolbar ${toolbarStyles.toolbar}`} id="stock-filters" tabIndex={-1}>
              <div className={toolbarStyles.groups}>
                <GroupManager groups={watchlistGroups} groupColors={groupColors} activeGroupId={activeGroup?.id ?? null} stockCount={stocks.length}
                  isDemo={isDemo} onSelect={(groupId) => {
                    changeGroup(groupId);
                    if (groupId === null) clearFilters();
                  }} onCreate={onCreateGroup} onRename={onRenameGroup} onDelete={onDeleteGroup} />
              </div>
              {stocks.length > 0 && <div className={`toolbar-tools ${toolbarStyles.tools}`}>
                <div className={toolbarStyles.actions}>
                  {!isDemo && !isBulkSelecting && <button ref={bulkEntryRef} type="button" className={`outline-button ${bulkStyles.entry} ${toolbarStyles.batch}`} onClick={() => {
                    setIsBulkSelecting(true); setActionError(null);
                    requestAnimationFrame(() => (bulkSelectAllRef.current?.disabled ? bulkDoneRef.current : bulkSelectAllRef.current)?.focus());
                  }}><ListChecks size={16} aria-hidden="true" />批量分组</button>}
                  <label className="held-filter"><input type="checkbox" checked={heldOnly} onChange={(event) => setHeldOnly(event.target.checked)} />仅持仓</label>
                </div>
                <div className={toolbarStyles.filters}>
                  <label className="search-box"><Search size={16} aria-hidden="true" /><input value={query} onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索名称或代码" aria-label="搜索股票名称或代码" /></label>
                  <div className={toolbarStyles.selects}>
                    <select className="toolbar-select" aria-label="机会状态" value={statusFilter}
                      onChange={(event) => setStatusFilter(event.target.value as StockStatusFilter)}>
                      {Object.entries(statusFilters).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                    </select>
                    <select className="toolbar-select" aria-label="股票排序" value={sortMode}
                      onChange={(event) => setSortMode(event.target.value as typeof sortMode)}>
                      <option value="opportunity">机会优先</option><option value="distance">距离优先</option>
                    </select>
                  </div>
                </div>
              </div>}
            </div>
            {isBulkSelecting && <div className={bulkStyles.bar} aria-label="批量分组操作" role="group">
              <div className={bulkStyles.selectionInfo}>
                <label className={bulkStyles.selectAll}>
                  <input type="checkbox" checked={allVisibleSelected} disabled={visibleIds.length === 0 || !canSelectAllVisible}
                    ref={(node) => { bulkSelectAllRef.current = node; if (node) node.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected; }}
                    onChange={(event) => toggleVisibleSelection(event.target.checked)} />
                  全选当前显示
                </label>
                <span className={bulkStyles.selectionCount} aria-live="polite">已选 <strong>{selectedStocks.length}</strong> 只</span>
                {hiddenSelectedCount > 0 && <span className={bulkStyles.hiddenCount}>其中 {hiddenSelectedCount} 只因筛选未显示</span>}
              </div>
              <div className={bulkStyles.actions}>
                <button className="text-button" type="button" onClick={() => setSelectedStockIds(new Set())} disabled={selectedStocks.length === 0}>清空选择</button>
                <button ref={bulkDoneRef} className="outline-button" type="button" onClick={exitBulkMode}>完成</button>
                <button className="primary-button" type="button" onClick={() => setIsBulkDialogOpen(true)} disabled={selectedStocks.length === 0}>选择分组操作</button>
              </div>
              {selectionLimitReached && <p className={bulkStyles.limitHint}>每次最多选择 200 只，可缩小筛选范围后分批操作。</p>}
            </div>}
            {filteredEntries.length ? <>
              <div className="table-head" aria-hidden="true"><span>股票</span><span>现价</span><span>持仓 / 成本</span><span>当前股息率</span><span>下一档参考价</span><span>股息率差</span><span>状态与操作</span></div>
              <div className="stock-list">
                {filteredEntries.map(({ stock, reference }) => <StockRow key={stock.id} stock={stock} referenceQuote={reference}
                  groupColors={watchlistGroups.filter((group) => {
                    if (activeGroup) return group.id === activeGroup.id;
                    return stock.groupIds ? stock.groupIds.includes(group.id) : stock.group.split("、").includes(group.name);
                  }).map((group) => groupColors.get(group.id)!)}
                  onViewDetails={isBulkSelecting ? undefined : () => setDetailStockId(stock.id)}
                  onManagePosition={isDemo || isBulkSelecting ? undefined : () => setPortfolio({ stockId: stock.id, entryKind: "buy" })}
                  onEditLevels={isDemo || isBulkSelecting || stock.sustainableDps === null ? undefined : () => setEditingStockId(stock.id)}
                  activeGroupName={activeGroup?.name} actionBusy={isRemoving || groupActionBusy}
                  onRemoveFromGroup={activeGroup ? () => void removeFromActiveGroup(stock.id) : undefined}
                  onUnfollow={isDemo ? undefined : () => requestRemoveStock(stock)}
                  onManageGroups={isDemo || isBulkSelecting ? undefined : () => setGroupStockId(stock.id)}
                  selection={isBulkSelecting ? { selected: selectedStockIds.has(stock.id), disabled: !selectedStockIds.has(stock.id) && selectedStockIds.size >= 200,
                    onChange: (checked) => toggleStockSelection(stock.id, checked) } : undefined} />)}
              </div>
            </> : <div className="empty-state">
              <strong>{emptyTitle}</strong><span>{emptyHint}</span>
              {!isDemo && groupEntries.length === 0 && stocks.length > 0 && <button className="outline-button" type="button" onClick={() => { changeGroup(null); clearFilters(); }}>查看全部自选</button>}
              {groupEntries.length > 0 && <button className="outline-button" type="button" onClick={clearFilters}>清除筛选</button>}
            </div>}
            {stocks.length > 0 && <div className="table-footer"><span>显示 {filteredEntries.length} / {stocks.length} 只</span></div>}
          </section>
        </div>
      </section>
      {isMobileNavOpen && <Modal title="导航" titleId="navigation-title" panelClassName="navigation-panel"
        onClose={() => setIsMobileNavOpen(false)}>{renderNavigation()}</Modal>}
      {isAddOpen && <AddStockDialog groups={watchlistGroups} activeGroupId={activeGroup?.id ?? null} onClose={() => setIsAddOpen(false)}
        onSearch={onSearchStocks} onSubmit={async (symbol, target) => {
          const notice = await onAddStock(symbol, target);
          track("stock_added");
          setActionError(null);
          setActionNotice(notice);
          setIsAddOpen(false);
        }} />}
      {isAlertCenterOpen && <AlertCenterDialog stocks={stocks} alerts={alerts} history={history} unreadCount={unreadCount} pendingCount={pendingCount}
        isDemo={isDemo} onClose={() => setIsAlertCenterOpen(false)} onViewDetails={(stock) => setDetailStockId(stock.id)}
        bookkeepingOpen={Boolean(portfolio)} onRecordTrade={(stockId, alertId) => setPortfolio({ stockId, alertId })}
        onToggle={onToggleAlert} onToggleStock={onToggleStock} onMarkHistoryRead={onMarkHistoryRead} onResolveAlert={onResolveAlert} />}
      {detailStock && <StockDetailDialog stock={detailStock} alerts={alerts} history={history} onClose={() => setDetailStockId(null)}
        theme={theme} isDemo={isDemo} onResolveAlert={onResolveAlert}
        onViewDividendEvidence={() => { setDetailStockId(null); setPortfolio({ stockId: detailStock.id, tab: "dividends" }); }}
        onRecordTrade={(alertId) => { setDetailStockId(null); setPortfolio({ stockId: detailStock.id, alertId, entryKind: "buy" }); }}
        onSavePosition={onSavePosition} onDeletePosition={onDeletePosition}
        quoteLabel={!isDemo && isReferenceQuote(detailStock.quotedAt, now) ? "参考行情" : undefined}
        onEditLevels={isDemo || detailStock.sustainableDps === null ? undefined : () => setEditingStockId(detailStock.id)} />}
      {editingStock && <BuyLevelDialog key={editingStock.id} stock={editingStock} onClose={() => setEditingStockId(null)}
        onSave={onSaveLevel} onDelete={onDeleteLevel} />}
      {groupStock && <StockGroupsDialog stock={groupStock} groups={watchlistGroups} activeGroupId={activeGroup?.id ?? null}
        onClose={() => setGroupStockId(null)} onMove={onMoveStock} onRemoveFromGroup={removeFromGroup} onJoinGroup={onJoinGroup} />}
      {isBulkDialogOpen && <BulkGroupDialog stocks={selectedStocks} groups={watchlistGroups} activeGroup={activeGroup}
        onClose={() => setIsBulkDialogOpen(false)} onSubmit={async ({ stockIds, destinationGroupId, mode, sourceGroupId }) => {
          const result = await onBulkGroup(stockIds, destinationGroupId, mode, sourceGroupId);
          const groupName = watchlistGroups.find((group) => group.id === destinationGroupId)?.name ?? "目标分组";
          const message = result.changed === 0 ? `所选股票已在「${groupName}」，没有需要调整的股票。`
            : `已将 ${result.changed} 只股票${mode === "add" ? "加入" : "移动至"}「${groupName}」${result.alreadyInTarget ? `；${result.alreadyInTarget} 只原已在目标分组` : ""}。`;
          if (result.undo) { setUndoKind("bulk"); setUndoNotice({ ...result.undo, message }); }
          else setActionNotice(message);
          exitBulkMode();
        }} />}
      {portfolio && <PortfolioDialog accountId={user?.id} onClose={() => setPortfolio(null)} onChanged={onRetryDashboard}
        initialStockId={portfolio.stockId} initialAlertId={portfolio.alertId} initialEntryKind={portfolio.entryKind}
        initialTab={portfolio.tab} initialDividendView={portfolio.dividendView} />}
      {isSettingsOpen && <SettingsDialog permission={browserNotificationPermission} onClose={() => setIsSettingsOpen(false)} onRequestPermission={onRequestBrowserNotificationPermission} isDemo={isDemo} />}
      {isProfileOpen && user && <ProfileDialog user={user} onSave={onSaveProfile} onClose={() => setIsProfileOpen(false)} />}
      {isHelpOpen && <HelpDialog onClose={() => setIsHelpOpen(false)} />}
      {removingStock && <ConfirmDialog title={`取消自选「${removingStock.name}」？`} titleId="remove-stock-title"
        description={`${removingStock.position && removingStock.position.shares > 0 ? `你仍持有 ${removingStock.position.shares.toLocaleString("zh-CN")} 股。` : ""}该股票将从全部自选及所有分组移除，买入监控提醒暂停，尚未发送的提醒停止投递。持仓、交易、分红和成本计算保留，可在持仓总览继续查看与记账。重新加入后需手动启用原计划。`}
        confirmLabel="取消自选" cancelLabel="保留自选" isDanger isBusy={isRemoving} error={removeError} onCancel={() => setRemovingStockId(null)}
        onConfirm={() => void removeStock(removingStock)} />}
      {undoNotice && <WatchlistUndoToast key={undoNotice.token} notice={undoNotice} onUndo={async (token) => {
        if (undoKind === "bulk") {
          await onUndoBulk(token);
          setActionNotice("已撤销本次批量分组，股票已回到原分组。");
        } else {
          await onUndoWatchlist(token);
          changeGroup(null); clearFilters();
          setActionNotice("已撤销，原分组及买入计划启用状态已恢复。");
        }
      }} onDismiss={() => setUndoNotice(null)} />}
    </main>
  );
}
