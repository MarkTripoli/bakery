import { StandardError } from "@bakery/contracts/http";
import {
  type WorkflowSemanticDocument,
  workflowWorstCase,
} from "@bakery/contracts/workflow-compiler";
import { parseMicroUsd } from "./budget.ts";

export function toolCostCeilingMicroUsd(
  document: WorkflowSemanticDocument,
): bigint {
  const ceiling = workflowWorstCase(document).costUsd;
  return ceiling <= 0 ? 0n : parseMicroUsd(ceiling.toFixed(6), "max_cost");
}

export function assertBudgetCoversToolCosts(
  document: WorkflowSemanticDocument,
  budgetLimitUsd: string,
): void {
  if (
    parseMicroUsd(budgetLimitUsd, "budget_limit") <
      toolCostCeilingMicroUsd(document)
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "budget_below_reservation" },
    });
  }
}
