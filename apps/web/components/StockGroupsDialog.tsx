"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { DashboardStock } from "../lib/demo-data";
import type { WatchlistGroup } from "../lib/watchlist-api";
import { Modal } from "./Modal";
import styles from "./StockGroupsDialog.module.css";

interface GroupSelectProps {
  label: string;
  groups: WatchlistGroup[];
  value: string;
  placeholder: string;
  disabled: boolean;
  allowClear?: boolean;
  onChange: (value: string) => void;
}

export function GroupSelect({ label, groups, value, placeholder, disabled, allowClear = false, onChange }: GroupSelectProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const options = allowClear ? [null, ...groups] : groups;
  const selected = groups.find((group) => group.id === value);
  const activeId = open && activeIndex < options.length ? `${id}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const openList = () => {
    const selectedIndex = options.findIndex((group) => (group?.id ?? "") === value);
    setActiveIndex(selectedIndex < 0 ? 0 : selectedIndex);
    setOpen(true);
  };

  const selectGroup = (group: WatchlistGroup | null) => {
    onChange(group?.id ?? "");
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) openList();
      else setActiveIndex((index) => Math.max(0, Math.min(options.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (open && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : options.length - 1);
    } else if (open && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      if (activeIndex < options.length) selectGroup(options[activeIndex]);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className={styles.field} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
    }}>
      <span id={labelId} className={styles.label}>{label}</span>
      <button ref={triggerRef} type="button" role="combobox" className={styles.trigger} aria-labelledby={labelId}
        aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={activeId}
        disabled={disabled} onKeyDown={handleKeyDown} onClick={() => open ? setOpen(false) : openList()}>
        <span className={styles.value}>
          {selected && <span className={styles.swatch} style={{ backgroundColor: selected.color }} aria-hidden="true" />}
          <span>{selected?.name ?? placeholder}</span>
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && <div id={listId} role="listbox" aria-labelledby={labelId} className={styles.options}>
        {options.map((group, index) => <button type="button" tabIndex={-1} id={`${id}-option-${index}`} key={group?.id ?? "empty"} role="option"
          aria-selected={(group?.id ?? "") === value} className={index === activeIndex ? styles.activeOption : styles.option}
          onPointerDown={(event) => { if (event.pointerType === "mouse") event.preventDefault(); }}
          onPointerMove={(event) => { if (event.pointerType === "mouse") setActiveIndex(index); }}
          onClick={() => selectGroup(group)}>
          {group && <span className={styles.swatch} style={{ backgroundColor: group.color }} aria-hidden="true" />}
          <span className={styles.optionName}>{group?.name ?? placeholder}</span>
          {(group?.id ?? "") === value && <Check size={16} aria-hidden="true" />}
        </button>)}
      </div>}
    </div>
  );
}

interface StockGroupsDialogProps {
  stock: DashboardStock;
  groups: WatchlistGroup[];
  activeGroupId: string | null;
  onClose: () => void;
  onMove: (stockId: string, fromGroupId: string, toGroupId: string) => Promise<void>;
  onRemoveFromGroup: (stockId: string, groupId: string) => Promise<unknown>;
  onJoinGroup: (stockId: string, groupId: string) => Promise<void>;
}

export function StockGroupsDialog({ stock, groups, activeGroupId, onClose, onMove, onRemoveFromGroup, onJoinGroup }: StockGroupsDialogProps) {
  const memberships = groups.filter((group) => stock.groupIds?.includes(group.id) ?? (group.name === stock.group));
  const initialGroup = memberships.find((group) => group.id === activeGroupId) ?? memberships[0];
  const [selectedSource, setSelectedSource] = useState(initialGroup?.id ?? "");
  const [selectedDestination, setSelectedDestination] = useState("");
  const [busy, setBusy] = useState<"move" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = memberships.find((group) => group.id === selectedSource);
  const otherGroups = groups.filter((group) => !memberships.some((membership) => membership.id === group.id));
  const destination = otherGroups.find((group) => group.id === selectedDestination);

  const submit = async (action: "move" | "remove") => {
    if (busy || (action === "move" && !destination) || (action === "remove" && !source)) return;
    setBusy(action);
    setError(null);
    try {
      if (action === "move" && destination) {
        if (source) await onMove(stock.id, source.id, destination.id);
        else await onJoinGroup(stock.id, destination.id);
      } else if (source) await onRemoveFromGroup(stock.id, source.id);
      onClose();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "分组操作失败");
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit("move");
  };

  return (
    <Modal title={`管理${stock.name}的分组`} titleId="stock-groups-title" onClose={onClose} closeDisabled={busy !== null}>
      <form className="modal-form" onSubmit={handleSubmit}>
        <p className="field-hint">移动或移出分组会保留持仓、买入档位和提醒。</p>
        <GroupSelect label="当前分组" groups={memberships} value={selectedSource} placeholder="未分组"
          onChange={setSelectedSource} disabled={busy !== null || memberships.length === 0} />
        <GroupSelect label={memberships.length ? "移动至" : "加入分组"} groups={otherGroups} value={selectedDestination}
          placeholder={otherGroups.length ? "请选择目标分组" : "暂无其他分组"}
          onChange={setSelectedDestination} disabled={busy !== null || otherGroups.length === 0} allowClear />
        {memberships.length === 1 && <p className="field-hint">移出最后一个分组后，股票仍保留在“全部自选”，显示为未分组。</p>}
        {memberships.length === 0 && <p className="field-hint">{groups.length ? "该股票目前仅在“全部自选”中。选择一个分组即可加入。" : "该股票目前仅在“全部自选”中。可关闭窗口，通过看板上方的“添加分组”创建分类。"}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="modal-actions">
          {source && (
            <button type="button" className="outline-button" onClick={() => void submit("remove")} disabled={busy !== null || !source}>
              {busy === "remove" ? "正在移出…" : `移出「${source.name}」`}
            </button>
          )}
          <button type="submit" className="primary-button" disabled={busy !== null || !destination}>
            {busy === "move" ? "正在保存…" : memberships.length ? "移动股票" : "加入分组"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
