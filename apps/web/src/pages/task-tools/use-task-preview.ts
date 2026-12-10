import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import {
  repositoryPreviewCommandQueryOptions,
  taskPreviewQueryOptions,
} from "../../api/query.ts";
import {
  asyncKindForError,
  failureStatus,
  problemReason,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  pollsWhileStarting,
  type PreviewStartFailure,
  previewPanelOf,
  startFailureOf,
} from "./task-preview-state.ts";

const POLL_MILLISECONDS = 2000;

export function useTaskPreview(taskId: string, repositoryId: string | null) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId;
  const reads = taskPreviewQueryOptions(api, scope, taskId);
  const start = useQuery({
    ...reads,
    enabled: organizationId !== null,
    refetchInterval: (query) =>
      pollsWhileStarting(query.state.data) ? POLL_MILLISECONDS : false,
  });
  const command = useQuery({
    ...repositoryPreviewCommandQueryOptions(api, scope, repositoryId ?? ""),
    enabled: organizationId !== null && repositoryId !== null,
  });
  const [failure, setFailure] = useState<PreviewStartFailure | null>(null);
  const intent = useRef<{ action: string; key: string } | null>(null);

  const run = useMutation({
    mutationKey: ["taskPreview.run", taskId],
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
        ? await api.startTaskPreview(options)
        : await api.stopTaskPreview(options);
      if (!result.ok) {
        const status = failureStatus(result.error);
        if (status === null || status >= 500) {
          void queryClient.invalidateQueries({ queryKey: reads.queryKey });
        } else intent.current = null;
        const reason = problemReason(result.error);
        if (reason === "preview_command_missing") {
          void command.refetch();
        }
        setFailure(
          action === "stop" ? "stopFailed" : startFailureOf(
            status,
            reason,
            asyncKindForError(result.error) === "offline",
          ),
        );
        throw result.error;
      }
      intent.current = null;
      queryClient.setQueryData(reads.queryKey, result.data);
    },
  });

  const panel = previewPanelOf({
    hasRepository: repositoryId !== null,
    start: start.data,
    startFailed: start.isError,
    command: command.data,
    commandFailed: command.isError,
  });

  return {
    panel,
    command: command.data,
    machine: start.data?.machineName ?? null,
    failure,
    pending: run.isPending,
    start: () => run.mutateAsync("start").then(() => true, () => false),
    stop: () => run.mutateAsync("stop").then(() => true, () => false),
    clearFailure: () => setFailure(null),
    reload: () => {
      void start.refetch();
      void command.refetch();
    },
    refreshCommand: async () => (await command.refetch()).data,
  };
}
