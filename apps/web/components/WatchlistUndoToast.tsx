"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { WatchlistUndo } from "../lib/watchlist-api";
import styles from "./WatchlistUndoToast.module.css";

export interface UndoNotice extends WatchlistUndo { message: string; }
export function WatchlistUndoToast({ notice, onUndo, onDismiss }: { notice: UndoNotice; onUndo: (token: string) => Promise<void>; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(() => Date.parse(notice.expiresAt) <= Date.now());
  const [error, setError] = useState<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setExpired(true);
      if (!container.current?.contains(document.activeElement)) onDismiss();
    }, Math.max(0, Date.parse(notice.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice.expiresAt, onDismiss]);
  return <div ref={container} className={styles.toast} onBlur={(event) => {
    if (expired && !event.currentTarget.contains(event.relatedTarget)) onDismiss();
  }}>
    <div><p role="status">{notice.message}</p>{error && <small role="alert">{error}</small>}
      {!expired && <small>操作后 30 秒内可撤销</small>}
      {expired && <small>撤销时间已过。</small>}</div>
    {!expired && <button type="button" className="outline-button" disabled={busy} onClick={async () => {
      setBusy(true); setError(null);
      try { await onUndo(notice.token); onDismiss(); } catch (failure) { setError(failure instanceof Error ? failure.message : "撤销失败，请重试"); } finally { setBusy(false); }
    }}>{busy ? "撤销中…" : "撤销"}</button>}
    <button type="button" className="icon-button" aria-label="关闭操作提示" disabled={busy} onClick={onDismiss}><X size={16} /></button>
  </div>;
}
