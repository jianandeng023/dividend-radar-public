"use client";

import { useId, useState, type FormEvent } from "react";
import type { DashboardStock } from "../lib/demo-data";
import type { WatchlistGroup } from "../lib/watchlist-api";
import { Modal } from "./Modal";
import { GroupSelect } from "./StockGroupsDialog";
import styles from "./BulkGroupDialog.module.css";

export interface BulkGroupInput {
  stockIds: string[];
  destinationGroupId: string;
  mode: "add" | "move" | "replace";
  sourceGroupId?: string | null;
}

interface BulkGroupDialogProps {
  stocks: DashboardStock[];
  groups: WatchlistGroup[];
  activeGroup?: WatchlistGroup;
  onClose: () => void;
  onSubmit: (input: BulkGroupInput) => Promise<void>;
}

export function BulkGroupDialog({ stocks, groups, activeGroup, onClose, onSubmit }: BulkGroupDialogProps) {
  const radioName = useId();
  const commonGroups = groups.filter((group) => stocks.length > 0 && stocks.every((stock) =>
    stock.groupIds ? stock.groupIds.includes(group.id) : stock.group.split("、").includes(group.name),
  ));
  const [mode, setMode] = useState<BulkGroupInput["mode"]>("move");
  const [sourceGroupId, setSourceGroupId] = useState(activeGroup?.id ?? (commonGroups.length === 1 ? commonGroups[0].id : ""));
  const [destinationGroupId, setDestinationGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = (activeGroup ? [activeGroup] : commonGroups).find((group) => group.id === sourceGroupId);
  const targets = mode === "move" ? groups.filter((group) => group.id !== sourceGroupId) : groups;
  const destination = targets.find((group) => group.id === destinationGroupId);
  const existingCount = destination ? stocks.filter((stock) =>
    stock.groupIds ? stock.groupIds.includes(destination.id) : stock.group.split("、").includes(destination.name),
  ).length : 0;
  const isNoOp = mode === "add" && stocks.length > 0 && existingCount === stocks.length;

  const selectMode = (nextMode: BulkGroupInput["mode"]) => {
    setMode(nextMode);
    setError(null);
    if (nextMode === "move" && destinationGroupId === sourceGroupId) setDestinationGroupId("");
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !stocks.length || !destination || isNoOp || (mode === "move" && !source)) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        stockIds: stocks.map((stock) => stock.id),
        destinationGroupId: destination.id,
        mode,
        ...(mode === "move" && source ? { sourceGroupId: source.id } : {}),
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "批量分组失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };
  const count = stocks.length;
  const actionLabel = mode === "add" ? "加入分组" : mode === "move" ? "移动股票" : "移入并替换原分组";

  return <Modal title="批量分组" titleId="bulk-group-title" onClose={onClose} closeDisabled={busy}>
    <form className={`modal-form ${styles.form}`} onSubmit={(event) => void submit(event)}>
      <div className={styles.selection}>
        <span className={styles.count}>已选 {count} 只股票</span>
        <details className={styles.names}>
          <summary>查看所选股票</summary>
          <ul>{stocks.map((stock) => <li key={stock.id}><strong>{stock.name}</strong><span>{stock.symbol}.{stock.exchange}</span></li>)}</ul>
        </details>
      </div>
      <fieldset className={styles.modeField} disabled={busy}>
        <legend>操作方式</legend>
        <label className={`${styles.option} ${mode === "move" ? styles.selected : ""}`}>
          <input type="radio" name={radioName} value="move" checked={mode === "move"} onChange={() => selectMode("move")} data-autofocus />
          <span><strong>{activeGroup ? `从「${activeGroup.name}」移动` : "从指定分组移动"}</strong><small>移出来源分组，其他所属分组保留。</small></span>
        </label>
        <label className={`${styles.option} ${mode === "add" ? styles.selected : ""}`}>
          <input type="radio" name={radioName} value="add" checked={mode === "add"} onChange={() => selectMode("add")} />
          <span><strong>加入目标分组</strong><small>保留原有分组，不会重复加入。</small></span>
        </label>
        {!activeGroup && <label className={`${styles.option} ${mode === "replace" ? styles.selected : ""}`}>
          <input type="radio" name={radioName} value="replace" checked={mode === "replace"} onChange={() => selectMode("replace")} />
          <span><strong>移入目标分组并替换原分组</strong><small>选中的股票将从所有其他分组移出。</small></span>
        </label>}
      </fieldset>
      {mode === "move" && !activeGroup && <>
        <GroupSelect label="来源分组" groups={commonGroups} value={sourceGroupId}
          placeholder={commonGroups.length ? "请选择来源分组" : "没有共同来源分组"}
          disabled={busy || commonGroups.length === 0} onChange={(value) => {
            setSourceGroupId(value);
            if (value === destinationGroupId) setDestinationGroupId("");
            setError(null);
          }} />
        {!commonGroups.length && <p className={styles.hint}>所选股票没有共同所属分组，可选择“加入目标分组”或“移入目标分组并替换原分组”。</p>}
      </>}
      <GroupSelect label="目标分组" groups={targets} value={destinationGroupId}
        placeholder={targets.length ? "请选择目标分组" : "暂无可选分组"}
        disabled={busy || targets.length === 0 || (mode === "move" && !source)} onChange={(value) => { setDestinationGroupId(value); setError(null); }} />
      {!targets.length && <p className={styles.hint}>{mode === "move" ? "请先添加其他分组，或选择“加入目标分组”。" : "暂无分组，请先添加分组。"}</p>}
      {destination && (mode !== "move" || source) && <p className={styles.preview}>
        {mode === "add" ? `将 ${count} 只股票加入「${destination.name}」，保留原有分组。`
          : mode === "move" ? `将 ${count} 只股票从「${source?.name}」移入「${destination.name}」，保留其他分组。`
          : `将 ${count} 只股票移入「${destination.name}」，并从所有其他分组移出。`}
      </p>}
      {destination && (mode !== "move" || source) && existingCount > 0 && <p className={styles.hint} role="status">
        {mode === "add" ? `其中 ${existingCount} 只已在「${destination.name}」，不会重复加入。`
          : mode === "move" ? `其中 ${existingCount} 只已在「${destination.name}」，仍会移出「${source?.name}」。`
          : `其中 ${existingCount} 只已在「${destination.name}」，会保留目标分组并移出其他分组。`}
      </p>}
      {mode === "replace" && <p className={styles.warning}>选中的股票会移出所有其他分组。持仓、买入计划和提醒会保留。</p>}
      {mode !== "replace" && <p className={styles.hint}>持仓、买入计划和提醒会保留。</p>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="outline-button" type="button" onClick={onClose} disabled={busy}>取消</button>
        <button className="primary-button" type="submit" disabled={busy || !destination || !count || isNoOp || (mode === "move" && !source)}>
          {busy ? "正在处理…" : actionLabel}
        </button>
      </div>
    </form>
  </Modal>;
}
