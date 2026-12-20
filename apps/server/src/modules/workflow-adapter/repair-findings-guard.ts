export const REPAIR_FINDINGS_MISSING_CODE = "repair_findings_missing";

type AskedStep = Readonly<{
  kind: string;
  key: string;
  action?: string;
  input?: unknown;
}>;

function nonEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function givenFindings(input: unknown): unknown {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>).findings
    : undefined;
}

export function repairStepWithoutFindings(
  asked: readonly AskedStep[],
  delivery: unknown,
): AskedStep | undefined {
  const latestBlocking = delivery !== null && typeof delivery === "object" &&
      !Array.isArray(delivery)
    ? (delivery as Record<string, unknown>).blockingFindings
    : undefined;
  if (!nonEmptyList(latestBlocking)) return undefined;
  return asked.find((step) =>
    step.kind === "action" && step.action === "harness.repair" &&
    Array.isArray(givenFindings(step.input)) &&
    !nonEmptyList(givenFindings(step.input))
  );
}
