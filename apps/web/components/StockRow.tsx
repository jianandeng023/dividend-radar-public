import type { DashboardStock } from "../lib/demo-data";
import { formatQuoteTime } from "../lib/time-format";
import { formatDps } from "../lib/dps-format";
import { needsLightLetterBackground } from "../lib/group-colors";
import { describeStock } from "./ExperienceStateBadge";
import { SELL_ADJUSTED_COST_DESCRIPTION } from "./CostBasisHelp";
import { StockActionsMenu } from "./StockActionsMenu";
import bulkStyles from "./BulkSelectionBar.module.css";

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

export function formatPrice(value: number): string {
  return `¥${value.toFixed(2)}`;
}

function formatQuoteSource(source: string | null): string {
  if (source === "tencent") return "腾讯";
  if (source === "sina") return "新浪";
  if (source === "demo") return "演示";
  return "待刷新";
}

export function StatusPill({ stock, referenceQuote = false }: { stock: DashboardStock; referenceQuote?: boolean }) {
  const { state, label } = describeStock(stock);
  const signalLabel = state === "triggered" && stock.status === "opportunity" ? "已达最高目标" : label;
  const hasReference = referenceQuote && ["monitoring", "approaching", "triggered"].includes(state);
  return (
    <span className={`status-pill status-${hasReference ? "pending" : state}`}>
      <span className="status-dot" />
      {hasReference ? "参考行情" : signalLabel}
    </span>
  );
}

export function YieldMeter({ stock }: { stock: DashboardStock }) {
  if (!stock.snapshot?.levels.length) {
    return null;
  }

  const current = stock.snapshot.currentYield.toNumber();
  const levels = stock.snapshot.levels.filter((level) => level.level.enabled);
  const values = [current, ...levels.map((level) => Number(level.level.targetYield))];
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padding = Math.max((rawMax - rawMin) * 0.18, 0.005);
  const min = Math.max(0, rawMin - padding);
  const max = rawMax + padding;
  const range = Math.max(max - min, 0.01);
  const positionFor = (value: number) => Math.min(Math.max(((value - min) / range) * 100, 0), 100);
  const left = positionFor(current);
  const midpoint = min + range / 2;

  return (
    <div className="yield-meter" role="img" aria-label={`${stock.name} 股息率轨道，当前 ${formatPercent(current)}`}>
      <div className="meter-track">
        {levels.map((level) => {
          const position = positionFor(Number(level.level.targetYield));
          return <span className="meter-mark" key={level.level.id} style={{ left: `${position}%` }} />;
        })}
        <span className="meter-current" style={{ left: `${left}%` }} />
      </div>
      <div className="meter-labels">
        <span>{formatPercent(min)}</span>
        <span>{formatPercent(midpoint)}</span>
        <span>{formatPercent(max)}</span>
      </div>
    </div>
  );
}

interface StockRowProps {
  stock: DashboardStock;
  referenceQuote?: boolean;
  groupColors?: string[];
  onViewDetails?: (stock: DashboardStock) => void;
  onEditLevels?: (stock: DashboardStock) => void;
  onManagePosition?: () => void;
  onManageGroups?: (stock: DashboardStock) => void;
  activeGroupName?: string;
  actionBusy?: boolean;
  onRemoveFromGroup?: () => void;
  onUnfollow?: () => void;
  selection?: { selected: boolean; disabled?: boolean; onChange: (selected: boolean) => void };
}

