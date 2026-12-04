/**
 * DPS 统一展示两位小数。自动计算与写库已按两位量化，这里额外兼容
 * 尚未刷新的历史值和演示数据中的多位小数，避免出现长尾小数。
 * 格式化不读取当前时间，服务端渲染与客户端 hydration 结果一致。
 */
export function formatDps(value: string | number | null): string {
  if (value === null || value === "") return "暂无";
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(2) : "暂无";
}
