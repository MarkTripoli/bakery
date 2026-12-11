import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SimulatorInput } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { taskSimulatorQueryOptions } from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import {
  SIMULATOR_TEXT_MAX_CHARACTERS,
  simulatorTextChunks,
} from "./task-simulator-state.ts";

const TYPING_BATCH_MILLISECONDS = 60;

export type SimulatorInputSender = {
  readonly failed: boolean;
  readonly tap: (point: { x: number; y: number }) => void;
  readonly press: (key: NonNullable<SimulatorInput["key"]>) => void;
  readonly type: (text: string) => void;
  readonly paste: (text: string) => void;
};

export function useSimulatorInput(taskId: string): SimulatorInputSender {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId;
  const [failed, setFailed] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const typed = useRef("");
  const batch = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dispatch = useCallback((input: SimulatorInput) => {
    if (organizationId === null) return;
    queue.current = queue.current.then(async () => {
      const result = await api.sendTaskSimulatorInput({
        organizationId,
        taskId,
        input,
        idempotencyKey: crypto.randomUUID(),
      });
      setFailed(!result.ok);
      if (!result.ok && failureStatus(result.error) === 409) {
        void queryClient.invalidateQueries({
          queryKey: taskSimulatorQueryOptions(api, scope, taskId).queryKey,
        });
      }
    });
  }, [api, organizationId, queryClient, scope, taskId]);

  const flush = useCallback(() => {
    if (batch.current !== null) clearTimeout(batch.current);
    batch.current = null;
    const text = typed.current;
    typed.current = "";
    if (text !== "") dispatch({ kind: "text", text });
  }, [dispatch]);

  useEffect(() => () => flush(), [flush]);

  return {
    failed,
    tap: (point) => {
      flush();
      dispatch({ kind: "tap", x: point.x, y: point.y });
    },
    press: (key) => {
      flush();
      dispatch({ kind: "key", key });
    },
    type: (text) => {
      typed.current += text;
      if (typed.current.length >= SIMULATOR_TEXT_MAX_CHARACTERS) {
        flush();
        return;
      }
      if (batch.current === null) {
        batch.current = setTimeout(flush, TYPING_BATCH_MILLISECONDS);
      }
    },
    paste: (text) => {
      flush();
      for (const chunk of simulatorTextChunks(text)) {
        dispatch({ kind: "text", text: chunk });
      }
    },
  };
}
