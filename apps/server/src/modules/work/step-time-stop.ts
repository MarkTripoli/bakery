import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  cancelQueuedJobsOfRun,
  enqueueWorkerControlCommand,
} from "../execution/coordination.ts";

export const STEP_TIME_EXHAUSTED_OUTCOME = "step_time_exhausted";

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

export type StepTimeRace<T> =
  | Readonly<{ kind: "finished"; value: T }>
  | Readonly<{ kind: "overran"; elapsedMs: number; finished: Promise<T> }>;

export async function raceStepTimeLimit<T>(
  work: Promise<T>,
  limitMs: number | undefined,
): Promise<StepTimeRace<T>> {
  if (limitMs === undefined) return { kind: "finished", value: await work };
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => resolve("expired"), limitMs);
  });
  try {
    const first = await Promise.race([
      work.then((value) => ({ value })),
      expired,
    ]);
    if (first === "expired") {
      return {
        kind: "overran",
        elapsedMs: Date.now() - startedAt,
        finished: work,
      };
    }
    return { kind: "finished", value: first.value };
  } finally {
    clearTimeout(timer);
  }
}
