export type OnboardingStep = "add_stock" | "await_dps" | "set_level";

export const ONBOARDING_STEPS: ReadonlyArray<{ id: OnboardingStep; title: string; description: string }> = [
  { id: "add_stock", title: "添加第一只自选股", description: "输入代码或名称，系统会自动带入行情。" },
  { id: "await_dps", title: "等待自动分红数据", description: "每股分红由系统抓取，不需要你填写。" },
  { id: "set_level", title: "设置第一个买入档位", description: "填目标股息率，系统反算参考买入价。" },
];

export interface OnboardingProgress {
  completed: OnboardingStep[];
  current: OnboardingStep | null;
  percent: number;
  isComplete: boolean;
}

export function evaluateOnboarding(input: {
  stockCount: number;
  dpsReadyCount: number;
  levelReadyCount: number;
}): OnboardingProgress {
  const completed: OnboardingStep[] = [];
  if (input.stockCount > 0) completed.push("add_stock");
  if (input.dpsReadyCount > 0) completed.push("await_dps");
  if (input.levelReadyCount > 0) completed.push("set_level");

  const current = ONBOARDING_STEPS.find((step) => !completed.includes(step.id))?.id ?? null;
  return {
    completed,
    current,
    percent: Math.round((completed.length / ONBOARDING_STEPS.length) * 100),
    isComplete: completed.length === ONBOARDING_STEPS.length,
  };
}
