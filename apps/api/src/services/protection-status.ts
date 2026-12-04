import { readFile } from "node:fs/promises";
import { join } from "node:path";

const definitions = [
  { id: "recovery", label: "自动恢复", success: "healthy", maxAge: 5 * 60_000 },
  { id: "backup", label: "本机自动备份", success: "backed_up", maxAge: 36 * 3600_000 },
  { id: "restore", label: "备份恢复验证", success: "verified", maxAge: 8 * 86400_000 },
] as const;
const labels: Record<string, string> = {
  healthy: "访问正常", backed_up: "备份已校验", verified: "恢复验证通过",
  paused: "维护暂停中", stopped: "服务已停止，等待人工确认", waiting: "等待网络或 Docker 就绪",
  starting: "服务启动中", suspect: "异常待复查", cooldown: "等待下次恢复尝试",
  degraded: "依赖服务异常", recovering: "正在自动恢复", failed: "执行失败，请检查运行日志",
};
const iso = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

/** Exposes only fixed status fields, never backup paths, keys or raw exception messages. */
export async function protectionStatus(directory = process.env.RADAR_OPS_STATUS_DIR, now = Date.now()) {
  return Promise.all(definitions.map(async (definition) => {
    let record: Record<string, unknown> = {};
    try {
      if (directory) record = JSON.parse(await readFile(join(directory, `${definition.id}.json`), "utf8"));
      if (!record || typeof record !== "object") record = {};
    } catch { /* Missing or invalid status must never report success. */ }
    const checkedAt = iso(record.checkedAt);
    const lastSuccessAt = iso(record.lastSuccessAt);
    const status = typeof record.status === "string" && record.status in labels ? record.status : "unknown";
    const ageAt = definition.id === "recovery" ? checkedAt : lastSuccessAt;
    const stale = !ageAt || now - Date.parse(ageAt) > definition.maxAge || Date.parse(ageAt) > now + 60_000;
    const attention = stale || status !== definition.success;
    return { id: definition.id, label: definition.label, checkedAt, lastSuccessAt, attention,
      status: stale && status === definition.success ? "stale" : status,
      message: stale && status === definition.success ? "已超过预期检查时间，请检查定时任务"
        : labels[status] ?? "尚未取得运行记录" };
  }));
}
