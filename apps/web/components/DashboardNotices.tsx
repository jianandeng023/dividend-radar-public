"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Bell, ChevronDown } from "lucide-react";
import styles from "./DashboardNotices.module.css";

export interface DashboardNotice {
  id: string;
  content: ReactNode;
  /** Durable event IDs, kept separately so a shrinking seven-day window is not a new event. */
  updateKeys?: string[];
  /** Operation feedback is new each time it disappears and reappears, even with identical text. */
  transient?: boolean;
}

export function DashboardNotices({ notices, accountKey }: { notices: DashboardNotice[]; accountKey: string }) {
  const panelId = useId();
  const storageKey = `dividend-radar-notices:${accountKey}`;
  const [expanded, setExpanded] = useState(false);
  const [unread, setUnread] = useState(0);
  const [autoCollapse, setAutoCollapse] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const [revision, setRevision] = useState(0);
  const [pageHidden, setPageHidden] = useState(false);
  const noticesRef = useRef(notices);
  noticesRef.current = notices;
  const known = useRef<Set<string> | null>(null);
  const previousTransient = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const manuallyOpened = useRef(false);
  const signature = JSON.stringify(notices.map(({ id, updateKeys, transient }) => [id, updateKeys ?? [], Boolean(transient)]));

  const acknowledge = useCallback(() => {
    const current = known.current ?? new Set<string>();
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      const previous = Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
      const visible = noticesRef.current.flatMap((notice) => notice.updateKeys ?? []);
      localStorage.setItem(storageKey, JSON.stringify([...new Set([...previous, ...current, ...visible])].slice(-500)));
    } catch { /* In-memory acknowledgement still works when browser storage is disabled. */ }
    pending.current.clear();
    setUnread(0);
  }, [storageKey]);

  const collapse = useCallback(() => {
    acknowledge();
    setExpanded(false);
    setAutoCollapse(false);
    manuallyOpened.current = false;
  }, [acknowledge]);

  useEffect(() => {
    if (!known.current) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
        known.current = new Set(Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : []);
      } catch { known.current = new Set(); }
    }
    if (noticesRef.current.length === 0) {
      pending.current.clear();
      previousTransient.current.clear();
      setExpanded(false);
      setUnread(0);
      setAutoCollapse(false);
      manuallyOpened.current = false;
      return;
    }
    const transient = new Set<string>();
    let added = false;
    for (const notice of noticesRef.current) {
      for (const key of notice.updateKeys ?? []) {
        if (!known.current.has(key)) {
          known.current.add(key);
          pending.current.add(key);
          added = true;
        }
      }
      if (notice.transient) {
        transient.add(notice.id);
        if (!previousTransient.current.has(notice.id)) {
          pending.current.add(notice.id);
          added = true;
        }
      }
    }
    previousTransient.current = transient;
    if (added) {
      setUnread(pending.current.size);
      setExpanded(true);
      setAutoCollapse(!manuallyOpened.current);
      setRevision((value) => value + 1);
    }
  }, [signature, storageKey]);

  useEffect(() => {
    const updateVisibility = () => setPageHidden(document.hidden);
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    if (!expanded || !autoCollapse || paused || pageHidden) return;
    const timer = window.setTimeout(collapse, 8000);
    return () => window.clearTimeout(timer);
  }, [expanded, autoCollapse, paused, pageHidden, revision, collapse]);

  return <section className={styles.panel} aria-label="动态通知"
    onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
    onPointerLeave={(event) => { if (event.pointerType === "mouse") setHovered(false); }}
    onFocusCapture={() => setFocused(true)}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}>
    <button className={styles.toggle} type="button" aria-expanded={expanded} aria-controls={panelId}
      disabled={notices.length === 0} onClick={() => {
        if (expanded) collapse();
        else { manuallyOpened.current = true; setExpanded(true); setAutoCollapse(false); acknowledge(); }
      }}>
      <Bell size={16} aria-hidden="true" /><strong>动态通知</strong>
      <span className={styles.summary}>{unread ? `${unread} 条新动态` : expanded ? `${notices.length} 条最近动态` : notices.length ? "暂无新信息，点击查看最近动态" : "暂无新动态"}</span>
      {unread > 0 && <span className={styles.badge}>{unread}</span>}
      <ChevronDown className={styles.chevron} size={17} aria-hidden="true" />
    </button>
    <div className={styles.expander} data-expanded={expanded} aria-hidden={!expanded} inert={!expanded} id={panelId}>
      <div className={styles.clip}><ul className={styles.list}>{notices.map((notice) => <li key={notice.id}>{notice.content}</li>)}</ul></div>
    </div>
    <span className={styles.screenReader} role="status" aria-live="polite" aria-atomic="true">{unread > 0 ? `收到 ${unread} 条新动态，通知已展开` : ""}</span>
  </section>;
}
