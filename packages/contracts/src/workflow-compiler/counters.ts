export const WORKFLOW_COUNTER_KEYS = Object.freeze(
  ["open_pull_requests", "items_held", "items_waiting_people"] as const,
);

export type WorkflowCounterKey = (typeof WORKFLOW_COUNTER_KEYS)[number];

export type WorkflowCounter = Readonly<{
  key: WorkflowCounterKey;
  scope: "team" | "seat";
  type: "integer";
}>;

export const WORKFLOW_COUNTERS: readonly WorkflowCounter[] = Object.freeze(
  WORKFLOW_COUNTER_KEYS.map((key) => ({
    key,
    scope: "team" as const,
    type: "integer" as const,
  })),
);

export function isWorkflowCounterKey(
  value: unknown,
): value is WorkflowCounterKey {
  return (WORKFLOW_COUNTER_KEYS as readonly unknown[]).includes(value);
}
