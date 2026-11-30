import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { RoleBindingResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  asyncKindForError,
  failureStatus,
  problemIssueMessage,
} from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  archiveInput,
  createInputs,
  editInputs,
  type NameValues,
  type NameWrite,
} from "./names-state.ts";

/** Why a change to a repository's names did not go through, in the words the sheet has for it. */
export type NamesFailure = "forbidden" | "conflict" | "offline" | "failed";

function failureOf(error: unknown): NamesFailure {
  if (asyncKindForError(error) === "offline") return "offline";
  switch (failureStatus(error)) {
    case 403:
      return "forbidden";
    case 409:
    case 412:
      return "conflict";
    default:
      return "failed";
  }
}

type Intent = { readonly signature: string; readonly key: string };

/** The other name a write was refused for, and the server's reason when it gave one. */
export type NameRefusal = {
  readonly name: string;
  readonly reason: string | null;
};

type Step = {
  readonly signature: string;
  readonly name: string | null;
  readonly send: (
    key: string,
  ) => Promise<{ ok: true } | { ok: false; error: unknown }>;
};

/**
 * The writes behind a repository's names: add, edit, archive and restore.
 * Each write keeps one idempotency key while its outcome is unknown (no answer,
 * or a server fault), so a retry after a lost answer cannot add a name twice; a
 * definite refusal takes a new key. A save that writes several names remembers
 * the ones already written, so a retry writes only what is left.
 */
export function useRepositoryNames(
  applicationId: string,
  repositoryId: string,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<NamesFailure | null>(null);
  const [refusal, setRefusal] = useState<NameRefusal | null>(null);
  const intent = useRef<Intent | null>(null);
  const written = useRef(new Set<string>());
  const organizationId = scope.organizationId as string;

  const run = async (steps: readonly Step[]) => {
    setFailure(null);
    setRefusal(null);
    try {
      for (const step of steps) {
        if (written.current.has(step.signature)) continue;
        if (intent.current?.signature !== step.signature) {
          intent.current = {
            signature: step.signature,
            key: crypto.randomUUID(),
          };
        }
        const result = await step.send(intent.current.key);
        if (!result.ok) {
          const status = failureStatus(result.error);
          if (status !== null && status < 500) intent.current = null;
          if (step.name !== null && (status === 422 || status === 409)) {
            setRefusal({
              name: step.name,
              reason: problemIssueMessage(result.error),
            });
          } else {
            setFailure(failureOf(result.error));
          }
          throw result.error;
        }
        written.current.add(step.signature);
        intent.current = null;
      }
      written.current.clear();
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
    }
  };

  const createStep = (write: NameWrite, index: number): Step => ({
    signature: `add:${index}:${JSON.stringify(write.input)}`,
    name: write.name,
    send: async (key) => {
      const result = await api.createRepositoryRole({
        organizationId,
        input: write.input,
        idempotencyKey: key,
      });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
  });

  const add = useMutation({
    mutationKey: ["repositoryNames.add", repositoryId],
    mutationFn: (values: NameValues) =>
      run(
        createInputs(applicationId, repositoryId, values).map(createStep),
      ),
  });
  const edit = useMutation({
    mutationKey: ["repositoryNames.edit", repositoryId],
    mutationFn: (
      { binding, values }: {
        binding: RoleBindingResponse;
        values: NameValues;
      },
    ) => {
      const { update, creates } = editInputs(binding, values);
      return run([
        {
          signature: `edit:${binding.id}:${binding.version}:${
            JSON.stringify(update)
          }`,
          name: null,
          send: async (key) => {
            const result = await api.updateRepositoryRole({
              organizationId,
              applicationId,
              roleId: binding.id,
              input: update,
              idempotencyKey: key,
            });
            return result.ok
              ? { ok: true }
              : { ok: false, error: result.error };
          },
        },
        ...creates.map(createStep),
      ]);
    },
  });
  const archive = useMutation({
    mutationKey: ["repositoryNames.archive", repositoryId],
    mutationFn: (binding: RoleBindingResponse) =>
      run([{
        signature: `archive:${binding.id}:${binding.version}`,
        name: null,
        send: async (key) => {
          const result = await api.updateRepositoryRole({
            organizationId,
            applicationId,
            roleId: binding.id,
            input: archiveInput(binding, new Date()),
            idempotencyKey: key,
          });
          return result.ok ? { ok: true } : { ok: false, error: result.error };
        },
      }]),
  });

  const settle = (promise: Promise<unknown>) =>
    promise.then(() => true, () => false);
  return {
    failure,
    refusal,
    clearFailure: () => {
      setFailure(null);
      setRefusal(null);
      written.current.clear();
    },
    pending: add.isPending || edit.isPending || archive.isPending,
    add: (values: NameValues) => settle(add.mutateAsync(values)),
    edit: (binding: RoleBindingResponse, values: NameValues) =>
      settle(edit.mutateAsync({ binding, values })),
    archive: (binding: RoleBindingResponse) =>
      settle(archive.mutateAsync(binding)),
  };
}
