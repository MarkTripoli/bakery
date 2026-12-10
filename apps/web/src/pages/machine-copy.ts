import { isStartFreshRefusal } from "./step-reason.ts";

type StepFacts = Readonly<{ output?: unknown; error?: unknown }>;

function text(value: unknown, key: string): string | undefined {
  const field = value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
  return typeof field === "string" ? field : undefined;
}

function committed(step: StepFacts): boolean {
  const base = text(step.output, "baseSha");
  const head = text(step.output, "headSha");
  return base !== undefined && head !== undefined && base !== head;
}

function refusedToClear(step: StepFacts): boolean {
  const code = text(step.error, "code");
  return code !== undefined && isStartFreshRefusal(code);
}

export function holdsEarlierChange(steps: readonly StepFacts[]): boolean {
  return steps.some((step) => committed(step) || refusedToClear(step));
}
