"use client";

import { useState } from "react";
import { Decimal } from "decimal.js";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Modal } from "./Modal";
import { ConfirmDialog } from "./ConfirmDialog";
import { formatPercent, formatPrice, YieldMeter } from "./StockRow";
import { alertStateLabel } from "./AlertCenterDialog";
import { formatAlertDate, formatFullDateTime } from "../lib/time-format";
import { formatDps } from "../lib/dps-format";
import { KlineSection } from "./KlineSection";
import { CostBasisHelp, DILUTED_COST_DESCRIPTION } from "./CostBasisHelp";
import type { ChartTheme } from "./KlineChart";
import type { DashboardAlert, DashboardAlertHistory } from "../lib/dashboard-data";
import type { DashboardStock } from "../lib/demo-data";
import type { PositionInput } from "../lib/position-api";
import { loadOpeningBalance } from "../lib/opening-api";
import { calculateSuggestedShares } from "@dividend-radar/core/dividend";
import { RESOLUTION_LABELS, isActionable } from "@dividend-radar/experience";
import type { AlertResolution } from "@dividend-radar/contracts";
import styles from "./StockForms.module.css";

interface StockDetailDialogProps {
  stock: DashboardStock;
  alerts: DashboardAlert[];
  history: DashboardAlertHistory[];
  onClose: () => void;
  onEditLevels?: () => void;
  quoteLabel?: string;
  theme: ChartTheme;
  isDemo: boolean;
  onViewDividendEvidence?: () => void;
  onRecordTrade?: (alertId?: string) => void;
  onResolveAlert: (alertId: string, resolution: AlertResolution, note?: string) => Promise<void>;
  onSavePosition: (stockId: string, input: PositionInput) => Promise<boolean>;
  onDeletePosition: (stockId: string) => Promise<boolean>;
}

