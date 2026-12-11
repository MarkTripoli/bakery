import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PrincipalRecord } from "../../api/access-client.ts";
import type { ApiResult } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { protectedQueryKey } from "../../app/query-scope.ts";
import type { useProtectedScope } from "../../app/query-scope-context.tsx";
import { PAGE_LIMIT, shortId } from "./people-shared.ts";

export function useAccessReads(
  scoped: ReturnType<typeof useProtectedScope>,
  enabled: boolean,
) {
  const api = useBakeryApi();
  const { organizationId } = scoped;
  const read = <T>(
    name: string,
    load: (id: string, signal: AbortSignal) => Promise<ApiResult<T>>,
  ) => ({
    queryKey: protectedQueryKey(scoped, `access.${name}`, {}),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const result = await load(organizationId ?? "", signal);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled,
    retry: false,
  });
  const members = useQuery(
    read("members", (id, signal) =>
      api.access.members.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
  );
  const principals = useQuery(
    read("principals", (id, signal) =>
      api.access.principals.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
  );
  const bindings = useQuery(
    read("bindings", (id, signal) =>
      api.access.bindings.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
  );
  const applications = useQuery(
    read(
      "applications",
      (id, signal) =>
        api.listApplications({ organizationId: id, limit: PAGE_LIMIT, signal }),
    ),
  );
  const repositories = useQuery(
    read(
      "repositories",
      (id, signal) =>
        api.listRepositories({ organizationId: id, limit: PAGE_LIMIT, signal }),
    ),
  );
  const people = useMemo(() => {
    const byId = new Map<string, PrincipalRecord>();
    for (const principal of principals.data?.items ?? []) {
      byId.set(principal.id, principal);
    }
    return byId;
  }, [principals.data]);
  const resourceName = (type: string, id: string) => {
    if (type === "application") {
      return applications.data?.items.find((item) => item.id === id)?.name ??
        shortId(id);
    }
    const repository = repositories.data?.items.find((item) => item.id === id);
    return repository ? `${repository.owner}/${repository.name}` : shortId(id);
  };
  const bindingsOf = (principalId: string) =>
    (bindings.data?.items ?? []).filter((item) =>
      item.principalId === principalId
    );

  return {
    applications,
    bindings,
    bindingsOf,
    members,
    people,
    principals,
    read,
    repositories,
    resourceName,
  };
}
