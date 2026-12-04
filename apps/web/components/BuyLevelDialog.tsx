"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Decimal } from "decimal.js";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { formatPercent } from "./StockRow";
import { formatDps } from "../lib/dps-format";
import { resolvePlannedPriceFromYield, resolveYieldFromPrice, resolveYieldPercentFromPrice } from "../lib/buy-level-price";
import type { DashboardStock } from "../lib/demo-data";
import type { BuyLevelInput } from "../lib/buy-level-api";
import type { BuyLevel } from "@dividend-radar/core/dividend";
import styles from "./StockForms.module.css";

interface LevelFields {
  name: string;
  yieldPercent: string;
  price: string;
  amount: string;
}

interface Draft {
  levelId?: string;
  sortOrder: number;
  dpsAtOpen: string | null;
  initial: LevelFields;
  fields: LevelFields;
  basis: "yield" | "price";
}

interface BuyLevelDialogProps {
  stock: DashboardStock;
  onClose: () => void;
  onSave: (stockId: string, input: BuyLevelInput, sortOrder: number) => Promise<BuyLevel>;
  onDelete: (stockId: string, levelId: string) => Promise<void>;
}

function toYieldPercent(yieldRatio: string): string {
  return new Decimal(yieldRatio).mul(100).toFixed();
}

function toYieldRatio(percent: string): string | null {
  if (!percent.trim()) return null;
  const value = new Decimal(percent).div(100).toDecimalPlaces(8, Decimal.ROUND_HALF_UP);
  return value.isFinite() && value.gt(0) ? value.toFixed() : null;
}

function formatAmountHint(amount: string): string {
  if (!amount.trim()) return "";
  try {
    const value = new Decimal(amount);
    if (!value.isFinite() || value.lte(0)) return "";
    const [divisor, unit] = value.gte("100000000") ? ["100000000", "亿元"]
      : value.gte("10000") ? ["10000", "万元"]
        : value.gte("1000") ? ["1000", "千元"]
          : ["1", "元"];
    const scaled = value.div(divisor);
    const rounded = scaled.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return `${rounded.eq(scaled) ? "" : "约 "}${rounded.toFixed()} ${unit}`;
  } catch {
    return "";
  }
}

