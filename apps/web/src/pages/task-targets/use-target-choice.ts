import { useCallback, useEffect, useRef, useState } from "react";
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
    readAt: read.dataUpdatedAt,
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
  | "landed"
  | "failed";

type Held = Readonly<{ key: string; input: TaskTargetSave }>;

function refusedPhase(
  failure: ReturnType<typeof commandFailure>,
  reason: string | undefined,
): SavePhase {
  if (reason === "target_version_moved") return "movedAgain";
  if (failure === "forbidden") return "forbidden";
  return reason?.startsWith("target_") ? "idle" : "failed";
}

const OUTCOME = '[data-ui-region="target-outcome"]';
const RESULT = '[data-ui-region="target-result"]';

function isFocusTakenElsewhere() {
  const focused = document.activeElement;
  return focused !== null && focused !== document.body &&
    focused.closest(`${RESULT}, ${OUTCOME}`) === null;
}

const focusUnlessTakenElsewhere = (selector: string) =>
  focusAfterPaint(() =>
    isFocusTakenElsewhere()
      ? null
      : document.querySelector<HTMLElement>(selector)
  );

const focusOutcome = (kind: "announced" | "replaced") =>
  focusUnlessTakenElsewhere(
    kind === "announced"
      ? `${OUTCOME}[role="status"]`
      : `${OUTCOME}:not([role="status"])`,
  );

export function useTargetSave(
  taskId: string,
  read: ReturnType<typeof useTargetChoice>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const [phase, setPhase] = useState<SavePhase>("idle");
  const held = useRef<Held | null>(null);
  const refusedAt = useRef(0);
  const saved = read.target?.state === "saved";
  const maySaveAgain = read.target?.maySave === true;

  useEffect(() => {
    if (phase !== "unknown" || !saved) return;
    held.current = null;
    setPhase("landed");
    focusOutcome("announced");
  }, [phase, saved]);

  useEffect(() => {
    if (
      phase !== "forbidden" || !maySaveAgain || read.readAt <= refusedAt.current
    ) return;
    const wasOnRefusal = document.activeElement?.closest(RESULT) != null;
    setPhase("idle");
    if (wasOnRefusal) focusUnlessTakenElsewhere(`${RESULT} button`);
  }, [phase, maySaveAgain, read.readAt]);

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
        focusOutcome("replaced");
        await cache.invalidateQueries({
          predicate: ({ queryKey: key }) =>
            key[0] === "protected" && key[2] === organizationId,
        });
        return;
      }
      const failure = commandFailure(result.error);
      if (failure === "unknown") {
        setPhase("unknown");
        return focusOutcome("announced");
      }
      held.current = null;
      await cache.invalidateQueries({ queryKey });
      const reason = result.error.kind === "problem"
        ? result.error.problem.reason
        : undefined;
      const refused = refusedPhase(failure, reason);
      refusedAt.current = cache.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
      setPhase(refused);
      focusOutcome(
        refused === "movedAgain" || refused === "failed"
          ? "announced"
          : "replaced",
      );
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
