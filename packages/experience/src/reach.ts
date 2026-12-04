export type SignalLevel = "triggered" | "approaching" | "system";

export interface ChannelRule {
  channel: string;
  minLevel: "approaching" | "triggered";
}

/** Strong signals go out-of-app; weak signals stay in the app so they do not drown out real ones. */
export function shouldDeliver(level: SignalLevel, rule: ChannelRule): boolean {
  if (level === "system") return false;
  if (level === "triggered") return true;
  return rule.minLevel === "approaching";
}

export function groupDeliveries<T extends { channel: string; minLevel: "approaching" | "triggered" }>(
  level: SignalLevel,
  rules: readonly T[],
): T[] {
  return rules.filter((rule) => shouldDeliver(level, rule));
}
