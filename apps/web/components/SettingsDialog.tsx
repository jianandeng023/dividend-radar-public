"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, LoaderCircle, Send } from "lucide-react";
import { Modal } from "./Modal";
import { SystemStatusSection } from "./SystemStatusSection";
import type { BrowserNotificationPermission } from "./BrowserNotificationDialog";
import { dashboardKeys } from "../lib/dashboard-cache";
import {
  confirmNotificationChannel,
  retryDelivery,
  createNotificationChannel,
  deleteNotificationChannel,
  listDeliveryPage,
  listNotificationChannels,
  testNotificationChannel,
  updateNotificationChannel,
  type ChannelDraft,
} from "../lib/notification-api";
import { formatFullDateTime } from "../lib/time-format";
import { track } from "../lib/telemetry";
import { serverChanSendKeySchema } from "@dividend-radar/contracts";
import type { DeliveryFilter, DeliveryRow, NotificationChannelRow } from "@dividend-radar/contracts";
import "./SettingsDialog.css";

const CHANNEL_LABELS: Record<NotificationChannelRow["channel"], string> = {
  email: "邮件",
  wecom_app: "企业微信应用",
  wecom_webhook: "企业微信群机器人",
  serverchan: "微信服务号",
  bark: "Bark（iOS）",
};

const DELIVERY_LABELS: Record<DeliveryRow["status"], string> = {
  pending: "待发送",
  sending: "发送中",
  sent: "渠道已受理",
  failed: "重试中",
  dead: "发送失败",
  skipped: "未投递",
};

type ConfigurableChannel = "serverchan" | "bark";

interface SettingsDialogProps {
  onClose: () => void;
  permission: BrowserNotificationPermission;
  onRequestPermission: () => Promise<void>;
  isDemo: boolean;
}

function maskTarget(value: string): string {
  return value.length > 4 ? `••••${value.slice(-4)}` : "••••";
}

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="settings-load-error" role="alert">
      <span>{message}</span>
      <button className="outline-button" type="button" onClick={onRetry}>重试</button>
    </div>
  );
}

