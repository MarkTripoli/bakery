import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type {
  ApiFailure,
  RepositoryResponse,
  SafeProblem,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { asyncKindForError, failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export type StartFailureKind =
  | "forbidden"
  | "conflict"
  | "offline"
  | "failed"
  | "noMachineLinked"
  | "noMachineReady"
  | "sourceUnreadable"
  | "sourceTooLarge"
  | "inspectionInFlight"
  | "baselineRequired"
  | "baselineStale"
  | "repositoryUnavailable"
  | "other";

export type StartFailure = Readonly<{
  kind: StartFailureKind;
  requestId: string | null;
  runningCheckId?: string;
}>;

const REFUSAL_REASONS: Readonly<Record<string, StartFailureKind>> = {
  no_machine_linked: "noMachineLinked",
  no_machine_ready: "noMachineReady",
  source_unreadable: "sourceUnreadable",
  source_too_large: "sourceTooLarge",
  inspection_in_flight: "inspectionInFlight",
  baseline_required: "baselineRequired",
  baseline_stale: "baselineStale",
  repository_unavailable: "repositoryUnavailable",
};

function problemOf(error: unknown): SafeProblem | null {
  return typeof error === "object" && error !== null &&
      (error as ApiFailure).kind === "problem"
    ? (error as Extract<ApiFailure, { kind: "problem" }>).problem
    : null;
}

export function startFailureOf(error: unknown): StartFailure {
  if (asyncKindForError(error) === "offline") {
    return { kind: "offline", requestId: null };
  }
  const status = failureStatus(error);
  if (status === 403) return { kind: "forbidden", requestId: null };
  if (status === 412) return { kind: "conflict", requestId: null };
  const problem = problemOf(error);
  const known = problem?.reason === undefined
    ? undefined
    : REFUSAL_REASONS[problem.reason];
  if (known === "inspectionInFlight" && problem?.existingResourceId) {
    return {
      kind: known,
      requestId: null,
      runningCheckId: problem.existingResourceId,
    };
  }
  if (known !== undefined) return { kind: known, requestId: null };
  if (problem === null || problem.status >= 500) {
    return { kind: "failed", requestId: null };
  }
  return { kind: "other", requestId: problem.requestId };
}

/**
 * Starts a readiness check. One idempotency key is kept while the outcome is
 * unknown (no answer, or a server fault), so a retry after a lost answer
 * cannot start a second check; a definite refusal takes a new key.
 */
export function useStartCheck(
  repository: RepositoryResponse,
  onStarted: (checkId: string) => void,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [failure, setFailure] = useState<StartFailure | null>(null);
  const key = useRef<string | null>(null);
  const start = useMutation({
    mutationKey: ["repositoryOnboardings.start", repository.id],
    mutationFn: async () => {
      setFailure(null);
      key.current ??= crypto.randomUUID();
      const result = await api.startRepositoryOnboarding({
        organizationId: scope.organizationId as string,
        repositoryId: repository.id,
        idempotencyKey: key.current,
      });
      if (!result.ok) {
        const status = failureStatus(result.error);
        if (status !== null && status < 500) key.current = null;
        const failure = startFailureOf(result.error);
        setFailure(failure);
        if (failure.runningCheckId !== undefined) {
          onStarted(failure.runningCheckId);
        }
        throw result.error;
      }
      key.current = null;
      if (result.data.repositoryId !== repository.id) {
        setFailure({ kind: "failed", requestId: null });
        throw new Error("The check belongs to another repository.");
      }
      onStarted(result.data.id);
    },
  });
  return {
    failure,
    pending: start.isPending,
    start: () => start.mutateAsync().then(() => true, () => false),
  };
}
