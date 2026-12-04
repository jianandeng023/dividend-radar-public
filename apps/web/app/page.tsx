"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { demoNotifications, demoStocks, type DashboardStock } from "../lib/demo-data";
import { loadDashboardData, type DashboardData } from "../lib/dashboard-data";
import { ApiError, currentUser, signIn, signOut, signUp, updateProfile, type AppUser } from "../lib/api-client";
import {
  addWatchlistStock,
  bulkGroupStocks,
  undoBulkGroup,
  createWatchlistGroup,
  deleteWatchlistGroup,
  listWatchlistGroups,
  moveWatchlistStock,
  removeWatchlistStockFromGroup,
  type WatchlistTarget,
  renameWatchlistGroup,
  removeWatchlistStock,
  undoWatchlistAction,
  followWatchlistStock,
  searchWatchlistStocks,
  type WatchlistGroup,
  type BulkGroupInput,
} from "../lib/watchlist-api";
import { refreshQuoteSnapshots } from "../lib/quote-api";
import { refreshDividendProfiles } from "../lib/dividend-api";
import { deleteBuyLevel, saveBuyLevel, type BuyLevelInput } from "../lib/buy-level-api";
import { deletePosition, savePosition, type PositionInput } from "../lib/position-api";
import { markAlertHistoryRead, setBuyLevelEnabled } from "../lib/alert-api";
import { resolveAlert } from "../lib/notification-api";
import { dashboardKeys, optimisticMarkRead, optimisticResolveAlert, optimisticToggleAlert } from "../lib/dashboard-cache";
import { type BrowserNotificationPermission } from "../components/BrowserNotificationDialog";
import { DataErrorScreen, LoadingScreen, LoginScreen } from "../components/AuthEntryScreens";
import { DashboardView } from "../components/DashboardView";
import type { DashboardAlert, DashboardAlertHistory } from "../lib/dashboard-data";
import type { AlertResolution, AlertState } from "@dividend-radar/contracts";
import type { BuyLevel } from "@dividend-radar/core/dividend";
import { GROUP_PALETTE } from "../lib/group-colors";

const demoAlerts: DashboardAlert[] = demoStocks.flatMap((stock) => stock.buyLevels.map((level) => {
  const evaluation = stock.snapshot?.levels.find((item) => item.level.id === level.id);
  const currentYield = stock.snapshot?.currentYield.toNumber() ?? 0;
  const targetYield = Number(level.targetYield);
  const state: AlertState = evaluation?.reached
    ? "triggered"
    : currentYield >= targetYield - 0.0015 ? "approaching" : "waiting";

  return {
    id: level.id,
    stockId: stock.id,
    stockName: stock.name,
    symbol: stock.symbol,
    levelName: level.name,
    targetYield: String(level.targetYield),
    targetAmount: String(level.targetAmount),
    enabled: true,
    state,
    lastYield: currentYield,
    lastTriggeredAt: null,
    rearmedAt: null,
  };
}));

const demoHistory: DashboardAlertHistory[] = demoNotifications.map((item, index) => {
  const stock = demoStocks.find((entry) => entry.name === item.stock);
  return {
    id: `demo-history-${index}`,
    stockId: stock?.id ?? "demo-stock",
    stockName: item.stock,
    symbol: stock?.symbol ?? "",
    levelName: null,
    notificationKind: item.type === "rearmed" ? null : item.type,
    price: stock?.price ?? 0,
    dividendYield: stock?.snapshot?.currentYield.toNumber() ?? 0,
    sustainableDps: Number(stock?.sustainableDps ?? 0),
    message: item.detail,
    quoteSource: "demo",
    triggeredAt: "2026-08-08T01:42:00.000Z",
    readAt: null,
    resolution: "pending" as AlertResolution,
    resolutionNote: null,
    resolvedAt: null,
  };
});

const demoGroups: WatchlistGroup[] = [...new Set(demoStocks.map((stock) => stock.group))].map((name, index) => ({
  id: `demo-group-${index}`,
  name,
  sortOrder: index,
  color: GROUP_PALETTE[index % GROUP_PALETTE.length],
  stockCount: demoStocks.filter((stock) => stock.group === name).length,
}));

function showBrowserNotification(alert: DashboardAlertHistory): void {
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") {
    return;
  }

  try {
    const notification = new Notification(`${alert.stockName}股息提醒`, {
      body: alert.message.split("\n")[0] ?? "股息率达到提醒档位",
      tag: `dividend-radar-${alert.id}`,
    });
    notification.onclick = () => {
      window.focus();
      window.location.hash = `stock/${encodeURIComponent(alert.stockId)}`;
      notification.close();
    };
  } catch {
    // The in-app alert remains visible when the browser disallows system notifications.
  }
}