export function StockRow({ stock, referenceQuote, groupColors = [], onViewDetails, onEditLevels, onManagePosition, onManageGroups, activeGroupName, actionBusy, onRemoveFromGroup, onUnfollow, selection }: StockRowProps) {
  const experience = describeStock(stock);
  const paused = experience.state === "paused";
  const nextLevel = paused ? null : stock.snapshot?.nextLevel;
  const currentYield = stock.snapshot?.currentYield.toNumber() ?? null;
  const distance = paused ? null : stock.snapshot?.distanceToNext;
  const allReached = !paused && Boolean(stock.snapshot?.levels.length && !nextLevel);
  const editLabel = stock.buyLevels.length ? "编辑计划" : "设置档位";

  return (
    <article className={`stock-row${selection ? ` ${bulkStyles.selectingRow}` : ""}${selection?.selected ? ` ${bulkStyles.selectedRow}` : ""}`}>
      <div className="stock-identity">
        {selection && <label className={bulkStyles.rowSelect}>
          <input type="checkbox" aria-label={`选择${stock.name} ${stock.symbol}`} checked={selection.selected}
            disabled={selection.disabled} onChange={(event) => selection.onChange(event.target.checked)} />
        </label>}
        <div className={groupColors.length ? "stock-mark group-colored" : "stock-mark"} aria-hidden="true">
          {groupColors.length > 0 && <span className="stock-mark-colors">
            {groupColors.map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}
          </span>}
          <span className={groupColors.some(needsLightLetterBackground) ? "stock-mark-letter on-dark-color" : "stock-mark-letter"}>{stock.name.slice(0, 1)}</span>
        </div>
        <div className="stock-identity-text">
          <div className="stock-name-line">
            {onViewDetails ? (
              <button className="stock-name-button" type="button" onClick={() => onViewDetails(stock)}
                aria-label={`查看${stock.name}详情`}>{stock.name}</button>
            ) : <strong>{stock.name}</strong>}
          </div>
          <span className="stock-symbol">{stock.symbol}.{stock.exchange}</span>
          {stock.groupIds?.length === 0 && <span className="stock-ungrouped-label">未分组</span>}
        </div>
      </div>
      <div className="row-price">
        <span className="cell-label">现价</span>
        {stock.price !== null ? (
          <>
            <strong>{formatPrice(stock.price)}</strong>
            <span className="muted-value">{formatQuoteSource(stock.quoteSource)} · {formatQuoteTime(stock.quotedAt)}</span>
          </>
        ) : <span className="pending-value">待行情</span>}
      </div>
      <div className="position-cell">
        <span className="cell-label">持仓 / 成本</span>
        {stock.position ? (
          <>
            <strong>{stock.position.shares.toLocaleString("zh-CN", { maximumFractionDigits: 4 })} 股</strong>
            <span className="muted-value" title={SELL_ADJUSTED_COST_DESCRIPTION}>{stock.position.shares <= 0 ? "已清仓"
              : stock.position.sellAdjustedCost === undefined ? "平均成本待更新"
              : stock.position.sellAdjustedCost === null ? "平均成本待核实"
              : `平均 ¥${stock.position.sellAdjustedCost.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`}</span>
          </>
        ) : <span className="pending-value">未记录</span>}
      </div>
      <div className="yield-cell">
        <span className="cell-label">当前股息率</span>
        {currentYield !== null ? (
          <>
            <strong>{formatPercent(currentYield)}</strong>
            <span className="dps-value">每股分红 ¥{formatDps(stock.sustainableDps)}</span>
          </>
        ) : <span className="pending-value">—</span>}
      </div>
      <div className="next-level-cell">
        <span className="cell-label">下一档参考价</span>
        {nextLevel ? (
          <>
            <strong>{formatPrice(nextLevel.targetPrice.toNumber())}</strong>
            <span className="target-price">{nextLevel.level.name} · {formatPercent(Number(nextLevel.level.targetYield))}</span>
          </>
        ) : <strong>{allReached ? referenceQuote ? "曾达最高目标" : "已达最高目标" : experience.label}</strong>}
      </div>
      <div className="distance-cell">
        <span className="cell-label">股息率差</span>
        {distance ? (
          <>
            <strong>{(distance.yield.toNumber() * 100).toFixed(2)} 个百分点</strong>
            <span className="muted-value">距参考价 {formatPercent(distance.priceDropPercent.toNumber())}</span>
          </>
        ) : <span className="muted-value">—</span>}
      </div>
      <div className="status-cell">
        <StatusPill stock={stock} referenceQuote={referenceQuote} />
        {(onEditLevels || onManageGroups || onManagePosition) && <div className="row-actions">
          {onEditLevels && <button className="text-button stock-plan-action" type="button"
            aria-label={`${editLabel} · ${stock.name}`} onClick={() => onEditLevels(stock)}>{editLabel}</button>}
          {onManagePosition && <button className="text-button" type="button" onClick={onManagePosition}>记账 / 持仓</button>}
          {onManageGroups && onUnfollow && <StockActionsMenu stockName={stock.name} groupName={activeGroupName} disabled={actionBusy}
            onManageGroups={() => onManageGroups(stock)} onRemoveFromGroup={onRemoveFromGroup} onUnfollow={onUnfollow} />}
        </div>}
      </div>
    </article>
  );
}
