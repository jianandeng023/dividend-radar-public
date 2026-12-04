import { Decimal } from "decimal.js";
import type { AlertState } from "./database.ts";
import type { DecimalInput } from "./dividend.ts";

export type AlertNotification = "approaching" | "triggered";

export interface AlertLevelConfig {
  targetYield: DecimalInput;
  approachEnabled?: boolean;
  approachWindow?: DecimalInput;
  rearmGap?: DecimalInput;
}

export interface AlertTransition {
  previousState: AlertState;
  state: AlertState;
  notification: AlertNotification | null;
  currentYield: Decimal;
  targetYield: Decimal;
  approachThreshold: Decimal | null;
  rearmThreshold: Decimal;
}

const DEFAULT_APPROACH_WINDOW = "0.0015";
const DEFAULT_REARM_GAP = "0.0015";
const ALERT_STATES: readonly AlertState[] = ["waiting", "approaching", "triggered", "rearmed"];

function toFiniteNonNegativeDecimal(value: DecimalInput, fieldName: string): Decimal {
  const decimal = new Decimal(value);

  if (!decimal.isFinite() || decimal.lt(0)) {
    throw new RangeError(`${fieldName}: must be a finite non-negative value`);
  }

  return decimal;
}

function toPositiveDecimal(value: DecimalInput, fieldName: string): Decimal {
  const decimal = toFiniteNonNegativeDecimal(value, fieldName);

  if (decimal.isZero()) {
    throw new RangeError(`${fieldName}: must be greater than zero`);
  }

  return decimal;
}

function validateState(state: AlertState): void {
  if (!ALERT_STATES.includes(state)) {
    throw new RangeError(`state: unsupported alert state ${state}`);
  }
}

function validateWindow(window: Decimal, targetYield: Decimal, fieldName: string): void {
  if (window.gte(targetYield)) {
    throw new RangeError(`${fieldName}: must be smaller than targetYield`);
  }
}

function defaultGap(targetYield: Decimal, configuredDefault: string): Decimal {
  const gap = new Decimal(configuredDefault);
  return gap.lt(targetYield) ? gap : targetYield.div(2);
}

export function transitionAlertState(
  previousState: AlertState,
  currentYield: DecimalInput,
  config: AlertLevelConfig,
): AlertTransition {
  validateState(previousState);

  const current = toFiniteNonNegativeDecimal(currentYield, "currentYield");
  const target = toPositiveDecimal(config.targetYield, "targetYield");
  const approachEnabled = config.approachEnabled ?? false;
  const approachWindow = toFiniteNonNegativeDecimal(
    config.approachWindow ?? (approachEnabled ? defaultGap(target, DEFAULT_APPROACH_WINDOW) : "0"),
    "approachWindow",
  );
  const rearmGap = toPositiveDecimal(config.rearmGap ?? defaultGap(target, DEFAULT_REARM_GAP), "rearmGap");

  validateWindow(approachWindow, target, "approachWindow");

  if (rearmGap.gte(target)) {
    throw new RangeError("rearmGap: must be smaller than targetYield");
  }

  const approachThreshold = approachEnabled ? target.minus(approachWindow) : null;
  const rearmThreshold = target.minus(rearmGap);
  let state: AlertState = previousState;
  let notification: AlertNotification | null = null;

  switch (previousState) {
    case "waiting":
      if (current.gte(target)) {
        state = "triggered";
        notification = "triggered";
      } else if (approachThreshold && current.gte(approachThreshold)) {
        state = "approaching";
        notification = "approaching";
      }
      break;
    case "approaching":
      if (current.gte(target)) {
        state = "triggered";
        notification = "triggered";
      } else if (!approachThreshold || current.lt(approachThreshold)) {
        state = "waiting";
      }
      break;
    case "triggered":
      if (current.lt(rearmThreshold)) {
        state = "rearmed";
      }
      break;
    case "rearmed":
      if (current.gte(target)) {
        state = "triggered";
        notification = "triggered";
      }
      break;
  }

  return {
    previousState,
    state,
    notification,
    currentYield: current,
    targetYield: target,
    approachThreshold,
    rearmThreshold,
  };
}