export function StockDetailDialog({ stock, alerts, history, onClose, onEditLevels, quoteLabel, theme, isDemo, onViewDividendEvidence, onRecordTrade, onResolveAlert, onSavePosition, onDeletePosition }: StockDetailDialogProps) {
  const stockAlerts = alerts.filter((alert) => alert.stockId === stock.id);
  const stockHistory = history.filter((entry) => entry.stockId === stock.id);
  const actionable = stockHistory.find((entry) => isActionable(entry.resolution));
  const [busy, setBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);
  const [positionDraft, setPositionDraft] = useState<{ shares: string; averageCost: string; targetAmount: string; openingAsOf: string; revision: number } | null>(null);
  const [positionInitial, setPositionInitial] = useState<{ shares: string; averageCost: string; targetAmount: string; openingAsOf: string; revision: number } | null>(null);
  const [positionBusy, setPositionBusy] = useState(false);
  const [positionError, setPositionError] = useState<string | null>(null);
  const [positionNotice, setPositionNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [discardAction, setDiscardAction] = useState<{ proceed?: () => void } | null>(null);
  const positionDirty = Boolean(positionDraft && positionInitial &&
    (Object.keys(positionDraft) as Array<keyof typeof positionDraft>).some((key) => positionDraft[key] !== positionInitial[key]));
  const hasDps = stock.sustainableDps !== null && Number(stock.sustainableDps) > 0;
  const hasLevels = stock.buyLevels.length > 0;
  const EditIcon = hasLevels ? Pencil : Plus;

  const editPosition = async () => {
    if (positionBusy) return;
    setPositionBusy(true);setPositionError(null);setPositionNotice(null);
    try {
      const opening = await loadOpeningBalance(stock.id);
      const initial = {
        shares: opening?.sharesExact ?? (opening ? new Decimal(opening.shares).toFixed() : "0"),
        averageCost: opening?.averageCostExact===null ? "" : opening?.averageCostExact ?? (opening?.averageCost == null ? "" : new Decimal(opening.averageCost).toFixed()),
        targetAmount: opening?.targetAmountExact===null ? "" : opening?.targetAmountExact ?? (opening?.targetAmount == null ? "" : new Decimal(opening.targetAmount).toFixed()),
        openingAsOf: opening?.openingAsOf?.slice(0,10) ?? "",
        revision: opening?.revision ?? 0,
      };
      setPositionDraft(initial);setPositionInitial(initial);
    } catch (error) {
      setPositionError(error instanceof Error ? error.message : "期初持仓读取失败，请重试。");
    } finally { setPositionBusy(false); }
  };

  const finishPositionEdit = (proceed?: () => void) => {
    if (positionDraft) {
      setPositionDraft(null);
      setPositionError(null);
    }
    proceed?.();
  };

  const leavePositionEdit = (proceed?: () => void) => {
    if (positionBusy || busy) return;
    if (positionDirty) {
      setDiscardAction({ proceed });
    } else {
      finishPositionEdit(proceed);
    }
  };

  const submitPosition = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!positionDraft || positionBusy) return;
    setPositionBusy(true);
    setPositionError(null);
    try {
      const refreshed = await onSavePosition(stock.id, {
        shares: new Decimal(positionDraft.shares.trim()).toFixed(),
        averageCost: positionDraft.averageCost.trim() ? new Decimal(positionDraft.averageCost.trim()).toFixed() : null,
        targetAmount: positionDraft.targetAmount.trim() ? new Decimal(positionDraft.targetAmount.trim()).toFixed() : null,
        openingAsOf: positionDraft.openingAsOf || null,
        revision: positionDraft.revision,
      });
      setPositionDraft(null);
      setPositionNotice(refreshed ? "持仓已保存" : "持仓已保存，但看板刷新失败，请稍后刷新查看。");
    } catch (error) {
      setPositionError(error instanceof Error ? error.message : "保存持仓失败，请重试。");
    } finally {
      setPositionBusy(false);
    }
  };

  const removePosition = async () => {
    if (positionBusy) return;
    setPositionBusy(true);
    setPositionError(null);
    try {
      const refreshed = await onDeletePosition(stock.id);
      setConfirmDelete(false);
      setPositionNotice(refreshed ? "持仓记录已删除" : "持仓记录已删除，但看板刷新失败，请稍后刷新查看。");
    } catch (error) {
      setPositionError(error instanceof Error ? error.message : "删除持仓失败，请重试。");
    } finally {
      setPositionBusy(false);
    }
  };

  const handleResolve = async (resolution: AlertResolution) => {
    if (!actionable || busy) return;
    setBusy(true);
    setResolveError(null);
    setResolveNotice(null);
    try {
      await onResolveAlert(actionable.id, resolution);
      setResolveNotice(`提醒已标记为「${RESOLUTION_LABELS[resolution]}」`);
    } catch (error) {
      setResolveError(error instanceof Error ? error.message : "更新提醒处理状态失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Modal title={stock.name} titleId="stock-detail-title" kicker="个股详情" panelClassName={`stock-detail-panel ${styles.detailDialog}`} onClose={() => leavePositionEdit(onClose)} closeDisabled={busy || positionBusy}>
      <div className={styles.detailIntro}>
        <div className="detail-symbol">
          <span>{stock.symbol}.{stock.exchange} · {stock.group}</span>
          <span>
            {quoteLabel ?? (stock.quotedAt ? "行情时间" : "等待行情")}
            {stock.quotedAt && <> · <time dateTime={stock.quotedAt}>{formatFullDateTime(stock.quotedAt)}</time></>}
          </span>
        </div>
        {!isDemo && onEditLevels && (hasDps || hasLevels) && (
          <button className="primary-button" type="button" onClick={() => leavePositionEdit(onEditLevels)} disabled={busy || positionBusy}>
            <EditIcon size={16} />{hasLevels ? "编辑买入计划" : "设置买入计划"}
          </button>
        )}
      </div>
      <div className="detail-metrics">
        <div><span>现价</span><strong>{stock.price === null ? "待行情" : formatPrice(stock.price)}</strong></div>
        <div><span>当前股息率</span><strong className={stock.snapshot ? "yield-figure" : undefined}>{stock.snapshot ? formatPercent(stock.snapshot.currentYield.toNumber()) : "待计算"}</strong></div>
        <div><span>计算用每股分红</span><strong>{hasDps ? `¥${formatDps(stock.sustainableDps)}` : "待分红数据"}</strong></div>
        <div><span>近 12 个月分红（参考）</span><strong>{stock.autoDps === null ? "暂无" : `¥${formatDps(stock.autoDps)}`}</strong></div>
      </div>
      <div className={styles.dpsInfo}>
        <strong>分红计算依据 · 历史估算（税前）</strong>
        {stock.dpsRefreshError && <p role="alert">最近分红刷新失败：{stock.dpsRefreshError}。保留上次估算供参考，暂停生成新提醒。</p>}
        <p>{stock.dpsNote ?? (hasDps ? "系统根据历史分红自动估算，记录中暂无详细依据。" : "等待获取有效的历史分红记录。")}</p>
        {stock.dpsUpdatedAt && <p>分红数据更新于 <time dateTime={stock.dpsUpdatedAt}>{formatFullDateTime(stock.dpsUpdatedAt)}</time></p>}
        <p>当前股息率按计算用每股分红除以现价得出。近 12 个月分红供对照。</p>
        {!isDemo && onViewDividendEvidence && <button type="button" className="text-button" disabled={busy || positionBusy} onClick={() => leavePositionEdit(onViewDividendEvidence)}>分红历史、日历与估算变更</button>}
      </div>
      {stock.snapshot && stock.snapshot.levels.length > 0 && (
        <div className={styles.yieldScale}>
          <p>股息率与目标对照 <span>圆点为当前股息率，刻度线为目标档位</span></p>
          <YieldMeter stock={stock} />
        </div>
      )}
      <section className="detail-section" aria-labelledby="detail-plan-title">
        <div className="detail-section-heading"><div><strong id="detail-plan-title">买入计划</strong></div></div>
        {hasLevels ? (
          <div className="detail-level-list">
            {stock.buyLevels.map((level) => {
              const evaluation = stock.snapshot?.levels.find((item) => item.level.id === level.id);
              const alert = stockAlerts.find((item) => item.id === level.id);
              const enabled = alert?.enabled ?? level.enabled;
              const suggestedShares = stock.price === null ? null : calculateSuggestedShares(level.targetAmount, String(stock.price));
              return (
                <div className="detail-level-row" key={level.id}>
                  <div>
                    <strong>{level.name}</strong>
                    <p>目标 <b className="yield-figure">{formatPercent(Number(level.targetYield))}</b> · 计划 ¥{Number(level.targetAmount).toLocaleString("zh-CN")}</p>
                    {suggestedShares !== null && <p>按现价估算 {suggestedShares.toLocaleString("zh-CN")} 股</p>}
                  </div>
                  <div className="detail-level-value">
                    {evaluation && <strong>参考价 {formatPrice(evaluation.targetPrice.toNumber())}</strong>}
                    <p>{!enabled ? "已暂停" : evaluation ? alertStateLabel(alert?.state ?? "waiting") : "待计算"}</p>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <p className="feed-empty">{hasDps ? "设置目标股息率后，系统会计算参考价并监控档位。" : "分红数据就绪后可以设置买入计划。"}</p>}
      </section>
      {actionable && (
        <div className="detail-action-bar">
          <span>最近信号 · {RESOLUTION_LABELS[actionable.resolution]}</span>
          <div className="resolution-actions">
            {!isDemo && onRecordTrade && <button type="button" className="primary-button" disabled={busy || positionBusy} onClick={() => leavePositionEdit(() => onRecordTrade(actionable.id))}>记录本次买入</button>}
            <button className="resolve-executed" type="button" onClick={() => void handleResolve("executed")} disabled={busy}>已执行</button>
            <button className="resolve-dismissed" type="button" onClick={() => void handleResolve("dismissed")} disabled={busy}>已忽略</button>
            {actionable.resolution !== "later" && <button type="button" onClick={() => void handleResolve("later")} disabled={busy}>稍后处理</button>}
          </div>
        </div>
      )}
      {resolveError && <p className="detail-action-error" role="alert">{resolveError}</p>}
      {resolveNotice && <p className="action-notice" role="status">{resolveNotice}</p>}
      <KlineSection
        symbol={stock.symbol}
        exchange={stock.exchange}
        theme={theme}
        demo={isDemo}
        targetLevels={(stock.snapshot?.levels ?? []).map((evaluation) => ({
          id: evaluation.level.id,
          name: evaluation.level.name,
          price: evaluation.targetPrice.toNumber(),
        }))}
      />
      <div className="detail-bottom-grid">
        <section className="detail-section" aria-labelledby="detail-position-title">
          <div className="detail-section-heading"><div><strong id="detail-position-title">持仓摘要</strong></div>
            {!isDemo && <div className={styles.positionActions}>
              {onRecordTrade && <button className="outline-button" type="button" disabled={busy || positionBusy} onClick={() => leavePositionEdit(onRecordTrade)}>成交与股息记账</button>}
              {!positionDraft && <>
                <button className="outline-button" type="button" onClick={() => void editPosition()} disabled={busy || positionBusy}>
                  {stock.position ? <Pencil size={14} /> : <Plus size={14} />}{stock.position ? "编辑期初" : "添加期初"}
                </button>
                {stock.position && <button className="outline-button" type="button" onClick={() => { setPositionError(null); setConfirmDelete(true); }} disabled={busy || positionBusy}>
                  <Trash2 size={14} />删除
                </button>}
              </>}
            </div>}
          </div>
          {positionDraft ? (
            <form className={`modal-form ${styles.positionForm}`} onSubmit={(event) => void submitPosition(event)}>
              <label>持有股数（股）
                <input type="number" inputMode="decimal" required min="0" max="999999999999.9999" step="0.0001" value={positionDraft.shares}
                  onChange={(event) => setPositionDraft({ ...positionDraft, shares: event.target.value })} disabled={positionBusy} autoFocus />
              </label>
              <label>期初买入均价（元/股，选填）
                <input type="number" inputMode="decimal" min="0" max="999999999999.99999999" step="0.00000001" value={positionDraft.averageCost}
                  onChange={(event) => setPositionDraft({ ...positionDraft, averageCost: event.target.value })} disabled={positionBusy} />
              </label>
              <label>期初截至日期（当日收盘）
                <input type="date" required={Number(positionDraft.shares)>0} value={positionDraft.openingAsOf}
                  max={new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10)}
                  onChange={(event) => setPositionDraft({ ...positionDraft, openingAsOf: event.target.value })} disabled={positionBusy} />
              </label>
              <p className="modal-help" style={{fontSize:13}}>填写该日收盘时的股数与买入均价。该日及以前的成交已包含在期初中；已有流水请到“持仓与股息”核实期初，系统会检查是否重复计仓。</p>
              <label>目标金额（元，选填）
                <input type="number" inputMode="decimal" min="0" max="999999999999.99" step="0.01" value={positionDraft.targetAmount}
                  onChange={(event) => setPositionDraft({ ...positionDraft, targetAmount: event.target.value })} disabled={positionBusy} />
              </label>
              {positionError && <p className="auth-error" role="alert">{positionError}</p>}
              <div className={styles.positionFormActions}>
                <button className="outline-button" type="button" onClick={() => leavePositionEdit()} disabled={busy || positionBusy}>取消</button>
                <button className="primary-button" type="submit" disabled={positionBusy}>{positionBusy ? "保存中…" : "保存持仓"}</button>
              </div>
            </form>
          ) : stock.position ? (
            <div className="detail-position">
              <span>持有 {stock.position.shares.toLocaleString("zh-CN", { maximumFractionDigits: 4 })} 股</span>
              <span>平均成本（含卖出盈亏） {stock.position.shares <= 0 ? "已清仓" : stock.position.sellAdjustedCost === undefined ? "待更新" : stock.position.sellAdjustedCost === null ? "待核实" : `¥${stock.position.sellAdjustedCost.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`}</span>
              <span>买入均价 {stock.position.averageCost === null ? "未记录" : `¥${stock.position.averageCost.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`}</span>
              <span title={DILUTED_COST_DESCRIPTION}>摊薄成本 {stock.position.shares <= 0 ? "已清仓" : stock.position.dilutedCost == null ? "待核实" : `¥${stock.position.dilutedCost.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`}</span>
              <span>目标金额 {stock.position.targetAmount === null ? "未记录" : `¥${stock.position.targetAmount.toLocaleString("zh-CN")}`}</span>
            </div>
          ) : <p className="feed-empty">暂无持仓记录</p>}
          {!positionDraft && stock.position && <CostBasisHelp />}
          {!positionDraft && positionError && <p className="auth-error" role="alert">{positionError}</p>}
          {positionNotice && <p className="action-notice" role="status">{positionNotice}</p>}
        </section>
        <section className="detail-section" aria-labelledby="detail-history-title">
          <div className="detail-section-heading"><div><strong id="detail-history-title">提醒历史</strong></div></div>
          {stockHistory.length > 0 ? (
            <div className="detail-history-list">
              {stockHistory.slice(0, 5).map((entry) => (
                <div key={entry.id}>
                  <span>{entry.message.split("\n")[0]}</span>
                  <time dateTime={entry.triggeredAt}>{formatAlertDate(entry.triggeredAt)}</time>
                </div>
              ))}
            </div>
          ) : <p className="feed-empty">暂无提醒历史</p>}
        </section>
      </div>
    </Modal>
    {confirmDelete && <ConfirmDialog title="删除持仓记录" titleId="delete-position-title"
      description={`删除「${stock.name}」的持仓股数、成本和目标金额记录？此操作不会删除自选股或买入计划。`}
      confirmLabel="删除持仓" isDanger isBusy={positionBusy} error={positionError}
      onCancel={() => { setConfirmDelete(false); setPositionError(null); }} onConfirm={() => void removePosition()} />}
    {discardAction && <ConfirmDialog title="放弃持仓修改？" titleId="discard-position-title"
      description="你有尚未保存的持仓修改。可以继续编辑，或放弃这些修改后继续。" confirmLabel="放弃修改" cancelLabel="继续编辑" isDanger
      onCancel={() => setDiscardAction(null)} onConfirm={() => {
        setDiscardAction(null);
        finishPositionEdit(discardAction.proceed);
      }} />}
    </>
  );
}
