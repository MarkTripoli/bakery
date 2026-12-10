import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { taskSimulatorQueryOptions } from "../../api/query.ts";
import {
  asyncKindForError,
  failureStatus,
  problemReason,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  type SimulatorRunFailure,
  simulatorPanelOf,
  simulatorPollsWhileStarting,
  simulatorRunFailureOf,
} from "./task-simulator-state.ts";

const POLL_MILLISECONDS = 2000;

export function useTaskSimulator(taskId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId;
  const reads = taskSimulatorQueryOptions(api, scope, taskId);
  const overview = useQuery({
    ...reads,
    enabled: organizationId !== null,
    refetchInterval: (query) =>
      simulatorPollsWhileStarting(query.state.data) ? POLL_MILLISECONDS : false,
  });
  const [failure, setFailure] = useState<
    { kind: SimulatorRunFailure; action: "start" | "stop" } | null
  >(null);
  const intent = useRef<{ action: string; key: string } | null>(null);

  const run = useMutation({
    mutationKey: ["taskSimulator.run", taskId],
    mutationFn: async (action: "start" | "stop") => {
      if (organizationId === null) return;
      setFailure(null);
      if (intent.current?.action !== action) {
        intent.current = { action, key: crypto.randomUUID() };
      }
      const options = {
        organizationId,
        taskId,
        idempotencyKey: intent.current.key,
      };
      const result = action === "start"
        ? await api.startTaskSimulator(options)
        : await api.stopTaskSimulator(options);
      if (!result.ok) {
        const status = failureStatus(result.error);
        if (status === null || status >= 500 || status === 409) {
          void queryClient.invalidateQueries({ queryKey: reads.queryKey });
        }
        if (status !== null && status < 500) intent.current = null;
        setFailure({
          action,
          kind: simulatorRunFailureOf(
            status,
            problemReason(result.error),
            asyncKindForError(result.error) === "offline",
          ),
        });
        throw result.error;
      }
      intent.current = null;
      queryClient.setQueryData(reads.queryKey, result.data);
    },
  });

  return {
    panel: simulatorPanelOf({
      overview: overview.data,
      loadFailed: overview.isError,
    }),
    failure,
    pending: run.isPending,
    stopping: run.isPending && run.variables === "stop",
    start: () => run.mutateAsync("start").then(() => true, () => false),
    stop: () => run.mutateAsync("stop").then(() => true, () => false),
    reload: () => void overview.refetch(),
  };
}
