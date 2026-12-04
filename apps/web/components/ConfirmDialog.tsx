"use client";

import { Modal } from "./Modal";

interface ConfirmDialogProps {
  title: string;
  titleId: string;
  kicker?: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  isDanger?: boolean;
  isBusy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  title,
  titleId,
  kicker,
  description,
  confirmLabel,
  cancelLabel = "取消",
  isDanger,
  isBusy,
  error,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Modal title={title} titleId={titleId} kicker={kicker} panelClassName="confirm-panel" onClose={onCancel} closeDisabled={isBusy}>
      <p className="confirm-copy">{description}</p>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="outline-button" type="button" onClick={onCancel} disabled={isBusy} data-autofocus>{cancelLabel}</button>
        <button className={isDanger ? "primary-button danger-button" : "primary-button"} type="button" disabled={isBusy} onClick={onConfirm}>
          {isBusy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
