import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PrincipalRecord } from "../../api/access-client.ts";
import type { ApiResult } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  connectedClientsListQueryOptions,
  effectiveAccessQueryOptions,
  organizationQueryOptions,
} from "../../api/query.ts";
import * as organizationSelection from "../../app/organization-selection.ts";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../../app/restore-organization.ts";
import { useSession } from "../../app/session-context.tsx";
import { PAGE_LIMIT, shortId } from "./people-shared.ts";

export function usePeopleData() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const scoped = { ...scope, organizationId };
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scoped),
    retry: false,
  });
  const organization = useQuery(organizationQueryOptions(api, scoped));
  const isAdmin = access.data?.role === "admin";
  const enabled = organizationId !== null && access.data !== undefined &&
    isAdmin;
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
  const invitations = useQuery(
    read("invitations", (id, signal) =>
      api.access.invitations.list({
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
  const clients = useQuery({
    ...connectedClientsListQueryOptions(api, scoped),
    enabled: organizationId !== null && access.data !== undefined,
    retry: false,
  });
  const myPrincipalId = useSession().identity?.principalId ?? null;

  const people = useMemo(() => {
    const byId = new Map<string, PrincipalRecord>();
    for (const principal of principals.data?.items ?? []) {
      byId.set(principal.id, principal);
    }
    return byId;
  }, [principals.data]);
  const nameOf = (principalId: string | null) =>
    principalId === null
      ? ""
      : people.get(principalId)?.displayName ?? shortId(principalId);
  const resourceName = (type: string, id: string) => {
    if (type === "application") {
      return applications.data?.items.find((item) => item.id === id)?.name ??
        shortId(id);
    }
    const repository = repositories.data?.items.find((item) => item.id === id);
    return repository ? `${repository.owner}/${repository.name}` : shortId(id);
  };
  const humans = (members.data?.items ?? []).filter((item) =>
    people.get(item.principalId)?.principalType !== "service"
  );
  const pendingInvitations = (invitations.data?.items ?? []).filter((item) =>
    item.status === "pending"
  );
  const myClients = (clients.data?.items ?? []).filter((item) =>
    item.organizationId === organizationId
  );
  const bindingsOf = (principalId: string) =>
    (bindings.data?.items ?? []).filter((item) =>
      item.principalId === principalId
    );

  return {
    access,
    applications,
    bindings,
    bindingsOf,
    clients,
    enabled,
    humans,
    invitations,
    isAdmin,
    members,
    myClients,
    myPrincipalId,
    nameOf,
    organization,
    organizationId,
    pendingInvitations,
    people,
    principals,
    repositories,
    resourceName,
    restoring,
    scoped,
  };
}
