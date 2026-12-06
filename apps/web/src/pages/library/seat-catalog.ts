import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import {
  libraryAgentsQueryOptions,
  libraryWorkflowsQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { type DeclaredInput, declaredInputsOf } from "./seat-call.ts";
import type { WorkflowOf } from "./team-route.ts";

export type CatalogVersion = {
  readonly id: string;
  readonly workflowId: string;
  readonly workflowName: string;
  readonly revision: number;
  readonly published: boolean;
  readonly inputs: readonly DeclaredInput[];
};

export type CatalogWorkflow = {
  readonly id: string;
  readonly name: string;
  readonly versions: readonly CatalogVersion[];
};

export type CatalogAgent = {
  readonly versionId: string;
  readonly name: string;
};

export type SeatCatalog = {
  readonly state: "off" | "loading" | "ready" | "failed";
  readonly workflows: readonly CatalogWorkflow[];
  readonly agents: readonly CatalogAgent[];
  readonly versionOf: (versionId: string) => CatalogVersion | undefined;
  readonly workflowOf: WorkflowOf;
};

export function useSeatCatalog(enabled: boolean): SeatCatalog {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const workflows = useQuery({
    ...libraryWorkflowsQueryOptions(api, scope),
    enabled: enabled && Boolean(scope.organizationId),
  });
  const agents = useQuery({
    ...libraryAgentsQueryOptions(api, scope),
    enabled: enabled && Boolean(scope.organizationId),
  });
  const held = (workflows.data?.items ?? []).filter((one) =>
    one.activeVersionId !== null
  );
  const versions = useQueries({
    queries: held.map((one) => ({
      ...workflowVersionsQueryOptions(api, scope, one.id),
      enabled: enabled && Boolean(scope.organizationId),
    })),
  });
  const failed = workflows.isError || agents.isError ||
    versions.some((read) => read.isError);
  const loading = workflows.isPending || agents.isPending ||
    versions.some((read) => read.isPending);
  const built = useMemo(() => {
    const byVersion = new Map<string, CatalogVersion>();
    const byWorkflow = held.map((one, index): CatalogWorkflow => {
      const own = (versions[index]?.data?.items ?? [])
        .filter((version) => version.status !== "draft")
        .map((version): CatalogVersion => ({
          id: version.id,
          workflowId: one.id,
          workflowName: one.name,
          revision: version.revision,
          published: version.status === "published",
          inputs: declaredInputsOf(version.normalizedSpec),
        }))
        .sort((a, b) => b.revision - a.revision);
      for (const version of own) byVersion.set(version.id, version);
      return { id: one.id, name: one.name, versions: own };
    });
    return { byVersion, byWorkflow };
  }, [workflows.data, ...versions.map((read) => read.data)]);
  const chosen = useMemo(
    () =>
      (agents.data?.items ?? [])
        .filter((one) => one.enabled && one.activeVersionId !== null)
        .map((one): CatalogAgent => ({
          versionId: one.activeVersionId as string,
          name: one.name,
        })),
    [agents.data],
  );
  const versionOf = (versionId: string) => built.byVersion.get(versionId);
  return {
    state: !enabled ? "off" : failed ? "failed" : loading ? "loading" : "ready",
    workflows: built.byWorkflow.filter((one) =>
      one.versions.some((version) => version.published)
    ),
    agents: chosen,
    versionOf,
    workflowOf: (versionId) => {
      const found = versionOf(versionId);
      return found === undefined
        ? undefined
        : { name: found.workflowName, revision: found.revision };
    },
  };
}
