import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import {
  connectedClientsListQueryOptions,
  effectiveAccessQueryOptions,
  organizationQueryOptions,
} from "../../api/query.ts";
import * as organizationSelection from "../../app/organization-selection.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../../app/restore-organization.ts";
import { useSession } from "../../app/session-context.tsx";
import { PAGE_LIMIT, shortId } from "./people-shared.ts";
import { useAccessReads } from "./use-access-reads.ts";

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
  const reads = useAccessReads(scoped, enabled);
  const {
    applications,
    bindings,
    bindingsOf,
    members,
    people,
    principals,
    repositories,
    resourceName,
  } = reads;
  const invitations = useQuery(
    reads.read("invitations", (id, signal) =>
      api.access.invitations.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
  );
  const clients = useQuery({
    ...connectedClientsListQueryOptions(api, scoped),
    enabled: organizationId !== null && access.data !== undefined,
    retry: false,
  });
  const myPrincipalId = useSession().identity?.principalId ?? null;

  const nameOf = (principalId: string | null) =>
    principalId === null
      ? ""
      : people.get(principalId)?.displayName ?? shortId(principalId);
  const humans = (members.data?.items ?? []).filter((item) =>
    people.get(item.principalId)?.principalType !== "service"
  );
  const pendingInvitations = (invitations.data?.items ?? []).filter((item) =>
    item.status === "pending"
  );
  const myClients = (clients.data?.items ?? []).filter((item) =>
    item.organizationId === organizationId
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
    principals,
    repositories,
    resourceName,
    restoring,
    scoped,
  };
}
