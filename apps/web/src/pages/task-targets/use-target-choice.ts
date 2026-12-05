import { useCallback, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TaskTargetSave } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { focusAfterPaint } from "../../app/focus.ts";
import { taskTargetQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { commandFailure } from "../task-conversation/model.ts";
import { targetChoice } from "./choice.ts";

export function useTargetChoice(taskId: string, enabled: boolean) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const read = useQuery({
    ...taskTargetQueryOptions(api, scope, taskId),
    enabled: enabled && scope.organizationId !== null,
  });
  const target = read.data ?? null;
  return {
    target,
    choice: targetChoice(target),
    failed: read.isError && read.data === undefined,
    retry: () => void read.refetch(),
  };
}

export type SavePhase =
  | "idle"
  | "saving"
  | "movedAgain"
  | "forbidden"
  | "unknown"
  | "failed";

type Held = Readonly<{ key: string; input: TaskTargetSave }>;

const readOutcome = () =>
  focusAfterPaint(() =>
    document.querySelector<HTMLElement>('[data-ui-region="target-outcome"]')
  );

export function useTargetSave(taskId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const [phase, setPhase] = useState<SavePhase>("idle");
  const held = useRef<Held | null>(null);

  const send = useCallback(
    async (next: Held) => {
      const organizationId = scope.organizationId;
      if (organizationId === null) return;
      held.current = next;
      setPhase("saving");
      const result = await api.taskTargets.save(
        organizationId,
        taskId,
        next.input,
        next.key,
      );
      const { queryKey } = taskTargetQueryOptions(api, scope, taskId);
      if (result.ok) {
        held.current = null;
        cache.setQueryData(queryKey, result.data);
        setPhase("idle");
        readOutcome();
        await cache.invalidateQueries({
          predicate: ({ queryKey: key }) =>
            key[0] === "protected" && key[2] === organizationId,
        });
        return;
      }
      const failure = commandFailure(result.error);
      if (failure === "unknown") {
        setPhase("unknown");
        return readOutcome();
      }
      held.current = null;
      await cache.invalidateQueries({ queryKey });
      const reason = result.error.kind === "problem"
        ? result.error.problem.reason
        : undefined;
      setPhase(
        reason === "target_version_moved"
          ? "movedAgain"
          : failure === "forbidden"
          ? "forbidden"
          : reason === undefined || !reason.startsWith("target_")
          ? "failed"
          : "idle",
      );
      readOutcome();
    },
    [api, cache, scope, taskId],
  );

  return {
    phase,
    save: (saveAs: TaskTargetSave["saveAs"], currentVersionId: string) =>
      void send({
        key: crypto.randomUUID(),
        input: { saveAs, currentVersionId },
      }),
    retry: () => {
      if (held.current !== null) void send(held.current);
    },
  };
}