export function SettingsDialog({ onClose, permission, onRequestPermission, isDemo }: SettingsDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [channelKind, setChannelKind] = useState<ConfigurableChannel>("serverchan");
  const [channelKey, setChannelKey] = useState("");
  const [showStatus, setShowStatus] = useState(false);
  const [deliveryFilter, setDeliveryFilter] = useState<DeliveryFilter>("all");
  const channels = useQuery({
    queryKey: [...dashboardKeys.all, "notificationChannels"],
    queryFn: ({ signal }) => listNotificationChannels(signal),
    enabled: !isDemo,
    retry: false,
  });
  const deliveries = useInfiniteQuery({
    queryKey: [...dashboardKeys.all, "notificationDeliveries", deliveryFilter],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => listDeliveryPage(deliveryFilter, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !isDemo,
    retry: false,
    refetchInterval: 30_000,
  });
  const deliveryRows = [...new Map(deliveries.data?.pages.flatMap((page) => page.deliveries).map((delivery) => [delivery.id, delivery]) ?? []).values()];
  const queryClient = useQueryClient();

  useEffect(() => { track("settings_opened"); }, []);

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试");
    } finally {
      setBusy(null);
    }
  };

  const handleCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = channelKey.trim();
    if (!target || busy !== null) return;
    void run("create", async () => {
      await createNotificationChannel({ channel: channelKind, target, minLevel: "triggered" });
      track("channel_added", { channel: channelKind });
      setChannelKey("");
      setNotice(`${CHANNEL_LABELS[channelKind]}已添加。请发送测试提醒，确认手机可以收到。`);
      await channels.refetch();
    });
  };

  const handleTest = (channel: NotificationChannelRow) => {
    void run(`test:${channel.id}`, async () => {
      await testNotificationChannel({ channel: channel.channel, target: channel.target });
      track("channel_test_sent", { channel: channel.channel });
      await channels.refetch();
      setNotice(channel.channel === "serverchan"
        ? "Server酱已接受测试提醒，请在微信服务号会话里确认是否收到。"
        : "Bark 已接受测试提醒，请在手机上确认是否收到。");
    });
  };

  const handleToggle = (channel: NotificationChannelRow) => {
    void run(`toggle:${channel.id}`, async () => {
      await updateNotificationChannel(channel.id, { enabled: !channel.enabled });
      setNotice(channel.enabled ? "该通知渠道已暂停。" : "该通知渠道已启用。");
      await channels.refetch();
    });
  };

  const handleLevel = (channel: NotificationChannelRow, minLevel: ChannelDraft["minLevel"]) => {
    void run(`level:${channel.id}`, async () => {
      await updateNotificationChannel(channel.id, { minLevel });
      await channels.refetch();
    });
  };

  const handleDelete = (channel: NotificationChannelRow) => {
    void run(`delete:${channel.id}`, async () => {
      await deleteNotificationChannel(channel.id);
      setNotice("通知渠道已删除。");
      await channels.refetch();
      void queryClient.invalidateQueries({ queryKey: [...dashboardKeys.all, "notificationDeliveries"] });
    });
  };

  const secureContext = typeof window === "undefined" || window.isSecureContext;
  let browserStatus: string;
  let browserHelp: string;
  if (!secureContext) {
    browserStatus = "当前地址无法开启浏览器提醒";
    browserHelp = "请通过 HTTPS 或本机 localhost 打开看板，再开启浏览器权限。";
  } else if (permission === "denied") {
    browserStatus = "浏览器提醒权限已拒绝";
    browserHelp = "请在浏览器的网站权限设置中允许通知，再重新打开看板。";
  } else if (permission === "unsupported") {
    browserStatus = "当前浏览器不支持系统提醒";
    browserHelp = "站内提醒仍会保存在提醒中心。";
  } else {
    browserStatus = permission === "granted" ? "浏览器提醒已开启" : "尚未开启浏览器提醒";
    browserHelp = "保持看板页面打开时，系统可以在浏览器中显示提醒。";
  }

  return (
    <Modal title="设置" titleId="settings-title" panelClassName="settings-panel" onClose={onClose}>
      <p className="settings-intro">通过微信服务号或 Bark 接收股息提醒，关闭看板后也可接收。</p>
      {error && <p className="auth-error modal-level-error" role="alert">{error}</p>}
      {notice && <p className="action-notice" role="status">{notice}</p>}

      <section className="settings-section" aria-labelledby="channels-heading">
        <div className="settings-section-heading"><h3 id="channels-heading">通知渠道</h3><span>默认只推送达到目标的提醒</span></div>
        {isDemo ? <p className="feed-empty">登录后即可配置通知渠道。</p> : channels.isError ? (
          <SectionError message="暂时无法读取通知渠道。" onRetry={() => void channels.refetch()} />
        ) : channels.isPending ? (
          <p className="feed-empty" role="status"><LoaderCircle size={15} className="spin" /> 正在读取渠道…</p>
        ) : (
          <>
            {channels.data.length === 0 ? <p className="feed-empty">还没有通知渠道。添加后可发送一条测试提醒。</p> : (
              <div className="channel-list">
                {channels.data.map((channel) => {
                  const supported = channel.channel === "bark" ||
                    (channel.channel === "serverchan" && serverChanSendKeySchema.safeParse(channel.target).success);
                  return (
                    <div className="channel-row" key={channel.id}>
                      <div className="channel-main">
                        <strong>{CHANNEL_LABELS[channel.channel]}</strong>
                        <span>{maskTarget(channel.target)}</span>
                        <em className={supported && channel.enabled ? "channel-on" : "channel-off"}>
                          {supported ? (channel.enabled ? channel.confirmedAt ? "手机已确认收到" : "手机尚未验证" : "已暂停") : "当前不可用"}
                        </em>
                      </div>
                      <div className="channel-actions">
                        {supported && (
                          <>
                            {channel.channel === "bark" && <select
                              aria-label={`Bark ${maskTarget(channel.target)} 的提醒范围`}
                              value={channel.minLevel}
                              disabled={busy !== null}
                              onChange={(event) => handleLevel(channel, event.target.value as ChannelDraft["minLevel"])}
                            >
                              <option value="triggered">仅达到目标</option>
                              <option value="approaching">含接近目标</option>
                            </select>}
                            <button className="outline-button" type="button" disabled={busy !== null} onClick={() => handleTest(channel)}>
                              {busy === `test:${channel.id}` ? "发送中…" : <><Send size={13} />发送测试</>}
                            </button>
                            {channel.testedAt && !channel.confirmedAt && channel.enabled && <button className="outline-button" type="button" disabled={busy !== null}
                              onClick={() => void run(`confirm:${channel.id}`, async () => {
                                await confirmNotificationChannel(channel.id); await channels.refetch();
                                track("channel_receipt_confirmed", { channel: channel.channel });
                                setNotice("已记录你确认手机收到测试提醒。站内与手机提醒均已准备就绪。");
                              })}>我已在手机收到</button>}
                            <button className="text-button" type="button" disabled={busy !== null} onClick={() => handleToggle(channel)}>
                              {channel.enabled ? "暂停" : "启用"}
                            </button>
                          </>
                        )}
                        <button className="text-button" type="button" aria-label={`删除 ${CHANNEL_LABELS[channel.channel]} ${maskTarget(channel.target)}`} disabled={busy !== null} onClick={() => handleDelete(channel)}>删除</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <form className="modal-form channel-form" onSubmit={handleCreate}>
              <label className="channel-kind">接收方式
                <select value={channelKind} disabled={busy !== null} onChange={(event) => {
                  setChannelKind(event.target.value as ConfigurableChannel);
                  setChannelKey("");
                  setError(null);
                  setNotice(null);
                }}>
                  <option value="serverchan">微信（Server酱 Turbo）</option>
                  <option value="bark">Bark（iOS）</option>
                </select>
              </label>
              <label>{channelKind === "serverchan" ? "Server酱 Turbo SendKey" : "Bark 设备密钥"}
                <input
                  type="password"
                  autoComplete="off"
                  aria-describedby="channel-key-help"
                  value={channelKey}
                  onChange={(event) => setChannelKey(event.target.value)}
                  placeholder={channelKind === "serverchan" ? "粘贴以 SCT 开头的 SendKey" : "粘贴 Bark 设备密钥"}
                  disabled={busy !== null}
                  required
                  maxLength={512}
                />
              </label>
              <button className="primary-button" type="submit" disabled={busy !== null || !channelKey.trim()}>
                {busy === "create" ? "正在添加…" : channelKind === "serverchan" ? "添加微信" : "添加 Bark"}
              </button>
              <p className="channel-key-help" id="channel-key-help">
                {channelKind === "serverchan" ? <>
                  在 <a href="https://sct.ftqq.com/sendkey/" target="_blank" rel="noreferrer">Server酱 Turbo</a> 用微信登录并复制 SendKey。
                  在 Server酱选用「微信服务号」通道并关注对应服务号。提醒内容将由 Server酱转发。
                </> : "在 iPhone 的 Bark 应用中打开推送地址。若地址为 https://api.day.app/ABC123，请填写 ABC123。"}
              </p>
            </form>
          </>
        )}
      </section>

      <section className="settings-section" aria-labelledby="browser-notifications-heading">
        <div className="settings-section-heading"><h3 id="browser-notifications-heading">浏览器提醒</h3></div>
        <div className="notification-status"><Bell size={18} /><div><strong>{browserStatus}</strong><span>{browserHelp}</span></div></div>
        {secureContext && permission === "default" && (
          <button className="outline-button" type="button" disabled={busy !== null} onClick={() => void run("browser", async () => {
            await onRequestPermission();
            track("browser_notification_requested");
          })}>开启浏览器提醒</button>
        )}
      </section>

      <section className="settings-section" aria-labelledby="delivery-heading">
        <div className="settings-section-heading"><h3 id="delivery-heading">投递记录</h3><span>渠道受理不代表手机已阅读</span></div>
        {!isDemo && <div className="delivery-toolbar">
          <label>记录类型<select value={deliveryFilter} onChange={(event) => setDeliveryFilter(event.target.value as DeliveryFilter)} aria-label="投递记录筛选">
            <option value="all">全部记录</option><option value="attention">失败与未投递</option>
            <option value="pending">待发送</option><option value="sending">发送中</option><option value="sent">渠道已受理</option>
            <option value="failed">等待自动重试</option><option value="dead">发送失败</option><option value="skipped">未投递</option>
          </select></label>
          <button className="text-button" type="button" disabled={deliveries.isFetching} onClick={() => void deliveries.refetch()}>{deliveries.isFetching ? "更新中…" : "刷新记录"}</button>
        </div>}
        {isDemo ? <p className="feed-empty">演示模式没有实际投递。</p> : deliveries.isError && !deliveries.data ? (
          <SectionError message="暂时无法读取投递记录。" onRetry={() => void deliveries.refetch()} />
        ) : deliveries.isPending ? (
          <p className="feed-empty" role="status"><LoaderCircle size={15} className="spin" /> 正在读取记录…</p>
        ) : deliveryRows.length === 0 ? <p className="feed-empty">{deliveryFilter === "all" ? "暂无投递记录。" : "暂无符合筛选的投递记录。"}</p> : (
          <div className="delivery-list">
            {deliveryRows.map((delivery) => (
              <div className="delivery-row delivery-record" key={delivery.id}>
                <div className="delivery-record-main"><strong>{delivery.stockName ?? "股息提醒"}{delivery.levelName ? ` · ${delivery.levelName}` : ""} · {CHANNEL_LABELS[delivery.channel]}</strong>
                <em className={`delivery-${delivery.status}`}>{delivery.statusLabel ?? DELIVERY_LABELS[delivery.status]}</em></div>
                <div className="delivery-record-meta"><span>{formatFullDateTime(delivery.sentAt ?? delivery.createdAt)}</span>
                <span>尝试 {delivery.attempts} / {delivery.maxAttempts} 次{delivery.status === "failed" && delivery.canRetry ? ` · 下次 ${formatFullDateTime(delivery.nextAttemptAt)}` : ""}</span></div>
                {delivery.lastError && <small className="delivery-error">{delivery.lastError.replace(/SCT[A-Za-z0-9_-]+/g, "[密钥已隐藏]").replace(/https?:\/\/\S+/g, "[渠道地址]")}</small>}
                {!delivery.canRetry && delivery.retryUnavailableReason && ["dead", "failed", "skipped"].includes(delivery.status) && <span className="delivery-retry-reason">{delivery.retryUnavailableReason}</span>}
                {delivery.canRetry && <button type="button" className="outline-button" disabled={busy !== null}
                  onClick={() => void run(`retry:${delivery.id}`, async () => { await retryDelivery(delivery.id); await deliveries.refetch(); setNotice("已加入重试队列，请稍后查看结果。"); })}>重试投递</button>}
              </div>
            ))}
          </div>
        )}
        {!isDemo && deliveries.isError && deliveries.data && <SectionError message="记录更新未成功，已保留当前列表。" onRetry={() => void (deliveries.isFetchNextPageError ? deliveries.fetchNextPage() : deliveries.refetch())} />}
        {!isDemo && deliveries.hasNextPage && !deliveries.isError && <div className="delivery-pagination"><button type="button" className="outline-button" disabled={deliveries.isFetching} onClick={() => void deliveries.fetchNextPage()}>{deliveries.isFetchingNextPage ? "读取中…" : "加载更多记录"}</button></div>}
      </section>

      <details className="settings-advanced" onToggle={(event) => setShowStatus(event.currentTarget.open)}>
        <summary>后台运行详情</summary>
        {showStatus && <SystemStatusSection isDemo={isDemo} />}
      </details>

      <div className="modal-actions"><button className="primary-button" type="button" onClick={onClose}>完成</button></div>
    </Modal>
  );
}
