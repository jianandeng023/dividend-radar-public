"use client";

import { useRef, useState } from "react";
import { Check, Ellipsis, Plus } from "lucide-react";
import { Modal } from "./Modal";
import { ConfirmDialog } from "./ConfirmDialog";
import type { WatchlistGroup } from "../lib/watchlist-api";
import { GROUP_PALETTE } from "../lib/group-colors";
import styles from "./GroupManager.module.css";

interface GroupManagerProps {
  groups: WatchlistGroup[];
  groupColors: ReadonlyMap<string, string>;
  activeGroupId: string | null;
  stockCount: number;
  isDemo: boolean;
  onSelect: (groupId: string | null) => void;
  onCreate: (name: string, color: string) => Promise<void>;
  onRename: (groupId: string, name: string, color: string) => Promise<void>;
  onDelete: (group: WatchlistGroup) => Promise<void>;
}

export function GroupManager({ groups, groupColors, activeGroupId, stockCount, isDemo, onSelect, onCreate, onRename, onDelete }: GroupManagerProps) {
  const allGroupsButton = useRef<HTMLButtonElement>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null | undefined>(undefined);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<WatchlistGroup | null>(null);
  const editingGroup = groups.find((group) => group.id === editingGroupId);

  const handleSubmit = async (name: string, color: string) => {
    if (editingGroup) {
      await onRename(editingGroup.id, name, color);
    } else {
      await onCreate(name, color);
    }
    setEditingGroupId(undefined);
  };

  const handleDelete = (group: WatchlistGroup) => {
    setDeleteError(null);
    setEditingGroupId(undefined);
    setDeletingGroup(group);
  };

  const confirmDelete = async () => {
    if (!deletingGroup || isDeleting) return;
    setDeleteError(null);
    setIsDeleting(true);
    try {
      await onDelete(deletingGroup);
      onSelect(null);
      setDeletingGroup(null);
      requestAnimationFrame(() => allGroupsButton.current?.focus());
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "删除分组失败");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="group-tabs" role="group" aria-label="自选股分组">
        <button ref={allGroupsButton} className={activeGroupId ? "group-tab" : "group-tab active"} type="button"
          aria-pressed={!activeGroupId} onClick={() => onSelect(null)}>全部自选 <span className="tab-count">{stockCount}</span></button>
        {!isDemo && <button className="group-tab group-add" type="button" aria-haspopup="dialog" onClick={() => setEditingGroupId(null)}>
          <Plus size={15} aria-hidden="true" />添加分组
        </button>}
        {groups.map((group) => {
          const isActive = activeGroupId === group.id;
          return (
            <div className={isActive && !isDemo ? "group-tab-item with-actions" : "group-tab-item"} key={group.id}>
              <button className={isActive ? "group-tab active" : "group-tab"} type="button" aria-pressed={isActive}
                onClick={() => onSelect(group.id)}><span className="group-color-dot" aria-hidden="true" style={{ backgroundColor: groupColors.get(group.id) }} />{group.name}</button>
              {isActive && !isDemo && <button className="group-tab group-options" type="button" title={`管理分组「${group.name}」`}
                aria-label={`管理分组「${group.name}」`} aria-haspopup="dialog" onClick={() => setEditingGroupId(group.id)}>
                <Ellipsis size={16} aria-hidden="true" />
              </button>}
            </div>
          );
        })}
      </div>
      {(editingGroupId === null || editingGroup) && <GroupDialog group={editingGroup}
        initialColor={editingGroup?.color ?? GROUP_PALETTE.find((color) => !groups.some((group) => group.color === color)) ?? GROUP_PALETTE[groups.length % GROUP_PALETTE.length]}
        onClose={() => setEditingGroupId(undefined)}
        onSubmit={handleSubmit} onDelete={handleDelete} />}
      {deletingGroup && <ConfirmDialog title="删除分组" titleId="delete-group-title" kicker="确认操作"
        description={`删除分组“${deletingGroup.name}”？${deletingGroup.stockCount ? `其中 ${deletingGroup.stockCount} 只股票仍保留在全部自选及其他所属分组；没有其他分组的股票将显示为未分组。` : "该分组当前没有股票。"}持仓、账本和买入监控提醒均保留。`} confirmLabel="删除分组"
        isDanger isBusy={isDeleting} error={deleteError} onCancel={() => setDeletingGroup(null)} onConfirm={() => void confirmDelete()} />}
    </>
  );
}

interface GroupDialogProps {
  group?: WatchlistGroup;
  initialColor: string;
  onClose: () => void;
  onSubmit: (name: string, color: string) => Promise<void>;
  onDelete: (group: WatchlistGroup) => void;
}

function GroupDialog({ group, initialColor, onClose, onSubmit, onDelete }: GroupDialogProps) {
  const [name, setName] = useState(group?.name ?? "");
  const [color, setColor] = useState(initialColor);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await onSubmit(name.trim(), color);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "保存分组失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal title={group ? "管理分组" : "添加分组"} titleId="group-dialog-title" onClose={onClose} closeDisabled={isSubmitting}>
      <form className="modal-form" onSubmit={handleSubmit}>
        <label>
          分组名称
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 核心收息" maxLength={80} disabled={isSubmitting} data-autofocus required />
        </label>
        <fieldset className={styles.colorField}>
          <legend>分组颜色</legend>
          <div className={styles.palette}>
            {GROUP_PALETTE.map((preset, index) => <button key={preset} type="button" className={styles.swatch}
              style={{ backgroundColor: preset }} aria-label={`选择预设颜色 ${index + 1}`} aria-pressed={color.toLowerCase() === preset}
              disabled={isSubmitting} onClick={() => setColor(preset)}>
              {color.toLowerCase() === preset && <Check size={16} aria-hidden="true" />}
            </button>)}
            <label className={styles.customColor} title="选择自定义颜色">
              <input type="color" value={color} onChange={(event) => setColor(event.target.value)} disabled={isSubmitting} aria-label="选择自定义颜色" />
              <span aria-hidden="true">自定义</span>
            </label>
          </div>
        </fieldset>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="outline-button" type="button" onClick={onClose} disabled={isSubmitting}>取消</button>
          <button className="primary-button" type="submit" disabled={isSubmitting || !name.trim() || (name.trim() === group?.name && color.toLowerCase() === group.color.toLowerCase())}>{isSubmitting ? "保存中…" : group ? "保存分组" : "添加分组"}</button>
        </div>
        {group && <section className="detail-section">
          <p className="field-hint">{group.stockCount > 0 ? `分组内有 ${group.stockCount} 只股票。删除分组后，这些股票仍保留在全部自选及其他所属分组。` : "此分组暂无股票，可以删除。"}</p>
          <button className="outline-button group-delete" type="button" onClick={() => onDelete(group)} disabled={isSubmitting}>删除分组</button>
        </section>}
      </form>
    </Modal>
  );
}
