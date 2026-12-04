"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Clock, Pause, Play, X } from "lucide-react";
import { isActionable, RESOLUTION_LABELS } from "@dividend-radar/experience";
import type { AlertHistoryScope, AlertResolution, AlertState } from "@dividend-radar/contracts";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { dashboardKeys } from "../lib/dashboard-cache";
import { listAlertHistory } from "../lib/notification-api";
import { formatAlertDate } from "../lib/time-format";
import { alertPlanInput, alertPlanUpdate } from "../lib/alert-plan-time";
import { formatPercent, formatPrice } from "./StockRow";
import type { DashboardAlert, DashboardAlertHistory } from "../lib/dashboard-data";
import type { DashboardStock } from "../lib/demo-data";
import "./AlertCenterDialog.css";

type AlertCenterView = "pending" | "rules" | "history";
type RuleFilter = "all" | "active" | "approaching" | "disabled";

interface AlertCenterDialogProps {
  stocks: DashboardStock[];
  alerts: DashboardAlert[];
  history: DashboardAlertHistory[];
  pendingCount?: number;
  unreadCount?: number;
  onClose: () => void;
  onRecordTrade?: (stockId: string, alertId: string) => void;
  bookkeepingOpen: boolean;
  onViewDetails: (stock: DashboardStock) => void;
  onToggle: (stockId: string, levelId: string, enabled: boolean) => Promise<void>;
  onToggleStock: (stockId: string, enabled: boolean) => Promise<void>;
  onMarkHistoryRead: (alertId: string) => Promise<void>;
  onResolveAlert: (alertId: string, resolution: AlertResolution, note?: string, snoozedUntil?: string | null) => Promise<void>;
  isDemo: boolean;
}

export function alertStateLabel(state: AlertState): string {
  if (state === "approaching") return "接近目标";
  if (state === "triggered") return "已达到目标";
  if (state === "rearmed") return "等待再次触发";
  return "等待达到目标";
}

function matchesRule(alert: DashboardAlert, filter: RuleFilter) {
  if (filter === "active") return alert.enabled;
  if (filter === "approaching") return alert.enabled && alert.state === "approaching";
  if (filter === "disabled") return !alert.enabled;
  return true;
}

