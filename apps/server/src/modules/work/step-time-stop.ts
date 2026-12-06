import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  cancelQueuedJobsOfRun,
  enqueueWorkerControlCommand,
} from "../execution/coordination.ts";
import { wholeUnitDuration } from "./working-time-stop.ts";

export const STEP_TIME_EXHAUSTED_OUTCOME = "step_time_exhausted";

function plainStepName(stepId: string): string {
  const words = stepId.replace(/[._-]+/g, " ").trim().toLowerCase();
  const name = words === "" ? "step" : words;
  return name[0]!.toUpperCase() + name.slice(1);
}

export function stepTimeStopReason(stepId: string, limitMs: number): string {
  return `A step ran past its time limit. ${plainStepName(stepId)} had ${
    wholeUnitDuration(limitMs, "hour")
  }, so Bakery stopped the run. Read the step, then start a new run.`;
}

export async function cancelStepAttempts(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    stepId: string;
    attemptIds: readonly string[];
    reason: string;
    traceId: string;
  },
): Promise<void> {
  const idempotencyKey = `step-time-limit:${input.stepId}`;
  const requestDigest = await sha256Hex(canonicalJson({
    runId: input.runId,
    action: "cancel",
    reason: input.reason,
  }));
  for (const attemptId of input.attemptIds) {
    await enqueueWorkerControlCommand(transaction, {
      organizationId: input.organizationId,
      attemptId,
      action: "cancel",
      reason: input.reason,
      idempotencyKey,
      requestDigest,
      traceId: input.traceId,
    });
  }
  await cancelQueuedJobsOfRun(transaction, {
    organizationId: input.organizationId,
    runId: input.runId,
    traceId: input.traceId,
  });
}
