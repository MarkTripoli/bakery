export type PlanGateChoice = Readonly<{
  presetId?: string;
  agentId?: string;
  workerHostId?: string;
}>;

const CHOICE_FIELDS = ["presetId", "agentId", "workerHostId"] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function filledChoice(
  source: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    CHOICE_FIELDS.flatMap((field) => {
      const value = source[field];
      return typeof value === "string" && value !== "" ? [[field, value]] : [];
    }),
  );
}

export function planGateChoice(policy: unknown): PlanGateChoice {
  return isRecord(policy) ? filledChoice(policy) : {};
}

export function planGatePolicy(
  choice: Readonly<{ presetId: string; agentId: string; workerHostId: string }>,
): Readonly<Record<string, string>> {
  return { plan: "human_approval", ...filledChoice(choice) };
}
