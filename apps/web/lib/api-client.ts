export type { AppUser } from "@dividend-radar/contracts";
import type { AppUser } from "@dividend-radar/contracts";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly payload: Readonly<Record<string, unknown>> | null = null) {
    super(message);
  }
}

export type ApiTransportFailure = "timeout" | "network" | "cancelled";

export class ApiTransportError extends ApiError {
  readonly resultMayHaveBeenSaved: boolean;
  constructor(readonly reason: ApiTransportFailure, isWrite: boolean) {
    const prefix = reason === "timeout" ? "请求超时" : reason === "cancelled" ? "请求已取消" : "网络连接中断";
    super(`${prefix}。${isWrite ? "操作可能已完成，请先查询或刷新核对结果，勿重复新建记录。" : "请检查网络后重试。"}`, 0);
    this.name = "ApiTransportError";
    this.resultMayHaveBeenSaved = isWrite;
  }
}

export interface ApiRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export const API_TIMEOUT_MS = 20_000;

/** The deadline includes reading the response body. Writes are never replayed here. */
async function request<T>(path: string, method: string, body: unknown, options: ApiRequestOptions, read: (response: Response) => Promise<T>): Promise<T> {
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (options.signal?.aborted) throw new ApiTransportError("cancelled", false);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    const abort = (reason: ApiTransportFailure) => {
      reject(new ApiTransportError(reason, isWrite));
      controller.abort();
    };
    onAbort = () => abort("cancelled");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => abort("timeout"), options.timeoutMs ?? API_TIMEOUT_MS);
  });
  try {
    return await Promise.race([cancelled, (async () => {
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const payload = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
        throw new ApiError(typeof payload?.error === "string" ? payload.error : "请求失败，请稍后重试", response.status, payload);
      }
      return read(response);
    })()]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiTransportError("network", isWrite);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  }
}

export function apiRequest<T>(path: string, method = "GET", body?: unknown, options: ApiRequestOptions = {}): Promise<T> {
  return request(path, method, body, options, async (response) => response.status === 204 ? undefined as T : response.json() as Promise<T>);
}

export function apiRequestBlob(path: string, options: ApiRequestOptions = {}): Promise<Blob> {
  return request(path, "GET", undefined, options, (response) => response.blob());
}

export async function currentUser(): Promise<AppUser | null> {
  try {
    return (await apiRequest<{ user: AppUser }>("/api/auth/session")).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function signIn(email: string, password: string): Promise<AppUser> {
  return (await apiRequest<{ user: AppUser }>("/api/auth/login", "POST", { email, password })).user;
}

export async function signUp(email: string, password: string): Promise<void> {
  await apiRequest("/api/auth/register", "POST", { email, password });
}

export async function signOut(): Promise<void> {
  await apiRequest("/api/auth/logout", "POST");
}

export async function updateProfile(input: { displayName: string | null; avatar?: string | null }): Promise<AppUser> {
  return (await apiRequest<{ user: AppUser }>("/api/profile", "PATCH", input)).user;
}
