import type { PgTransactionClient } from "../../platform/database.ts";
import type {
  LabelRuleItem,
  WorkflowTriggerOutcome,
} from "../agents/label-rule-apply.ts";
import { fireStart, type StartFiringOutcome } from "./start-firing.ts";
import { liveStartsFor } from "./start-match.ts";

export const LABELED_EVENT_KIND = "work_item.labeled";

export function startedStartKey(
  start: Readonly<{ versionId: string; startId: string }>,
): string {
  return `${start.versionId}/${start.startId}`;
}

function outcomeName(outcome: StartFiringOutcome): string {
  return outcome.code === undefined
    ? outcome.result
    : `${outcome.result}:${outcome.code}`;
}

export async function triggerLabelWorkflow(
  transaction: PgTransactionClient,
  request: Readonly<{
    organizationId: string;
    item: LabelRuleItem;
    workflow: string;
    startedStarts: readonly string[];
  }>,
): Promise<WorkflowTriggerOutcome> {
  const { organizationId, item, workflow, startedStarts } = request;
  if (item.repositoryId === null) {
    return { started: [], pending: true, outcome: "no_repository" };
  }
  const matching = (await liveStartsFor(transaction, organizationId, {
    kind: LABELED_EVENT_KIND,
    fields: item.eventFields ?? {},
  })).filter((start) => start.workflowId === workflow);
  if (matching.length === 0) {
    return { started: [], pending: true, outcome: "no_live_start" };
  }
  const remaining = matching.filter((start) =>
    !startedStarts.includes(startedStartKey(start))
  );
  if (remaining.length === 0) {
    return { started: [], pending: false, outcome: "already_started" };
  }
  const firedAt = new Date();
  const outcomes: StartFiringOutcome[] = [];
  for (const start of remaining) {
    outcomes.push(
      await fireStart(
        transaction,
        organizationId,
        { scheduledAt: firedAt },
        { id: item.repositoryId },
        start,
      ),
    );
  }
  const started = outcomes.filter((outcome) => outcome.result === "started")
    .map(startedStartKey);
  return {
    started,
    pending: started.length < remaining.length,
    outcome: [...new Set(outcomes.map(outcomeName))].join(","),
  };
}
