import type { PgTransactionClient } from "../../platform/database.ts";
import type {
  LabelRuleItem,
  WorkflowTriggerOutcome,
} from "../agents/label-rule-apply.ts";
import { fireStart } from "./start-firing.ts";
import { liveStartsFor } from "./start-match.ts";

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
    kind: "work_item.labeled",
    fields: {},
  })).filter((start) => start.workflowId === workflow);
  const start = starts[0];
  if (start === undefined) return { fired: false, outcome: "no_live_start" };
  const outcome = await fireStart(
    transaction,
    organizationId,
    { scheduledAt: new Date() },
    { id: item.repositoryId },
    start,
  );
  return {
    fired: outcome.result === "started",
    outcome: outcome.code === undefined
      ? outcome.result
      : `${outcome.result}:${outcome.code}`,
  };
}
