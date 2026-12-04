"use client";

import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Modal } from "./Modal";
import { GroupSelect } from "./StockGroupsDialog";
import { dashboardKeys } from "../lib/dashboard-cache";
import { followWatchlistStock, listWatchlistGroups } from "../lib/watchlist-api";

interface PortfolioFollowDialogProps {
  stock: { stockId: string; name: string };
  onClose: () => void;
  onJoined: () => Promise<void>;
}

export function PortfolioFollowDialog({ stock, onClose, onJoined }: PortfolioFollowDialogProps) {
  const [groupId, setGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = useQuery({ queryKey: dashboardKeys.groups, queryFn: listWatchlistGroups });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await followWatchlistStock(stock.stockId, groupId || undefined);
      await onJoined();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "暂时无法加入自选，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  return <Modal title={`重新加入自选 · ${stock.name}`} titleId="portfolio-follow-title" onClose={onClose} closeDisabled={busy}>
    <form className="modal-form" onSubmit={submit}>
      <p className="field-hint">选择这次加入的分组。持仓、账本和成本继续沿用；原买入计划仍保持暂停，可在看板中手动启用。</p>
      <GroupSelect label="加入分组" groups={groups.data ?? []} value={groupId}
        placeholder="未分组（仅加入全部自选）" disabled={busy || groups.isPending} allowClear onChange={setGroupId} />
      {groups.isPending && <p className="field-hint" role="status">正在读取分组…</p>}
      {groups.isError && <p className="field-hint">暂时无法读取分组，你仍可加入全部自选。<button className="text-button" type="button" disabled={busy || groups.isFetching} onClick={() => void groups.refetch()}>重新读取</button></p>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="outline-button" type="button" onClick={onClose} disabled={busy}>取消</button>
        <button className="primary-button" type="submit" disabled={busy || groups.isPending}>{busy ? "正在加入…" : "加入自选"}</button>
      </div>
    </form>
  </Modal>;
}
