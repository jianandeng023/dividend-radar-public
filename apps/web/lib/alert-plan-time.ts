import type { AlertResolution } from "@dividend-radar/contracts";

/** datetime-local uses the browser's timezone; keep the original instant on note-only edits. */
export function alertPlanInput(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function alertPlanUpdate(resolution: AlertResolution, input: string, original?: string | null): string | null | undefined {
  if (resolution !== "later") return null;
  // Omission preserves server state and sub-minute precision when only the note changes.
  if (input === alertPlanInput(original)) return undefined;
  if (!input) return null;
  const date = new Date(input);
  if (!Number.isFinite(date.getTime()) || alertPlanInput(date.toISOString()) !== input) {
    throw new Error("计划处理时间无效，请重新选择。");
  }
  return date.toISOString();
}
