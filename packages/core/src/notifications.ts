import { serverChanSendKeySchema } from "@dividend-radar/contracts";

// Persisted cancellation reason also prevents an undo/manual retry from reviving old pushes.
export const DISMISSED_DELIVERY_REASON = "提醒已忽略，停止旧提醒投递";

export type BarkLevel = "active" | "timeSensitive" | "passive" | "critical";

export interface NotificationPayload {
  title: string;
  body: string;
  level?: BarkLevel;
  group?: string;
  url?: string;
}

export interface NotificationProvider {
  send(notification: NotificationPayload): Promise<void>;
}

export type NotificationFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface BarkNotificationOptions {
  baseUrl?: string;
  fetcher?: NotificationFetcher;
  timeoutMs?: number;
}

export class NotificationProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`bark: ${message}`, options);
    this.name = "NotificationProviderError";
  }
}

const DEFAULT_BASE_URL = "https://api.day.app";
const DEFAULT_TIMEOUT_MS = 5000;

function normalizeBaseUrl(baseUrl: string): string {
  let parsed: URL;

  try {
    parsed = new URL(baseUrl);
  } catch (error) {
    throw new NotificationProviderError("baseUrl is invalid", { cause: error });
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new NotificationProviderError("baseUrl must use HTTP or HTTPS");
  }

  return baseUrl.replace(/\/+$/, "");
}

function validatePayload(notification: NotificationPayload): void {
  if (!notification.title.trim()) {
    throw new NotificationProviderError("title must not be empty");
  }

  if (!notification.body.trim()) {
    throw new NotificationProviderError("body must not be empty");
  }
}

function buildBarkPayload(notification: NotificationPayload): Record<string, string> {
  const payload: Record<string, string> = {
    title: notification.title,
    body: notification.body,
  };

  if (notification.level) {
    payload.level = notification.level;
  }
  if (notification.group) {
    payload.group = notification.group;
  }
  if (notification.url) {
    payload.url = notification.url;
  }

  return payload;
}

async function assertBarkResponse(response: Response): Promise<void> {
  let responseBody: string;

  try {
    responseBody = await response.text();
  } catch (error) {
    throw new NotificationProviderError("response could not be read", { cause: error });
  }

  if (!response.ok) {
    throw new NotificationProviderError(`HTTP ${response.status}`);
  }

  if (!responseBody.trim()) {
    return;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(responseBody);
  } catch (error) {
    throw new NotificationProviderError("response was not valid JSON", { cause: error });
  }

  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "code" in parsed &&
    typeof parsed.code === "number" &&
    parsed.code !== 200
  ) {
    throw new NotificationProviderError(`Bark rejected notification with code ${parsed.code}`);
  }
}

export class BarkNotificationProvider implements NotificationProvider {
  private readonly endpoint: string;
  private readonly fetcher: NotificationFetcher;
  private readonly timeoutMs: number;

  constructor(deviceKey: string, options: BarkNotificationOptions = {}) {
    if (!deviceKey.trim()) {
      throw new NotificationProviderError("device key must not be empty");
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new NotificationProviderError("timeoutMs must be a positive integer");
    }

    const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);

    this.endpoint = `${baseUrl}/${encodeURIComponent(deviceKey)}`;
    this.fetcher = options.fetcher ?? fetch;
    this.timeoutMs = timeoutMs;
  }

  async send(notification: NotificationPayload): Promise<void> {
    validatePayload(notification);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildBarkPayload(notification)),
        signal: controller.signal,
      });

      await assertBarkResponse(response);
    } catch (error) {
      if (error instanceof NotificationProviderError) {
        throw error;
      }

      throw new NotificationProviderError("request failed", { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }
}

export class ServerChanNotificationProvider implements NotificationProvider {
  private readonly endpoint: string;

  constructor(sendKey: string, private readonly fetcher: NotificationFetcher = fetch) {
    const key = serverChanSendKeySchema.safeParse(sendKey);
    if (!key.success) throw new Error("Server酱 Turbo SendKey 格式无效");
    this.endpoint = `https://sctapi.ftqq.com/${encodeURIComponent(key.data)}.send`;
  }

  async send(notification: NotificationPayload): Promise<void> {
    const title = Array.from(notification.title.replace(/\s+/g, " ").trim()).slice(0, 32).join("");
    if (!title) throw new Error("微信提醒标题不能为空");

    const body = new URLSearchParams({ title, desp: notification.body });
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint, {
        method: "POST",
        body,
        redirect: "error",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw new Error("Server酱连接失败");
    }
    if (!response.ok) throw new Error(`Server酱返回 HTTP ${response.status}`);

    const result: { code?: unknown } | null = await response.json().catch(() => null);
    if (result?.code === 0) return;
    if (typeof result?.code === "number") throw new Error(`Server酱拒绝投递（代码 ${result.code}）`);
    throw new Error("Server酱响应无效");
  }
}
