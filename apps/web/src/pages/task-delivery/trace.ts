import type { RunDeliveryResponse } from "../../api/client.ts";

export type DeliveryAction = RunDeliveryResponse["allowedActions"][number];

export type TracePart =
  | Readonly<{ kind: "issue"; key: string; url: string }>
  | Readonly<{ kind: "pullRequest"; number: number; url: string }>
  | Readonly<{ kind: "merged"; sha: string }>
  | Readonly<{
    kind: "running";
    environment: NonNullable<RunDeliveryResponse["deployment"]>["environment"];
  }>;

export type DeliveryTrace = Readonly<{
  path: readonly TracePart[];
  actions: ReadonlySet<DeliveryAction>;
  unknownEvidence: boolean;
  rollback: Readonly<{ previousRevision: string | null }> | null;
}>;

const KNOWN_EVIDENCE: readonly RegExp[] = [
  /^no_decision$/,
  /^decision_stop:/,
  /^decision_repair_pending$/,
  /^candidate_moved$/,
  /^phases_remaining$/,
  /^checks_blocked$/,
  /^review_missing$/,
  /^run_step_failed:/,
  /^approval_/,
];

export function unknownEvidence(codes: readonly string[]): boolean {
  return codes.some((code) =>
    !KNOWN_EVIDENCE.some((known) => known.test(code))
  );
}

export function tracePath(trace: RunDeliveryResponse): readonly TracePart[] {
  const parts: TracePart[] = [];
  if (trace.issue !== null) {
    parts.push({ kind: "issue", key: trace.issue.key, url: trace.issue.url });
  }
  if (trace.pullRequest !== null) {
    parts.push({
      kind: "pullRequest",
      number: trace.pullRequest.providerNumber,
      url: trace.pullRequest.url,
    });
  }
  if (trace.merge.state === "merged" && trace.merge.mergedSha !== null) {
    parts.push({ kind: "merged", sha: trace.merge.mergedSha });
  }
  if (trace.deployment !== null && trace.deployment.health === "healthy") {
    parts.push({ kind: "running", environment: trace.deployment.environment });
  }
  return parts;
}

export function deliveryTrace(trace: RunDeliveryResponse): DeliveryTrace {
  return {
    path: tracePath(trace),
    actions: new Set(trace.allowedActions),
    unknownEvidence: unknownEvidence(trace.missingEvidence),
    rollback: trace.deployment === null || !trace.deployment.rollback.available
      ? null
      : { previousRevision: trace.deployment.rollback.previousRevision },
  };
}

export function mayDo(
  trace: DeliveryTrace | null,
  action: DeliveryAction,
  fallback: boolean,
): boolean {
  return trace === null ? fallback : trace.actions.has(action);
}
