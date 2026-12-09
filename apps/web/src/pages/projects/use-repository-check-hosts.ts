import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { RepositoryCheckHostsResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  asyncKindForError,
  failureStatus,
  problemReason,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { type HostRefusal, refusalOf } from "./check-hosts-state.ts";

export type CheckHostsFailure =
  | "forbidden"
  | "conflict"
  | "offline"
  | "archived"
  | "failed";

function failureOf(error: unknown): CheckHostsFailure {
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

function problemOf(error: unknown) {
  if (typeof error !== "object" || error === null) return undefined;
  return (error as {
    problem?: {
      issues?: readonly { path: string }[];
      issueCodes?: readonly string[];
    };
  }).problem;
}

function issuePath(error: unknown): string | null {
  return problemOf(error)?.issues?.[0]?.path ?? null;
}

function refusalReason(error: unknown): string | null {
  return problemOf(error)?.issueCodes?.[0] ?? problemReason(error);
}

function outcomeUnknown(error: unknown): boolean {
  const status = failureStatus(error);
  return status === null || status >= 500;
}

const REFRESHED_AFTER_SAVE: ReadonlySet<string> = new Set([
  "repositoryCheckHosts.get",
  "repositoryOnboardings.get",
  "repositoryChecks.get",
  "repositoryObservations.get",
  "checks.list",
]);

type Intent = { readonly signature: string; readonly key: string };

export function useRepositoryCheckHosts(repositoryId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<CheckHostsFailure | null>(null);
  const [refusal, setRefusal] = useState<HostRefusal | null>(null);
  const intent = useRef<Intent | null>(null);
  const organizationId = scope.organizationId as string;
  const refresh = () =>
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === organizationId &&
        REFRESHED_AFTER_SAVE.has(String(queryKey[3])),
    });

  const save = useMutation({
    mutationKey: ["repositoryCheckHosts.put", repositoryId],
    mutationFn: async (
      input: Readonly<{ hosts: readonly string[]; version: number }>,
    ): Promise<RepositoryCheckHostsResponse> => {
      setFailure(null);
      setRefusal(null);
      const signature = `${input.version}:${JSON.stringify(input.hosts)}`;
      if (intent.current?.signature !== signature) {
        intent.current = { signature, key: crypto.randomUUID() };
      }
      const result = await api.putRepositoryCheckHosts({
        organizationId,
        repositoryId,
        hosts: input.hosts,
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
          ? refusalOf(
            refusalReason(result.error),
            issuePath(result.error),
            input.hosts,
          )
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
    save: (hosts: readonly string[], version: number) =>
      save.mutateAsync({ hosts, version }).then(() => true, () => false),
  };
}
