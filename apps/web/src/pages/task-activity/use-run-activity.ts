import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { runActivityQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import type { RunActivity } from "./model.ts";

const LIVE_RUN_POLL_MS = 15_000;

const NONE: readonly RunActivity[] = [];

export function useRunActivity(
  runId: string,
  options: Readonly<{ enabled: boolean; live: boolean }>,
): readonly RunActivity[] {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const read = useQuery({
    ...runActivityQueryOptions(api, scope, runId),
    enabled: options.enabled && scope.organizationId !== null,
    refetchInterval: options.live ? LIVE_RUN_POLL_MS : false,
  });
  return read.data?.items ?? NONE;
}