export function AlertCenterDialog({
  stocks, alerts, history, pendingCount, unreadCount, onClose, onViewDetails, onRecordTrade, bookkeepingOpen,
  onToggle, onToggleStock, onMarkHistoryRead, onResolveAlert, isDemo,
}: AlertCenterDialogProps) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<AlertCenterView>("pending");
  const [historyView, setHistoryView] = useState<"history" | "review">("history");
  const [ruleFilter, setRuleFilter] = useState<RuleFilter>("all");
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<DashboardAlertHistory | null>(null);
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const [outcome, setOutcome] = useState<AlertResolution>("later");
  const [discardEdit, setDiscardEdit] = useState<{ proceed: () => void } | null>(null);
  const [lastChange, setLastChange] = useState<{ item: DashboardAlertHistory; resolution: AlertResolution } | null>(null);
  const tradeReturn = useRef<{ trigger: HTMLButtonElement; panel: HTMLElement; scrollTop: number; offset: number; index: number } | null>(null);
  // Keep an ignored item hidden while the server-backed feed refreshes.
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => new Set());
  const scope: AlertHistoryScope = view === "pending" ? "pending" : historyView;
  const page = cursors.length;
  const cursor = cursors.at(-1) ?? null;
  const feed = useQuery({
    queryKey: [...dashboardKeys.all, "alertHistory", scope, cursor],
    queryFn: ({ signal }) => listAlertHistory(scope, cursor, signal),
    enabled: view !== "rules" && !isDemo,
    retry: false,
    refetchInterval: 60_000,
  });

  useLayoutEffect(() => {
    const position = tradeReturn.current;
    if (bookkeepingOpen || !position) return;
    tradeReturn.current = null;
    const {trigger, panel, scrollTop, offset, index} = position;
    if (trigger.isConnected) {
      panel.scrollTop += trigger.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset;
      trigger.focus({preventScroll: true});
      return;
    }
    // Recording a purchase can remove a row from the pending view.
    const remaining = panel.querySelectorAll<HTMLButtonElement>("[data-alert-record-trade]");
    const fallback = remaining[Math.min(index, remaining.length - 1)]
      ?? panel.querySelector<HTMLButtonElement>(".alert-history-pagination button:not(:disabled)")
      ?? panel.querySelector<HTMLButtonElement>(".alert-center-nav [aria-pressed='true']");
    panel.scrollTop = scrollTop;
    fallback?.focus({preventScroll: true});
  }, [bookkeepingOpen]);

  useEffect(() => {
    if (!isDemo) return;
    const dismissed = new Set(history.filter((item) => item.resolution === "dismissed").map((item) => item.id));
    setIgnoredIds((previous) => {
      if (![...previous].some((id) => dismissed.has(id))) return previous;
      return new Set([...previous].filter((id) => !dismissed.has(id)));
    });
  }, [history, isDemo]);

  const stocksById = new Map(stocks.map((stock) => [stock.id, stock]));
  const rulesByStock = new Map<string, DashboardAlert[]>();
  for (const alert of alerts) {
    const group = rulesByStock.get(alert.stockId);
    if (group) group.push(alert);
    else rulesByStock.set(alert.stockId, [alert]);
  }
  const visibleRuleGroups = Array.from(rulesByStock.values(), (group) => ({
    group,
    visible: group.filter((alert) => matchesRule(alert, ruleFilter)),
  })).filter(({ visible }) => visible.length > 0);

  const demoHistory = history.filter((item) => {
    if (item.resolution === "dismissed") return false;
    if (scope === "pending") return isActionable(item.resolution);
    if (scope === "review") return !isActionable(item.resolution);
    return true;
  });
  const entries = (isDemo ? demoHistory : feed.data?.history ?? [])
    .filter((item) => item.resolution !== "dismissed" && !ignoredIds.has(item.id));
  const nextCursor = feed.data?.nextCursor;
  const waitingCount = pendingCount ?? history.filter((item) => isActionable(item.resolution)).length;
  const unread = unreadCount ?? history.filter((item) => item.readAt === null && item.resolution !== "dismissed").length;
  const editDirty = editing && (note !== (editing.resolutionNote ?? "") || outcome !== editing.resolution || due !== alertPlanInput(editing.snoozedUntil));

  const changeView = (nextView: AlertCenterView) => {
    setError(null);
    setCursors([null]);
    setView(nextView);
  };

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const updateResolution = async (item: DashboardAlertHistory, resolution: AlertResolution, updatedNote?: string, snoozedUntil?: string | null) => {
    if (resolution === "dismissed") setIgnoredIds((previous) => new Set(previous).add(item.id));
    try {
      await onResolveAlert(item.id, resolution, updatedNote, snoozedUntil);
      if (resolution === "dismissed" && !isDemo) {
        const historyKey = [...dashboardKeys.all, "alertHistory"];
        // Discard requests started before the update and remove stale copies from
        // every cached scope/page before releasing the temporary local hide.
        await queryClient.cancelQueries({ queryKey: historyKey });
        queryClient.setQueriesData<Awaited<ReturnType<typeof listAlertHistory>>>({ queryKey: historyKey }, (current) =>
          current ? { ...current, history: current.history.filter((entry) => entry.id !== item.id) } : current);
        setIgnoredIds((previous) => {
          const next = new Set(previous); next.delete(item.id); return next;
        });
        void queryClient.invalidateQueries({ queryKey: historyKey });
      }
      setLastChange({ item, resolution });
    } catch (cause) {
      if (resolution === "dismissed") setIgnoredIds((previous) => {
        const next = new Set(previous); next.delete(item.id); return next;
      });
      throw cause;
    }
  };

  const changeResolution = (item: DashboardAlertHistory, resolution: AlertResolution) => {
    void run(() => updateResolution(item, resolution, resolution === "pending" ? undefined : item.resolutionNote ?? undefined));
  };

  const leaveEdit = (proceed: () => void) => {
    if (busy) return;
    if (editDirty) setDiscardEdit({proceed});
    else proceed();
  };

  const openDetails = (stock: DashboardStock) => leaveEdit(() => {
    onClose();
    onViewDetails(stock);
  });

  const startEdit = (item: DashboardAlertHistory) => leaveEdit(() => {
    setEditing(item);
    setNote(item.resolutionNote ?? "");
    setOutcome(item.resolution);
    setDue(alertPlanInput(item.snoozedUntil));
  });

  const recordTrade = (item: DashboardAlertHistory, trigger: HTMLButtonElement) => {
    const panel = trigger.closest<HTMLElement>(".alert-center-panel");
    if (panel) {
      tradeReturn.current = {
        trigger,
        panel,
        scrollTop: panel.scrollTop,
        offset: trigger.getBoundingClientRect().top - panel.getBoundingClientRect().top,
        index: Array.from(panel.querySelectorAll("[data-alert-record-trade]")).indexOf(trigger),
      };
    }
    onRecordTrade?.(item.stockId, item.id);
  };

  const emptyMessage = scope === "pending"
    ? "暂无待处理提醒。达到买入目标后，提醒会在这里等你处理。"
    : scope === "review" ? "暂无已处理的提醒。" : "暂无历史提醒。";

  return <>
    <Modal title="提醒中心" titleId="alert-center-title" panelClassName="alert-center-panel" onClose={() => leaveEdit(onClose)} closeDisabled={busy}>
      <div className="alert-tabs alert-center-nav" role="group" aria-label="提醒中心视图">
        <button className={view === "pending" ? "alert-tab active" : "alert-tab"} type="button" aria-pressed={view === "pending"} onClick={() => changeView("pending")}>
          待处理 <span className="tab-count">{waitingCount}</span>
        </button>
        <button className={view === "rules" ? "alert-tab active" : "alert-tab"} type="button" aria-pressed={view === "rules"} onClick={() => changeView("rules")}>监控规则</button>
        <button className={view === "history" ? "alert-tab active" : "alert-tab"} type="button" aria-pressed={view === "history"} onClick={() => changeView("history")}>
          历史与复盘{unread > 0 && <span className="tab-count">未读 {unread}</span>}
        </button>
      </div>

      {error && <p className="auth-error modal-level-error" role="alert">{error}</p>}
      {editing && <form className="modal-form" onSubmit={(event) => { event.preventDefault(); void run(async () => {
        await updateResolution(editing, outcome, note, alertPlanUpdate(outcome, due, editing.snoozedUntil));
        setEditing(null);
      }); }}>
        <strong>{editing.stockName} · 处理记录</strong>
        <label>处理方式<select disabled={busy} value={outcome} onChange={(event) => setOutcome(event.target.value as AlertResolution)}>
          <option value="later">稍后处理</option><option value="dismissed">已忽略</option><option value="executed">仅标记已执行</option><option value="pending">待处理</option>
        </select></label>
        <label>原因与笔记<textarea disabled={busy} maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：等待资金到账，或已在其他账户执行" /></label>
        {outcome === "later" && <label>计划处理时间（选填）<input type="datetime-local" disabled={busy} value={due} onChange={(event) => setDue(event.target.value)} /></label>}
        <p className="muted-value">计划时间到达后会在待处理列表标注到期；仅标记不变更持仓。</p>
        <div className="modal-actions"><button type="button" className="outline-button" disabled={busy} onClick={() => setEditing(null)}>取消</button><button className="primary-button" disabled={busy}>保存处理记录</button></div>
      </form>}
      {lastChange && (
        <div className="action-notice alert-center-notice">
          <span role="status">已将{lastChange.item.stockName}的提醒标为「{RESOLUTION_LABELS[lastChange.resolution]}」。</span>
          <button
            className="text-button"
            type="button"
            disabled={busy}
            onClick={() => void run(async () => {
              await onResolveAlert(lastChange.item.id, lastChange.item.resolution, lastChange.item.resolutionNote ?? "", lastChange.item.snoozedUntil ?? null);
              setIgnoredIds((previous) => {
                const next = new Set(previous); next.delete(lastChange.item.id); return next;
              });
              setLastChange(null);
            })}
          >撤销</button>
        </div>
      )}

      {view === "rules" ? (
        <div className="alert-rules-view">
          <label className="alert-filter">规则状态
            <select value={ruleFilter} onChange={(event) => setRuleFilter(event.target.value as RuleFilter)}>
              <option value="all">全部规则</option>
              <option value="active">监控中</option>
              <option value="approaching">接近目标</option>
              <option value="disabled">已暂停</option>
            </select>
          </label>
          <div className="alert-center-list">
            {visibleRuleGroups.length === 0 && (
              <div className="feed-empty">暂无符合条件的监控规则。</div>
            )}
            {visibleRuleGroups.map(({ group, visible }) => {
              const { stockId, stockName } = group[0];
              return (
                <div className="alert-stock-group" key={stockId}>
                  <div className="alert-stock-heading">
                    <strong>{stockName}</strong>
                    <div className="alert-rule-actions">
                      {group.some((alert) => alert.enabled) && (
                        <button className="text-button" type="button" onClick={() => void run(() => onToggleStock(stockId, false))} disabled={isDemo || busy}>
                          <Pause size={13} />暂停全部
                        </button>
                      )}
                      {group.some((alert) => !alert.enabled) && (
                        <button className="text-button" type="button" onClick={() => void run(() => onToggleStock(stockId, true))} disabled={isDemo || busy}>
                          <Play size={13} />恢复全部
                        </button>
                      )}
                    </div>
                  </div>
                  {visible.map((alert) => (
                    <div className="alert-entry" key={alert.id}>
                      <div>
                        <strong>{alert.levelName}</strong>
                        <p>目标股息率 {formatPercent(Number(alert.targetYield))} · 计划 ¥{Number(alert.targetAmount).toLocaleString("zh-CN")}</p>
                        <small>{alert.enabled ? alertStateLabel(alert.state) : "已暂停"}</small>
                      </div>
                      <button
                        className="outline-button"
                        type="button"
                        aria-label={`${alert.enabled ? "暂停" : "恢复"}${alert.stockName}${alert.levelName}`}
                        onClick={() => void run(() => onToggle(stockId, alert.id, !alert.enabled))}
                        disabled={isDemo || busy}
                      >{alert.enabled ? "暂停" : "恢复"}</button>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="alert-history-view" aria-busy={!isDemo && feed.isFetching}>
          {view === "pending" ? (
            <p className="alert-center-explainer">标为稍后处理的提醒会留在这里，供你之后手动查看。</p>
          ) : (
            <label className="alert-filter">记录类型
              <select value={historyView} onChange={(event) => {
                setCursors([null]);
                setError(null);
                setHistoryView(event.target.value as "history" | "review");
              }}>
                <option value="history">全部记录</option>
                <option value="review">已处理复盘</option>
              </select>
            </label>
          )}

          {!isDemo && feed.isError && (
            <div className="alert-center-load-error" role="alert">
              <p>{feed.data ? "提醒列表暂未更新。" : "暂时无法读取提醒。"}</p>
              <button className="outline-button" type="button" onClick={() => void feed.refetch()}>重试</button>
            </div>
          )}
          {!isDemo && feed.isError && !feed.data ? null : !isDemo && feed.isPending ? (
            <p className="feed-empty" role="status">正在读取提醒…</p>
          ) : entries.length === 0 ? (
            <p className="feed-empty">{page === 1 ? emptyMessage : "这一页已没有提醒，请返回上一页。"}</p>
          ) : (
            <ul className="alert-record-list">
              {entries.map((item) => {
                const stock = stocksById.get(item.stockId);
                const currentPrice = stock?.price;
                const change = scope === "review" && currentPrice != null && item.price > 0 ? (currentPrice - item.price) / item.price : null;
                const actionable = isActionable(item.resolution);
                return (
                  <li className="alert-record" key={item.id}>
                    <div className="alert-record-heading">
                      <strong>{item.stockName}{item.levelName ? ` · ${item.levelName}` : ""}</strong>
                      <span className={`resolution-badge resolution-${item.resolution}`}>{RESOLUTION_LABELS[item.resolution]}</span>
                    </div>
                    <p>{item.message.split("\n")[0]}</p>
                    <div className="alert-record-meta">
                      <span>{item.notificationKind === "approaching" ? "接近目标" : item.notificationKind === "triggered" ? "已达目标" : "历史类型未记录"}</span>
                      <time dateTime={item.triggeredAt}>{formatAlertDate(item.triggeredAt)}</time>
                      <span>信号价 {formatPrice(item.price)}</span>
                      {item.snoozedUntil && <span>{Date.parse(item.snoozedUntil) <= Date.now() ? "已到计划处理时间" : "计划处理"} · {formatAlertDate(item.snoozedUntil)}</span>}
                      {item.resolutionNote && <span>笔记：{item.resolutionNote}</span>}
                      <span>股息率 <b className="yield-figure">{formatPercent(item.dividendYield)}</b></span>
                      {change !== null && currentPrice != null && (
                        <span>看板价 {formatPrice(currentPrice)} · 较信号 {change >= 0 ? "+" : ""}{formatPercent(change)}</span>
                      )}
                    </div>
                    <div className="alert-record-actions">
                      {!isDemo && <button className="outline-button" type="button" disabled={busy} onClick={() => startEdit(item)}>备注 / 计划时间</button>}
                      {!isDemo && onRecordTrade && <button className="outline-button" type="button" data-alert-record-trade disabled={busy} onClick={(event) => recordTrade(item, event.currentTarget)}>记录实际买入</button>}
                      {scope === "pending" && (
                        <div className="resolution-actions">
                          <button className="resolve-executed" type="button" disabled={busy} onClick={() => changeResolution(item, "executed")}><Check size={14} />已执行</button>
                          <button className="resolve-dismissed" type="button" disabled={busy} onClick={() => changeResolution(item, "dismissed")}><X size={14} />忽略</button>
                          {item.resolution !== "later" && (
                            <button type="button" disabled={busy} onClick={() => changeResolution(item, "later")}><Clock size={14} />稍后处理</button>
                          )}
                        </div>
                      )}
                      {!actionable && (
                        <button className="outline-button" type="button" disabled={busy} onClick={() => changeResolution(item, "pending")}>移回待处理</button>
                      )}
                      {scope !== "pending" && !item.readAt && (
                        <button className="outline-button" type="button" disabled={busy} onClick={() => void run(() => onMarkHistoryRead(item.id))}>标记已读</button>
                      )}
                      {stock && (
                        <button className="text-button alert-record-detail" type="button" disabled={busy} onClick={() => openDetails(stock)}>查看{stock.name}详情 <ArrowUpRight size={14} /></button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {!isDemo && (page > 1 || nextCursor) && (
            <div className="alert-history-pagination" role="group" aria-label="提醒记录翻页">
              <button className="outline-button" type="button" disabled={page === 1 || busy} onClick={() => setCursors((current) => current.slice(0, -1))}><ChevronLeft size={15} />上一页</button>
              <span>第 {page} 页</span>
              <button className="outline-button" type="button" disabled={!nextCursor || busy} onClick={() => nextCursor && setCursors((current) => [...current, nextCursor])}>下一页<ChevronRight size={15} /></button>
            </div>
          )}
        </div>
      )}
    </Modal>
    {discardEdit && <ConfirmDialog title="放弃尚未保存的提醒处理记录？" titleId="discard-alert-edit-title"
      description="放弃后，本次填写的处理方式、备注和计划时间将丢失。" cancelLabel="继续编辑" confirmLabel="放弃修改"
      onCancel={() => setDiscardEdit(null)} onConfirm={() => { setDiscardEdit(null); discardEdit.proceed(); }} />}
  </>;
}
