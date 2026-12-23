import { useQueries, useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import {
  agentVersionsQueryOptions,
  libraryAgentsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { type AgentHarnesses, harnessesOf } from "./agent-state.ts";

export function useAgentHarnesses(enabled: boolean): AgentHarnesses {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const ready = enabled && Boolean(scope.organizationId);
  const agents = useQuery({
    ...libraryAgentsQueryOptions(api, scope),
    enabled: ready,
  });
  return useQueries({
    queries: (agents.data?.items ?? []).map((agent) => ({
      ...agentVersionsQueryOptions(api, scope, agent.id),
      enabled: ready,
    })),
    combine: harnessesOf,
  });
}
