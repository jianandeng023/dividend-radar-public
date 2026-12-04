"use client";

import { useId, useRef, useState } from "react";
import { ChevronDown, FolderCog, FolderMinus, StarOff } from "lucide-react";
import styles from "./StockActionsMenu.module.css";

interface Props {
  stockName: string;
  groupName?: string;
  disabled?: boolean;
  onManageGroups: () => void;
  onRemoveFromGroup?: () => void;
  onUnfollow: () => void;
}

export function StockActionsMenu({ stockName, groupName, disabled, onManageGroups, onRemoveFromGroup, onUnfollow }: Props) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const choose = (action: () => void) => {
    menu.current?.hidePopover();
    trigger.current?.focus();
    action();
  };
  const show = () => {
    const panel = menu.current;
    const button = trigger.current;
    if (!panel || !button) return;
    if (panel.matches(":popover-open")) { panel.hidePopover(); return; }
    panel.showPopover();
    const rect = button.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    panel.style.setProperty("--menu-left", `${Math.max(8, Math.min(rect.right - bounds.width, window.innerWidth - bounds.width - 8))}px`);
    panel.style.setProperty("--menu-top", `${rect.bottom + bounds.height + 8 < window.innerHeight ? rect.bottom + 6 : Math.max(8, rect.top - bounds.height - 6)}px`);
    panel.querySelector<HTMLButtonElement>("button")?.focus();
  };
  return <>
    <button ref={trigger} className="text-button stock-group-action" type="button" aria-label={`更多操作 · ${stockName}`}
      aria-haspopup="menu" aria-expanded={open} aria-controls={id} disabled={disabled} onClick={show}
      onKeyDown={(event) => { if (event.key === "ArrowDown") {event.preventDefault(); show();} }}>
      更多 <ChevronDown size={13} aria-hidden="true" />
    </button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label={`${stockName}的更多操作`} className={styles.menu}
      onToggle={(event) => setOpen(event.newState === "open")}
      onKeyDown={(event) => {
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        } else if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); menu.current?.hidePopover(); trigger.current?.focus();
        } else if (event.key === "Tab") { menu.current?.hidePopover(); trigger.current?.focus(); }
      }}>
      <span className={styles.title}>{stockName}</span>
      <button role="menuitem" type="button" onClick={() => choose(onManageGroups)}><FolderCog size={16} aria-hidden="true" />管理分组</button>
      {groupName && onRemoveFromGroup && <button role="menuitem" type="button" onClick={() => choose(onRemoveFromGroup)}><FolderMinus size={16} aria-hidden="true" /><span>移出「{groupName}」</span></button>}
      <div className={styles.separator} role="separator" />
      <button role="menuitem" type="button" className={styles.danger} onClick={() => choose(onUnfollow)}><StarOff size={16} aria-hidden="true" />取消自选</button>
    </div>
  </>;
}
