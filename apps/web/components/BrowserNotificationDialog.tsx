"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import { Modal } from "./Modal";

export type BrowserNotificationPermission = NotificationPermission | "unsupported";

interface BrowserNotificationDialogProps {
  permission: BrowserNotificationPermission;
  onClose: () => void;
  onRequestPermission: () => Promise<void>;
}

export function BrowserNotificationDialog({ permission, onClose, onRequestPermission }: BrowserNotificationDialogProps) {
  const [isRequesting, setIsRequesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = permission === "granted"
    ? "浏览器提醒已开启"
    : permission === "denied"
      ? "浏览器提醒权限已拒绝"
      : permission === "unsupported"
        ? "当前浏览器不支持系统提醒"
        : "尚未开启浏览器提醒";

  const handleRequest = async () => {
    setError(null);
    setIsRequesting(true);
    try {
      await onRequestPermission();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "开启浏览器提醒失败");
    } finally {
      setIsRequesting(false);
    }
  };

  return (
    <Modal title="浏览器提醒" titleId="browser-notification-title" kicker="提醒设置" onClose={onClose}>
      <div className="notification-status"><Bell size={18} /><div><strong>{status}</strong><span>仅在浏览器进程运行期间显示系统提醒，页面内提醒始终可用。</span></div></div>
      {permission === "denied" && <p className="auth-footnote">请在浏览器的网站权限中重新允许通知。</p>}
      {error && <p className="auth-error modal-level-error" role="alert">{error}</p>}
      <div className="modal-actions"><button className="outline-button" type="button" onClick={onClose}>关闭</button>{permission === "default" && <button className="primary-button" type="button" onClick={() => void handleRequest()} disabled={isRequesting}>{isRequesting ? "请求中..." : "开启浏览器提醒"}</button>}</div>
    </Modal>
  );
}
