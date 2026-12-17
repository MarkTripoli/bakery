import type { PgTransactionClient } from "../../platform/database.ts";
import type {
  LabelRuleItem,
  WorkflowTriggerOutcome,
} from "../agents/label-rule-apply.ts";
import { fireStart, type StartFiringOutcome } from "./start-firing.ts";
import { liveStartsFor } from "./start-match.ts";

export const LABELED_EVENT_KIND = "work_item.labeled";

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
  }>,
): Promise<WorkflowTriggerOutcome> {
  const { organizationId, item, workflow } = request;
  if (item.repositoryId === null) {
    return { fired: false, outcome: "no_repository" };
  }
  const starts = (await liveStartsFor(transaction, organizationId, {
    kind: LABELED_EVENT_KIND,
    fields: item.eventFields ?? {},
  })).filter((start) => start.workflowId === workflow);
  if (starts.length === 0) return { fired: false, outcome: "no_live_start" };
  const firedAt = new Date();
  const outcomes: StartFiringOutcome[] = [];
  for (const start of starts) {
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
  const names = [...new Set(outcomes.map(outcomeName))];
  return {
    fired: outcomes.some((outcome) => outcome.result === "started"),
    outcome: names.join(","),
  };
}
