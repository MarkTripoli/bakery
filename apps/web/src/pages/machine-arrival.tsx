import { useEffect } from "react";
import type { Translator } from "@bakery/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { useBakeryApi } from "../api/context.tsx";
import {
  workerComponentsListQueryOptions,
  workerEnrollmentQueryOptions,
  workerProviderBindingsListQueryOptions,
  workerQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { type AddProgress, addProgress } from "./machine-add.ts";
import { arrivalAgents } from "./machine-agent-status.ts";
import { agentRows, failedModelCheckAgents } from "./machine-agents.ts";
import { codingAgents, hasReportedInventory } from "./machine-state.ts";

export function useMachineArrival(
  enrollmentId: string | null,
  now: number,
  waitingSince: number,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId;
  const status = useQuery({
    ...workerEnrollmentQueryOptions(api, scope, enrollmentId ?? ""),
    enabled: enrollmentId !== null && Boolean(organizationId),
  });
  const hostId = status.data?.workerHostId ?? null;
  const worker = useQuery({
    ...workerQueryOptions(api, scope, hostId ?? ""),
    enabled: hostId !== null && Boolean(organizationId),
    refetchInterval: 3_000,
  });
  const progress = status.data
    ? addProgress({
      enrollment: status.data,
      worker: worker.data ?? null,
      now,
      waitingSince,
    })
    : null;

  useEffect(() => {
    if (progress?.kind !== "checking" && progress?.kind !== "ready") return;
    for (const family of ["workers.list", "workerEnrollments.list"]) {
      void queryClient.invalidateQueries({
        queryKey: [
          "protected",
          scope.sessionGeneration,
          scope.organizationId ?? "none",
          family,
        ],
      });
    }
  }, [
    progress?.kind,
    queryClient,
    scope.organizationId,
    scope.sessionGeneration,
  ]);

  const reported = progress?.kind === "ready" || progress?.kind === "attention";
  const componentsOptions = workerComponentsListQueryOptions(
    api,
    scope,
    hostId ?? "",
  );
  const components = useQuery({
    ...componentsOptions,
    enabled: reported && hostId !== null && componentsOptions.enabled,
    refetchInterval: 3_000,
  });
  const bindingsOptions = workerProviderBindingsListQueryOptions(
    api,
    scope,
    hostId ?? "",
  );
  const bindings = useQuery({
    ...bindingsOptions,
    enabled: reported && hostId !== null && bindingsOptions.enabled,
  });
  const failedChecks = worker.data?.failedCheckIds;
  const failedCheckIds = Array.isArray(failedChecks) ? failedChecks : [];
  const rows = worker.data && components.data && !bindings.isPending
    ? agentRows(
      codingAgents(worker.data.capabilities),
      bindings.data?.items ?? [],
      components.data.items,
      failedModelCheckAgents(failedCheckIds),
      hasReportedInventory(worker.data),
    )
    : null;
  const agents = progress?.kind === "ready" || progress?.kind === "attention"
    ? arrivalAgents(progress.kind, failedCheckIds, rows)
    : null;
  const agentsUnreadable = components.isError && components.data === undefined;

  return {
    status,
    worker,
    hostId,
    progress,
    agents,
    agentsReading: rows === null,
    agentsUnreadable,
  };
}

export function MachineStatusLine(
  { progress, translate }: { progress: AddProgress; translate: Translator },
) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-line="status">
      {progress.kind === "waiting" || progress.kind === "checking"
        ? (
          <Loader2Icon
            aria-hidden="true"
            className="size-4 animate-spin text-muted-foreground"
          />
        )
        : null}
      <p
        className="text-sm text-muted-foreground"
        role="status"
        aria-live="polite"
        data-testid="machine-add-status"
      >
        {translate(
          `machines.add.line.${
            progress.kind === "waiting" && progress.stillWaiting
              ? "stillWaiting"
              : progress.kind
          }` as never,
        )}
      </p>
    </div>
  );
}