export function BuyLevelDialog({ stock, onClose, onSave, onDelete }: BuyLevelDialogProps) {
  const [levels, setLevels] = useState(stock.buyLevels);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [discardAction, setDiscardAction] = useState<"list" | "close" | null>(null);
  const [deletingLevel, setDeletingLevel] = useState<BuyLevel | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const listAction = useRef<HTMLButtonElement>(null);
  const isEditing = draft !== null;
  const wasEditing = useRef(false);

  useEffect(() => setLevels(stock.buyLevels), [stock.buyLevels]);
  useLayoutEffect(() => {
    if (isEditing) nameInput.current?.focus();
    else if (wasEditing.current) listAction.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);

  const busy = isSaving || isDeleting;
  const dps = stock.sustainableDps;
  const hasDps = dps !== null && Number(dps) > 0;
  const targetYield = draft
    ? draft.basis === "price"
      ? resolveYieldFromPrice(dps, draft.fields.price).value
      : toYieldRatio(draft.fields.yieldPercent)
    : null;
  const yieldPercent = draft
    ? draft.basis === "price"
      ? resolveYieldPercentFromPrice(dps, draft.fields.price).value ?? ""
      : draft.fields.yieldPercent
    : "";
  const referencePrice = targetYield ? resolvePlannedPriceFromYield(dps, targetYield).value : null;
  const amountHint = formatAmountHint(draft?.fields.amount ?? "");
  const isDirty = draft && (Object.keys(draft.initial) as Array<keyof LevelFields>)
    .some((field) => draft.fields[field] !== draft.initial[field]);

  const openEditor = (level?: BuyLevel) => {
    const fields = {
      name: level?.name ?? "",
      yieldPercent: level ? toYieldPercent(String(level.targetYield)) : "",
      price: "",
      amount: level ? String(level.targetAmount) : "",
    };
    setError(null);
    setNotice(null);
    setDraft({
      levelId: level?.id,
      sortOrder: level?.sortOrder ?? Math.max(0, ...levels.map((item) => item.sortOrder)) + 1,
      dpsAtOpen: dps,
      initial: fields,
      fields,
      basis: "yield",
    });
  };

  const edit = (field: keyof LevelFields, value: string, basis?: Draft["basis"]) => {
    setError(null);
    setDraft((current) => current && {
      ...current,
      fields: { ...current.fields, [field]: value },
      basis: basis ?? current.basis,
    });
  };

  const adjustYield = (direction: 1 | -1) => {
    if (!draft || busy) return;
    const next = new Decimal(yieldPercent || "0").plus(new Decimal("0.01").mul(direction));
    edit("yieldPercent", Decimal.max(next, "0.000001").toFixed(), "yield");
  };

  const closeEditor = (action: "list" | "close") => {
    if (busy) return;
    if (isDirty) {
      setDiscardAction(action);
      return;
    }
    if (action === "close") onClose();
    else setDraft(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || busy) return;
    if (!targetYield || Number(targetYield) <= 0) {
      setError("请输入大于 0 且可换算的目标股息率或参考买入价。");
      return;
    }

    setError(null);
    setIsSaving(true);
    try {
      const saved = await onSave(stock.id, {
        id: draft.levelId,
        name: draft.fields.name.trim(),
        targetYield,
        targetAmount: draft.fields.amount,
      }, draft.sortOrder);
      setLevels((current) => draft.levelId
        ? current.map((level) => level.id === saved.id ? saved : level)
        : current.some((level) => level.id === saved.id) ? current : [...current, saved]);
      setNotice(`已保存「${saved.name}」`);
      setDraft(null);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "保存买入档位失败");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deletingLevel || busy) return;
    setError(null);
    setIsDeleting(true);
    try {
      await onDelete(stock.id, deletingLevel.id);
      setLevels((current) => current.filter((item) => item.id !== deletingLevel.id));
      setNotice(`已删除「${deletingLevel.name}」`);
      setDeletingLevel(null);
      requestAnimationFrame(() => listAction.current?.focus());
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除买入档位失败");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <Modal
        title={draft ? (draft.levelId ? "编辑买入档位" : "添加买入档位") : "管理买入档位"}
        titleId="buy-level-dialog-title"
        kicker="买入计划"
        panelClassName={`buy-level-panel ${styles.levelDialog}`}
        onClose={() => closeEditor("close")}
        closeDisabled={busy}
      >
        <div className="modal-stock-label"><strong>{stock.name}</strong><span>{stock.symbol}.{stock.exchange}</span></div>
        {draft ? (
          <form className="modal-form level-form" onSubmit={handleSubmit}>
            <label>档位名称
              <input ref={nameInput} value={draft.fields.name} onChange={(event) => edit("name", event.target.value)} placeholder="例如 一级" required maxLength={40} disabled={busy} />
            </label>
            <div className={styles.yieldField}>
              <label htmlFor="target-yield">目标股息率（%）</label>
              <div className={styles.yieldInput}>
                <input id="target-yield" type="number" value={yieldPercent} onChange={(event) => edit("yieldPercent", event.target.value, "yield")}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      event.preventDefault();
                      adjustYield(event.key === "ArrowUp" ? 1 : -1);
                    }
                  }}
                  inputMode="decimal" min="0.000001" step="any" required disabled={busy} />
                <div className={styles.yieldControls}>
                  <button type="button" aria-label="增加目标股息率 0.01 个百分点" onClick={() => adjustYield(1)} disabled={busy}><ChevronUp size={14} /></button>
                  <button type="button" aria-label="降低目标股息率 0.01 个百分点" onClick={() => adjustYield(-1)} disabled={busy}><ChevronDown size={14} /></button>
                </div>
              </div>
            </div>
            <label>参考买入价（元，可反算股息率）
              <input type="number" value={draft.basis === "price" ? draft.fields.price : (referencePrice ?? "")} onChange={(event) => edit("price", event.target.value, "price")} placeholder={hasDps ? "由目标股息率计算" : "等待分红数据"} inputMode="decimal" min="0.01" step="0.01" required={draft.basis === "price"} disabled={!hasDps || busy} />
            </label>
            <div className={styles.amountField}>
              <label htmlFor="plan-amount">计划金额（元）</label>
              <input id="plan-amount" type="number" value={draft.fields.amount} onChange={(event) => edit("amount", event.target.value)} inputMode="decimal" min="0.01" step="0.01" aria-describedby="plan-amount-hint" required disabled={busy} />
              <p id="plan-amount-hint" className={styles.amountHint}>{amountHint}</p>
            </div>
            {draft.dpsAtOpen !== dps && <p className="action-notice" role="status">每股分红已更新，换算结果已按最新分红调整。</p>}
            <p className={styles.preview}>
              {targetYield ? `股息率达到 ${draft.basis === "price" ? yieldPercent : toYieldPercent(targetYield)}% 时提醒。` : "输入目标股息率或参考买入价，预览提醒条件。"}
              {referencePrice && ` 按当前每股分红 ¥${formatDps(dps)}，参考价为 ¥${referencePrice}。分红更新后参考价会重算。`}
            </p>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <div className={`modal-actions ${styles.levelActions}`}>
              <button className="outline-button" type="button" onClick={() => closeEditor("list")} disabled={busy}>取消编辑</button>
              <button className="primary-button" type="submit" disabled={busy}>{isSaving ? "保存中…" : "保存档位"}</button>
            </div>
          </form>
        ) : (
          <>
            {notice && <p className="action-notice" role="status">{notice}</p>}
            <div className={`level-list ${styles.levelList}`}>
              {levels.length === 0 && <p className="feed-empty">暂无买入档位</p>}
              {levels.map((level) => {
                const price = resolvePlannedPriceFromYield(dps, String(level.targetYield));
                return (
                  <div className="level-item" key={level.id}>
                    <div>
                      <strong>{level.name}{!level.enabled && " · 已暂停"}</strong>
                      <p><b className="yield-figure">{formatPercent(Number(level.targetYield))}</b> · ¥{Number(level.targetAmount).toLocaleString("zh-CN")}</p>
                      <span>{price.value ? `参考价 ¥${price.value}` : price.hint}</span>
                    </div>
                    <div className="level-actions">
                      <button className="icon-button row-edit" type="button" title={`编辑${level.name}`} aria-label={`编辑${level.name}`} onClick={() => openEditor(level)} disabled={busy}><Pencil size={16} /></button>
                      <button className="icon-button row-remove" type="button" title={`删除${level.name}`} aria-label={`删除${level.name}`} onClick={() => { setError(null); setDeletingLevel(level); }} disabled={busy}><Trash2 size={16} /></button>
                    </div>
                  </div>
                );
              })}
            </div>
            <button ref={listAction} className="outline-button add-level-button" type="button" onClick={() => openEditor()} disabled={!hasDps || busy}>
              <Plus size={16} />添加档位
            </button>
            {!hasDps && <p className="modal-help">分红数据就绪后可以添加档位。</p>}
          </>
        )}
      </Modal>
      {discardAction && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          titleId="discard-level-title"
          description="返回后，这次输入的档位修改将丢失。"
          confirmLabel="放弃修改"
          isDanger
          onCancel={() => setDiscardAction(null)}
          onConfirm={() => {
            const action = discardAction;
            setDiscardAction(null);
            if (action === "close") onClose();
            else setDraft(null);
          }}
        />
      )}
      {deletingLevel && (
        <ConfirmDialog
          title={`删除「${deletingLevel.name}」？`}
          titleId="delete-level-title"
          description="此档位的监控将停止，其他买入档位会继续保留。"
          confirmLabel="删除档位"
          isDanger
          isBusy={isDeleting}
          error={error}
          onCancel={() => setDeletingLevel(null)}
          onConfirm={() => void handleDelete()}
        />
      )}
    </>
  );
}
