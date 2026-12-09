import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { RepositoryPreviewCommandResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  asyncKindForError,
  failureStatus,
  problemReason,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  type CommandProblem,
  type PreviewCommandPayload,
  refusedProblem,
} from "./preview-command-state.ts";

export type PreviewCommandFailure =
  | "forbidden"
  | "conflict"
  | "offline"
  | "archived"
  | "failed";

function failureOf(error: unknown): PreviewCommandFailure {
  if (asyncKindForError(error) === "offline") return "offline";
  switch (failureStatus(error)) {
    case 403:
      return "forbidden";
    case 412:
      return "conflict";
    case 409:
      return problemReason(error) === "repository_archived"
        ? "archived"
        : "conflict";
    default:
      return "failed";
  }
}

function outcomeUnknown(error: unknown): boolean {
  const status = failureStatus(error);
  return status === null || status >= 500;
}

type Intent = { readonly signature: string; readonly key: string };

export function useRepositoryPreviewCommand(repositoryId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<PreviewCommandFailure | null>(null);
  const [refusal, setRefusal] = useState<CommandProblem | null>(null);
  const intent = useRef<Intent | null>(null);
  const organizationId = scope.organizationId as string;
  const refresh = () =>
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === organizationId &&
        queryKey[3] === "repositoryPreviewCommand.get",
    });

  const save = useMutation({
    mutationKey: ["repositoryPreviewCommand.put", repositoryId],
    mutationFn: async (
      input: Readonly<{ payload: PreviewCommandPayload; version: number }>,
    ): Promise<RepositoryPreviewCommandResponse> => {
      setFailure(null);
      setRefusal(null);
      const signature = `${input.version}:${JSON.stringify(input.payload)}`;
      if (intent.current?.signature !== signature) {
        intent.current = { signature, key: crypto.randomUUID() };
      }
      const result = await api.putRepositoryPreviewCommand({
        organizationId,
        repositoryId,
        command: input.payload.command,
        port: input.payload.port,
        version: input.version,
        idempotencyKey: intent.current.key,
      }).catch((error: unknown) => {
        refresh();
        throw error;
      });
      if (!result.ok) {
        if (outcomeUnknown(result.error)) refresh();
        else intent.current = null;
        const refused = failureStatus(result.error) === 422
          ? refusedProblem(problemReason(result.error))
          : null;
        if (refused === null) setFailure(failureOf(result.error));
        else setRefusal(refused);
        throw result.error;
      }
      intent.current = null;
      refresh();
      return result.data;
    },
  });

  return {
    failure,
    refusal,
    pending: save.isPending,
    clearFailure: () => {
      setFailure(null);
      setRefusal(null);
    },
    save: (payload: PreviewCommandPayload, version: number) =>
      save.mutateAsync({ payload, version }).then(() => true, () => false),
  };
}