export default function DashboardPage() {
  const isDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"loading" | "demo" | "login" | "authenticated" | "error">(isDemo ? "demo" : "loading");
  const [user, setUser] = useState<AppUser | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [realtimeAlert, setRealtimeAlert] = useState<DashboardAlertHistory | null>(null);
  const [demoReadIds, setDemoReadIds] = useState<Set<string>>(new Set());
  const [demoResolutions, setDemoResolutions] = useState<Record<string, AlertResolution>>({});
  const [browserNotificationPermission, setBrowserNotificationPermission] = useState<BrowserNotificationPermission>("default");
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const accountGeneration = useRef(0);
  const addRefreshRequest = useRef(0);
  const knownAlertIds = useRef<Set<string>>(new Set(isDemo ? demoHistory.map((item) => item.id) : []));
  const notifiedAlertIds = useRef<Set<string>>(new Set());

  const dashboardQuery = useQuery({
    queryKey: dashboardKeys.all,
    queryFn: ({ signal }) => loadDashboardData(signal),
    enabled: mode === "authenticated",
    staleTime: 30_000,
    retry: 2,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  const groupsQuery = useQuery({
    queryKey: dashboardKeys.groups,
    queryFn: listWatchlistGroups,
    enabled: mode === "authenticated",
    staleTime: 30_000,
    retry: 2,
    refetchOnWindowFocus: true,
  });

  const data = dashboardQuery.data;
  const stocks: DashboardStock[] = mode === "demo" ? demoStocks : data?.stocks ?? [];
  const groups: WatchlistGroup[] = mode === "demo" ? demoGroups : groupsQuery.data ?? [];
  const alerts: DashboardAlert[] = mode === "demo" ? demoAlerts : data?.alerts ?? [];
  const history: DashboardAlertHistory[] = mode === "demo"
    ? demoHistory.map((item) => {
        const resolution = demoResolutions[item.id] ?? item.resolution;
        return {
          ...item,
          readAt: demoReadIds.has(item.id) ? "demo" : item.readAt,
          resolution,
          resolvedAt: resolution === "pending" ? null : "demo",
        };
      })
    : data?.history ?? [];
  const unreadCount = mode === "demo"
    ? demoHistory.filter((item) => !demoReadIds.has(item.id) && (demoResolutions[item.id] ?? item.resolution) !== "dismissed").length
    : data?.unreadCount ?? 0;
  const pendingCount = mode === "demo"
    ? history.filter((item) => item.resolution === "pending" || item.resolution === "later").length
    : data?.pendingCount ?? 0;
  const pollingError = dashboardQuery.isError
    ? "看板更新失败，当前显示上次成功读取的数据。"
    : groupsQuery.isError ? "分组更新失败，当前显示上次成功读取的分组。" : null;

  useEffect(() => {
    setBrowserNotificationPermission(
      window.isSecureContext && "Notification" in window ? Notification.permission : "unsupported",
    );
  }, []);

  const clearUser = useCallback(() => {
    accountGeneration.current += 1;
    setRefreshNotice(null);
    setUser(null);
    queryClient.removeQueries({ queryKey: dashboardKeys.all });
    queryClient.removeQueries({ queryKey: dashboardKeys.groups });
    knownAlertIds.current = new Set();
    notifiedAlertIds.current = new Set();
    setRealtimeAlert(null);
    setMode("login");
  }, [queryClient]);

  const loadRealData = useCallback(async (nextUser: AppUser) => {
    setMode("loading");
    setErrorMessage(null);
    try {
      const [verifiedUser, dashboard] = await Promise.all([
        currentUser(),
        queryClient.fetchQuery({ queryKey: dashboardKeys.all, queryFn: ({ signal }) => loadDashboardData(signal), staleTime: 0 }),
        queryClient.fetchQuery({ queryKey: dashboardKeys.groups, queryFn: listWatchlistGroups, staleTime: 0 }),
      ]);
      if (!verifiedUser || verifiedUser.id !== nextUser.id) {
        clearUser();
        return;
      }
      knownAlertIds.current = new Set(dashboard.history.map((item) => item.id));
      notifiedAlertIds.current = new Set();
      setRealtimeAlert(null);
      setUser(verifiedUser);
      setMode("authenticated");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "读取数据失败");
      setMode("error");
    }
  }, [clearUser, queryClient]);

  const retryLoad = useCallback(async () => {
    try {
      const nextUser = await currentUser();
      if (nextUser) await loadRealData(nextUser);
      else clearUser();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "读取账户失败");
      setMode("error");
    }
  }, [clearUser, loadRealData]);

  useEffect(() => {
    if (!isDemo) void retryLoad();
  }, [isDemo, retryLoad]);

  useEffect(() => {
    if (dashboardQuery.error instanceof ApiError && dashboardQuery.error.status === 401) {
      clearUser();
    }
  }, [dashboardQuery.error, clearUser]);

  useEffect(() => {
    if (mode !== "authenticated" || !user || !data) return;
    const newAlerts = data.history.filter((item) => !knownAlertIds.current.has(item.id));
    knownAlertIds.current = new Set(data.history.map((item) => item.id));
    if (newAlerts.length === 0) return;

    setRealtimeAlert(newAlerts[0]);
    if (browserNotificationPermission !== "granted") return;
    for (const newAlert of newAlerts) {
      if (notifiedAlertIds.current.has(newAlert.id)) continue;
      notifiedAlertIds.current.add(newAlert.id);
      showBrowserNotification(newAlert);
    }
  }, [data, browserNotificationPermission, mode, user]);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all }),
      queryClient.invalidateQueries({ queryKey: dashboardKeys.groups }),
    ]);
  }, [queryClient]);

  const markReadMutation = useMutation({
    mutationFn: (alertId: string) => markAlertHistoryRead(alertId),
    onMutate: async (alertId: string) => {
      await queryClient.cancelQueries({ queryKey: dashboardKeys.all });
      const previous = queryClient.getQueryData<DashboardData>(dashboardKeys.all);
      queryClient.setQueryData<DashboardData>(dashboardKeys.all, (current) => optimisticMarkRead(current, alertId));
      return { previous };
    },
    onError: (_error, _alertId, context) => {
      if (context?.previous) queryClient.setQueryData(dashboardKeys.all, context.previous);
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: dashboardKeys.all }); },
  });

  const resolveAlertMutation = useMutation({
    mutationFn: (input: { alertId: string; resolution: AlertResolution; note?: string; snoozedUntil?: string | null }) =>
      resolveAlert(input.alertId, { resolution: input.resolution, note: input.note, snoozedUntil: input.snoozedUntil }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: dashboardKeys.all });
      const previous = queryClient.getQueryData<DashboardData>(dashboardKeys.all);
      queryClient.setQueryData<DashboardData>(dashboardKeys.all, (current) =>
        optimisticResolveAlert(current, input.alertId, input.resolution));
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(dashboardKeys.all, context.previous);
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: dashboardKeys.all }); },
  });

  const toggleAlertMutation = useMutation({
    mutationFn: (input: { stockId: string; levelId: string; enabled: boolean }) =>
      setBuyLevelEnabled(input.stockId, input.levelId, input.enabled),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: dashboardKeys.all });
      const previous = queryClient.getQueryData<DashboardData>(dashboardKeys.all);
      queryClient.setQueryData<DashboardData>(dashboardKeys.all, (current) =>
        optimisticToggleAlert(current, input.stockId, input.levelId, input.enabled));
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(dashboardKeys.all, context.previous);
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: dashboardKeys.all }); },
  });

  if (mode === "loading") return <LoadingScreen />;
  if (mode === "login") {
    return <LoginScreen
      onLogin={async (email, password) => {
        const nextUser = await signIn(email, password);
        await loadRealData(nextUser);
        return { error: null, notice: null };
      }}
      onRegister={async (email, password) => {
        await signUp(email, password);
        return { error: null, notice: "注册成功，请登录" };
      }}
    />;
  }
  if (mode === "error") {
    return <DataErrorScreen message={errorMessage ?? "未知错误"} onRetry={() => void retryLoad()} />;
  }

  const addStock = async (symbol: string, target: WatchlistTarget): Promise<string> => {
    if (!user) throw new Error("请先登录账户");
    const generation = accountGeneration.current;
    const added = await addWatchlistStock(symbol, target);
    if (generation !== accountGeneration.current) return "股票已加入自选";
    void refreshAll();
    if (added.isNewStock === false) {
      return `已将${added.stock.name ?? added.stock.symbol}加入分组`;
    }

    const request = ++addRefreshRequest.current;
    const name = added.stock.name ?? added.stock.symbol;
    const addedSymbol = `${added.stock.symbol}.${added.stock.exchange}`;
    setRefreshNotice(`已添加${name}，正在获取行情和分红数据…`);
    void Promise.allSettled([refreshQuoteSnapshots(), refreshDividendProfiles()]).then(async ([quote, dividend]) => {
      if (generation !== accountGeneration.current) return;
      await refreshAll();
      if (generation !== accountGeneration.current || request !== addRefreshRequest.current) return;
      const quoteFailed = quote.status === "rejected" || !quote.value.quotes.some((item) => item.symbol === addedSymbol);
      const dividendFailed = dividend.status === "rejected" || !dividend.value.stocks.some((item) => item.symbol === addedSymbol);
      setRefreshNotice(quoteFailed || dividendFailed
        ? `已添加${name}，${quoteFailed && dividendFailed ? "行情与分红" : quoteFailed ? "行情" : "分红"}暂未更新，可点击刷新重试。`
        : `${name}的行情和分红数据已更新`);
    });
    return `已添加${name}`;
  };

  const removeStock = async (stock: DashboardStock) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    const result = await removeWatchlistStock(stock.id);
    await refreshAll();
    return result;
  };

  const moveStock = async (stockId: string, fromGroupId: string, toGroupId: string) => {
    await moveWatchlistStock(stockId, fromGroupId, toGroupId);
    await refreshAll();
  };

  const removeFromGroup = async (stockId: string, groupId: string) => {
    const result = await removeWatchlistStockFromGroup(stockId, groupId);
    await refreshAll();
    return result;
  };

  const undoWatchlist = async (token: string) => {
    await undoWatchlistAction(token);
    await refreshAll();
  };

  const joinGroup = async (stockId: string, groupId: string) => {
    await followWatchlistStock(stockId, groupId);
    await refreshAll();
  };

  const bulkGroup = async (stockIds: string[], destinationGroupId: string, mode: BulkGroupInput["mode"], sourceGroupId?: string | null) => {
    const result = await bulkGroupStocks({ stockIds, destinationGroupId, mode, ...(sourceGroupId !== undefined ? { sourceGroupId } : {}) });
    await refreshAll();
    return result;
  };

  const undoBulk = async (token: string) => {
    await undoBulkGroup(token);
    await refreshAll();
  };

  const createGroup = async (name: string, color: string) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    await createWatchlistGroup(name, groups.length, color);
    await refreshAll();
  };

  const renameGroup = async (groupId: string, name: string, color: string) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    await renameWatchlistGroup(groupId, name, color);
    await refreshAll();
  };

  const deleteGroup = async (group: WatchlistGroup) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    await deleteWatchlistGroup(group);
    await refreshAll();
  };

  const saveLevel = async (stockId: string, input: BuyLevelInput, sortOrder: number) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    const saved = await saveBuyLevel(stockId, input, sortOrder);
    await refreshAll();
    return saved;
  };

  const deleteLevel = async (stockId: string, levelId: string) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    await deleteBuyLevel(stockId, levelId);
    await refreshAll();
  };

  const updatePosition = async (stockId: string, input: PositionInput | null): Promise<boolean> => {
    if (!user) throw new Error("请先登录账户");
    const generation = accountGeneration.current;
    await queryClient.cancelQueries({ queryKey: dashboardKeys.all });
    try {
      const position = input ? await savePosition(stockId, input) : (await deletePosition(stockId), null);
      if (generation !== accountGeneration.current) return false;
      queryClient.setQueryData<DashboardData>(dashboardKeys.all, (current) => current && ({
        ...current,
        stocks: current.stocks.map((stock) => stock.id === stockId ? { ...stock, position } : stock),
      }));
    } catch (error) {
      if (generation === accountGeneration.current) void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      throw error;
    }
    try {
      await queryClient.invalidateQueries({ queryKey: dashboardKeys.all }, { throwOnError: true });
      return true;
    } catch {
      return false;
    }
  };

  const toggleAlert = async (stockId: string, levelId: string, enabled: boolean) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    await toggleAlertMutation.mutateAsync({ stockId, levelId, enabled });
  };

  const toggleStockAlerts = async (stockId: string, enabled: boolean) => {
    if (!user) {
      throw new Error("请先登录账户");
    }

    const stockLevels = alerts.filter((alert) => alert.stockId === stockId);
    const results = await Promise.allSettled(stockLevels.map((alert) => setBuyLevelEnabled(stockId, alert.id, enabled)));
    await refreshAll();
    if (results.some((result) => result.status === "rejected")) {
      throw new Error("部分档位更新失败，请检查档位状态后重试。");
    }
  };

  const markHistoryRead = async (alertId: string) => {
    if (!user) {
      setDemoReadIds((current) => new Set(current).add(alertId));
      return;
    }

    await markReadMutation.mutateAsync(alertId);
  };

  const resolveHistoryAlert = async (alertId: string, resolution: AlertResolution, note?: string, snoozedUntil?: string | null) => {
    if (!user) {
      setDemoResolutions((current) => ({ ...current, [alertId]: resolution }));
      return;
    }

    await resolveAlertMutation.mutateAsync({ alertId, resolution, note, snoozedUntil });
  };

  const requestBrowserNotificationPermission = async () => {
    if (!window.isSecureContext || !("Notification" in window)) {
      setBrowserNotificationPermission("unsupported");
      return;
    }

    const permission = await Notification.requestPermission();
    setBrowserNotificationPermission(permission);
  };

  return (
    <DashboardView
      stocks={stocks}
      watchlistGroups={groups}
      alerts={alerts}
      history={history}
      unreadCount={unreadCount}
      pendingCount={pendingCount}
      isDemo={mode === "demo"}
      user={user}
      onSaveProfile={async (input) => {
        if (!user) throw new Error("请先登录账户");
        const generation = accountGeneration.current;
        const updated = await updateProfile(input);
        if (generation === accountGeneration.current) {
          setUser((current) => current?.id === updated.id ? updated : current);
        }
      }}
      onSignOut={async () => { if (mode === "authenticated") { await signOut(); clearUser(); } }}
      onExitDemo={() => setMode("login")}
      onRefresh={async () => {
        if (!user) return null;

        const [quoteResult, dividendResult] = await Promise.allSettled([
          refreshQuoteSnapshots(),
          refreshDividendProfiles(),
        ]);
        await refreshAll();

        const messages: string[] = [];
        if (quoteResult.status === "fulfilled") {
          const { processed, errors } = quoteResult.value;
          messages.push(errors?.length
            ? `行情已更新 ${processed} 只，${errors.length} 只暂未获取`
            : `行情已更新 ${processed} 只`);
        } else {
          messages.push(`行情刷新失败：${quoteResult.reason instanceof Error ? quoteResult.reason.message : "未知错误"}`);
        }
        if (dividendResult.status === "fulfilled") {
          const result = dividendResult.value;
          messages.push(result.skipped > 0
            ? `DPS 已自动更新 ${result.processed} 只，跳过 ${result.skipped} 只`
            : `DPS 已自动更新 ${result.processed} 只`);
          const reasons = result.errors.slice(0, 3).map((item) => `${item.symbol}：${item.message}`);
          if (reasons.length) {
            messages.push(`未获取原因：${reasons.join("；")}${result.errors.length > 3 ? "…" : ""}`);
          }
        } else {
          messages.push(`DPS 刷新失败：${dividendResult.reason instanceof Error ? dividendResult.reason.message : "未知错误"}`);
        }

        if (quoteResult.status === "rejected" && dividendResult.status === "rejected") {
          throw new Error(messages.join("；"));
        }

        return messages.join("；");
      }}
      onAddStock={addStock}
      onSearchStocks={searchWatchlistStocks}
      onSaveLevel={saveLevel}
      onDeleteLevel={deleteLevel}
      onSavePosition={(stockId, input) => updatePosition(stockId, input)}
      onDeletePosition={(stockId) => updatePosition(stockId, null)}
      onToggleAlert={toggleAlert}
      onToggleStock={toggleStockAlerts}
      onRemoveStock={removeStock}
      onMoveStock={moveStock}
      onRemoveFromGroup={removeFromGroup}
      onUndoWatchlist={undoWatchlist}
      onJoinGroup={joinGroup}
      onBulkGroup={bulkGroup}
      onUndoBulk={undoBulk}
      onCreateGroup={createGroup}
      onRenameGroup={renameGroup}
      onDeleteGroup={deleteGroup}
      onMarkHistoryRead={markHistoryRead}
      onResolveAlert={resolveHistoryAlert}
      pollingError={pollingError}
      refreshNotice={refreshNotice}
      onRetryDashboard={refreshAll}
      realtimeAlert={realtimeAlert}
      onDismissRealtimeAlert={() => setRealtimeAlert(null)}
      browserNotificationPermission={browserNotificationPermission}
      onRequestBrowserNotificationPermission={requestBrowserNotificationPermission}
    />
  );
}
