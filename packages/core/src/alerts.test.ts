import { describe, expect, it } from "vitest";
import { transitionAlertState, type AlertLevelConfig } from "./alerts.ts";

const config: AlertLevelConfig = {
  targetYield: "0.050",
  approachEnabled: true,
  approachWindow: "0.001",
  rearmGap: "0.0015",
};

describe("alert state machine", () => {
  it("stays waiting while the yield is outside the approach zone", () => {
    const result = transitionAlertState("waiting", "0.0489", config);

    expect(result.state).toBe("waiting");
    expect(result.notification).toBeNull();
    expect(result.approachThreshold?.toFixed(3)).toBe("0.049");
    expect(result.rearmThreshold.toFixed(4)).toBe("0.0485");
  });

  it("notifies once when entering and crossing the approach zone", () => {
    const approaching = transitionAlertState("waiting", "0.049", config);
    const stillApproaching = transitionAlertState("approaching", "0.0495", config);
    const triggered = transitionAlertState("approaching", "0.050", config);

    expect(approaching.state).toBe("approaching");
    expect(approaching.notification).toBe("approaching");
    expect(stillApproaching.state).toBe("approaching");
    expect(stillApproaching.notification).toBeNull();
    expect(triggered.state).toBe("triggered");
    expect(triggered.notification).toBe("triggered");
  });

  it("does not repeat a triggered notification until the rearm boundary is crossed", () => {
    const stillTriggered = transitionAlertState("triggered", "0.0485", config);
    const rearmed = transitionAlertState("triggered", "0.04849", config);
    const stillRearmed = transitionAlertState("rearmed", "0.0499", config);
    const triggeredAgain = transitionAlertState("rearmed", "0.050", config);

    expect(stillTriggered.state).toBe("triggered");
    expect(stillTriggered.notification).toBeNull();
    expect(rearmed.state).toBe("rearmed");
    expect(rearmed.notification).toBeNull();
    expect(stillRearmed.state).toBe("rearmed");
    expect(stillRearmed.notification).toBeNull();
    expect(triggeredAgain.state).toBe("triggered");
    expect(triggeredAgain.notification).toBe("triggered");
  });

  it("returns to waiting when an approaching yield leaves the approach zone", () => {
    const result = transitionAlertState("approaching", "0.048", config);

    expect(result.state).toBe("waiting");
    expect(result.notification).toBeNull();
  });

  it("supports disabling approach notifications", () => {
    const noApproach = transitionAlertState("waiting", "0.0495", {
      ...config,
      approachEnabled: false,
    });
    const directTrigger = transitionAlertState("waiting", "0.050", {
      ...config,
      approachEnabled: false,
    });

    expect(noApproach.state).toBe("waiting");
    expect(noApproach.notification).toBeNull();
    expect(noApproach.approachThreshold).toBeNull();
    expect(directTrigger.notification).toBe("triggered");
  });

  it("supports low targets whose default gap would be at least the target", () => {
    const lowTarget = { targetYield: "0.001", approachEnabled: true };
    const approaching = transitionAlertState("waiting", "0.0007", lowTarget);
    const triggered = transitionAlertState("approaching", "0.001", lowTarget);
    const stillTriggered = transitionAlertState("triggered", "0.0009", lowTarget);
    const rearmed = transitionAlertState("triggered", "0.0004", lowTarget);

    expect(approaching.notification).toBe("approaching");
    expect(triggered.notification).toBe("triggered");
    expect(stillTriggered.notification).toBeNull();
    expect(rearmed.state).toBe("rearmed");
    expect(transitionAlertState("rearmed", "0.001", lowTarget).notification).toBe("triggered");
    expect(transitionAlertState("waiting", "0.0015", { targetYield: "0.0015" }).notification).toBe("triggered");
  });

  it("rejects invalid thresholds and yields", () => {
    expect(() => transitionAlertState("waiting", "-0.01", config)).toThrow(RangeError);
    expect(() => transitionAlertState("waiting", "0.05", { ...config, targetYield: "0" })).toThrow(RangeError);
    expect(() => transitionAlertState("waiting", "0.05", { ...config, rearmGap: "0.05" })).toThrow(RangeError);
    expect(() => transitionAlertState("waiting", "0.05", { ...config, approachWindow: "0.05" })).toThrow(RangeError);
  });
});
