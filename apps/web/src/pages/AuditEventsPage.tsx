import { type ReactNode, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import type { AuditEventItem } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { isForbiddenFailure } from "../app/async-state.ts";
import { LoadFailed, OfflineRead, useOffline } from "../shell/offline-read.tsx";
import { LoadingRows } from "../shell/loading-rows.tsx";
import { focusAfterPaint, usePagedFocus } from "../app/focus.ts";
import { organizationQueryOptions } from "../api/query.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import * as organizationSelection from "../app/organization-selection.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { AuditExportDialog } from "./AuditExportDialog.tsx";
import { AuditRetentionControl } from "./AuditRetentionControl.tsx";

export type AuditScope = "organization" | "installation";

const PAGE_SIZE = 25;
const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];
const PERIOD_KEYS: Readonly<Record<Period, MessageKey>> = {
  7: "settings.audit.since.7",
  30: "settings.audit.since.30",
  90: "settings.audit.since.90",
};

const OPERATION_KEYS: Readonly<Record<string, MessageKey>> = {
  "organizations.create": "settings.audit.operation.organizations.create",
  "organizations.update": "settings.audit.operation.organizations.update",
  "organizationMemberships.create":
    "settings.audit.operation.organizationMemberships.create",
  "organizationMemberships.update":
    "settings.audit.operation.organizationMemberships.update",
  "organizationMemberships.delete":
    "settings.audit.operation.organizationMemberships.delete",
  "organizationInvitations.create":
    "settings.audit.operation.organizationInvitations.create",
  "organizationInvitations.cancel":
    "settings.audit.operation.organizationInvitations.cancel",
  "organizationInvitations.recipientAccept":
    "settings.audit.operation.organizationInvitations.recipientAccept",
  "organizationInvitations.recipientReject":
    "settings.audit.operation.organizationInvitations.recipientReject",
  "connectedClients.revoke": "settings.audit.operation.connectedClients.revoke",
  "accessBindings.create": "settings.audit.operation.accessBindings.create",
  "accessBindings.delete": "settings.audit.operation.accessBindings.delete",
  "userPreferences.update": "settings.audit.operation.userPreferences.update",
  "browserSessions.revoke": "settings.audit.operation.browserSessions.revoke",
  "browserSessions.revokeOthers":
    "settings.audit.operation.browserSessions.revokeOthers",
  "installationSettings.update":
    "settings.audit.operation.installationSettings.update",
  "installationAdministrators.create":
    "settings.audit.operation.installationAdministrators.create",
  "installationAdministrators.revoke":
    "settings.audit.operation.installationAdministrators.revoke",
  "scimConnection.create": "settings.audit.operation.scimConnection.create",
  "scimConnection.rotate": "settings.audit.operation.scimConnection.rotate",
  "scimConnection.revoke": "settings.audit.operation.scimConnection.revoke",
  "scimProvisioning.create": "settings.audit.operation.scimProvisioning.create",
  "scimProvisioning.update": "settings.audit.operation.scimProvisioning.update",
  "scimProvisioning.deactivate":
    "settings.audit.operation.scimProvisioning.deactivate",
  "scimProvisioning.delete": "settings.audit.operation.scimProvisioning.delete",
  "auth.password.change": "settings.audit.operation.auth.password.change",
  "auth.passkey.add": "settings.audit.operation.auth.passkey.add",
  "auth.passkey.delete": "settings.audit.operation.auth.passkey.delete",
  "auth.passkey.rename": "settings.audit.operation.auth.passkey.rename",
  "auth.twoFactor.enable": "settings.audit.operation.auth.twoFactor.enable",
  "auth.twoFactor.disable": "settings.audit.operation.auth.twoFactor.disable",
  "auth.twoFactor.regenerateBackupCodes":
    "settings.audit.operation.auth.twoFactor.regenerateBackupCodes",
  "auth.sso.provider.create":
    "settings.audit.operation.auth.sso.provider.create",
  "auth.sso.provider.update":
    "settings.audit.operation.auth.sso.provider.update",
  "auth.sso.provider.delete":
    "settings.audit.operation.auth.sso.provider.delete",
  "auth.sso.domain.verify": "settings.audit.operation.auth.sso.domain.verify",
  "auth.sso.enforcement.update":
    "settings.audit.operation.auth.sso.enforcement.update",
};

/** Actions each list can contain, for the filter; the server stores every other value too. */
const SCOPE_OPERATIONS: Readonly<Record<AuditScope, readonly string[]>> = {
  organization: [
    "organizations.create",
    "organizations.update",
    "organizationMemberships.create",
    "organizationMemberships.update",
    "organizationMemberships.delete",
    "organizationInvitations.create",
    "organizationInvitations.cancel",
    "organizationInvitations.recipientAccept",
    "organizationInvitations.recipientReject",
    "connectedClients.revoke",
    "accessBindings.create",
    "accessBindings.delete",
    "userPreferences.update",
    "auth.sso.provider.create",
    "auth.sso.provider.update",
    "auth.sso.provider.delete",
    "auth.sso.domain.verify",
    "auth.sso.enforcement.update",
    "scimConnection.create",
    "scimConnection.rotate",
    "scimConnection.revoke",
    "scimProvisioning.create",
    "scimProvisioning.update",
    "scimProvisioning.deactivate",
    "scimProvisioning.delete",
  ],
  installation: [
    "installationSettings.update",
    "installationAdministrators.create",
    "installationAdministrators.revoke",
    "browserSessions.revoke",
    "browserSessions.revokeOthers",
    "auth.password.change",
    "auth.passkey.add",
    "auth.passkey.delete",
    "auth.passkey.rename",
    "auth.twoFactor.enable",
    "auth.twoFactor.disable",
    "auth.twoFactor.regenerateBackupCodes",
  ],
};

const OUTCOME_KEYS: Readonly<Record<string, MessageKey>> = {
  succeeded: "settings.audit.outcome.succeeded",
  allowed: "settings.audit.outcome.allowed",
  denied: "settings.audit.outcome.denied",
  failed: "settings.audit.outcome.failed",
};

/** The kind a row's resource type is shown as; an unlisted type is spelled out from its name. */
const KIND_KEYS: Readonly<Record<string, MessageKey>> = {
  organization: "settings.audit.kind.organization",
  organization_membership: "settings.audit.kind.organization_membership",
  organization_invitation: "settings.audit.kind.organization_invitation",
  browser_session: "settings.audit.kind.browser_session",
  oauth_client: "settings.audit.kind.oauth_client",
  audit_retention: "settings.audit.kind.audit_retention",
  installation_settings: "settings.audit.kind.installation_settings",
  agent_definition: "settings.audit.kind.agent_definition",
  agent_version: "settings.audit.kind.agent_version",
};

/** "organization_role" -> "Organization role", for a type no one has worded yet. */
function spellOut(resourceType: string): string {
  const words = resourceType.replaceAll("_", " ").replace(
    /([a-z])([A-Z])/g,
    "$1 $2",
  ).toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A long identifier shortened to its first eight characters; short ones stay whole. */
function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) : id;
}

const DEFAULT_PERIOD = 30;

const REASON_KEYS: readonly string[] = ["reason", "error", "message", "code"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function failed(row: AuditEventItem): boolean {
  return row.outcome === "failed" || row.outcome === "denied";
}

function reasonOf(row: AuditEventItem): readonly [string, string] | null {
  const details = new Map(Object.entries(row.details ?? {}));
  for (const key of REASON_KEYS) {
    const value = details.get(key);
    if (typeof value === "string" && value !== "") return [key, value];
  }
  return null;
}

const COLUMN_IDS = ["when", "actor", "action", "target", "outcome"] as const;
type ColumnId = (typeof COLUMN_IDS)[number];
const COLUMN_LAYOUT: Readonly<
  Record<
    ColumnId,
    { header: MessageKey; width?: string; nowrap?: boolean }
  >
> = {
  when: { header: "settings.audit.column.when", width: "20%", nowrap: true },
  actor: { header: "settings.audit.column.actor", width: "20%" },
  action: { header: "settings.audit.column.action", width: "22%" },
  target: { header: "settings.audit.column.target" },
  outcome: { header: "settings.audit.column.outcome", width: "12%" },
};
const PLACEHOLDER_ROWS = [0, 1, 2, 3];

/**
 * `/settings/audit` (organization administrators) and `/installation/audit`
 * (installation administrators): the append-only audit trail, newest first,
 * filtered by action and period and read a page at a time through the
 * server's keyset cursor. People and things are shown by name where this page
 * knows the name, and by kind and a short identifier where it does not. The
 * server decides who may read; a refusal clears the table and shows the
 * forbidden notice.
 */
export function AuditEventsPage({ scope: audience }: {
  readonly scope: AuditScope;
}) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const restoring = audience === "organization" &&
    organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const [operation, setOperation] = useState("");
  const [period, setPeriod] = useState<Period>(DEFAULT_PERIOD);
  const [selected, setSelected] = useState<AuditEventItem | null>(null);
  // The lower bound moves only when the person changes the period, never on a
  // re-render, so the query key and the server cursor binding stay stable.
  const since = useMemo(
    () => new Date(Date.now() - period * 86_400_000).toISOString(),
    [period],
  );
  const query = {
    ...(operation ? { operation } : {}),
    since,
    limit: PAGE_SIZE,
  };
  const events = useInfiniteQuery({
    queryKey: protectedQueryKey(
      { ...scope, organizationId },
      audience === "organization"
        ? "auditEvents.list"
        : "installationAuditEvents.list",
      { operation, period },
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const input = { ...query, cursor: pageParam };
      const result = audience === "organization"
        ? await api.auditEvents.list({
          organizationId: organizationId ?? "",
          query: input,
          signal,
        })
        : await api.installationAuditEvents.list({ query: input, signal });
      if (!result.ok) throw result.error;
      return result.data;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: audience === "installation" || organizationId !== null,
    retry: false,
  });
  const offline = useOffline();
  const offlineRead = offline && events.isPending;
  const forbidden = events.isError && isForbiddenFailure(events.error);
  // Names for the people and the organization a row mentions. Neither read is
  // needed to show the list, so a failure of either leaves short identifiers.
  const members = useQuery({
    queryKey: protectedQueryKey(
      { ...scope, organizationId },
      "principals.list",
      {},
    ),
    queryFn: async ({ signal }) => {
      const result = await api.principals.list({
        organizationId: organizationId ?? "",
        signal,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: audience === "organization" && organizationId !== null &&
      !forbidden,
    retry: false,
  });
  const organization = useQuery({
    ...organizationQueryOptions(api, { ...scope, organizationId }),
    enabled: audience === "organization" && organizationId !== null,
    retry: false,
  });
  const retention = useQuery({
    queryKey: protectedQueryKey(
      { ...scope, organizationId },
      "auditRetention.get",
      {},
    ),
    queryFn: async ({ signal }) => {
      const result = await api.auditRetention.get({
        organizationId: organizationId ?? "",
        signal,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: audience === "organization" && organizationId !== null &&
      !forbidden,
    retry: false,
  });
  const people = useMemo(
    () =>
      new Map(
        (members.data?.items ?? []).map((
          member,
        ) => [member.id, member] as const),
      ),
    [members.data],
  );
  const rows: AuditEventItem[] = events.isError
    ? []
    : events.data?.pages.flatMap((page) => page.items) ?? [];
  const paging = usePagedFocus("audit", {
    pending: events.isFetchingNextPage,
    failed: events.isFetchNextPageError,
    rowCount: rows.length,
    hasMore: events.hasNextPage,
    rowSelector: phone ? '[role="listitem"]' : undefined,
  });
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const whenFull = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "long",
    timeZone,
  });
  const label = (key: Readonly<Record<string, MessageKey>>, id: string) =>
    key[id] ? translate(key[id]) : id;

  /** A person, a service account or the system, by name; never a bare identifier. */
  const actorOf = (row: AuditEventItem) => {
    if (!row.principalId) {
      return {
        name: translate("settings.audit.actor.system"),
        detail: null,
        serviceAccount: false,
      };
    }
    const person = people.get(row.principalId);
    if (!person) {
      return {
        name: translate("settings.audit.actor.unknown"),
        detail: shortId(row.principalId),
        serviceAccount: false,
      };
    }
    const serviceAccount = person.principalType !== "human";
    return {
      name: person.displayName,
      detail: serviceAccount
        ? translate("settings.audit.actor.serviceAccount")
        : null,
      serviceAccount,
    };
  };
  /** The kind and the name of what changed; the kind and a short identifier when the name is not known. */
  const targetOf = (row: AuditEventItem) => {
    const kind = KIND_KEYS[row.resourceType]
      ? translate(KIND_KEYS[row.resourceType])
      : spellOut(row.resourceType);
    const known = people.get(row.resourceId)?.displayName ??
      (row.resourceId === organizationId ? organization.data?.name : undefined);
    return { kind, name: known ?? null, id: shortId(row.resourceId) };
  };

  const filtered = operation !== "" || period !== DEFAULT_PERIOD;
  const clearFilters = () => {
    setOperation("");
    setPeriod(DEFAULT_PERIOD);
  };
  const retry = () => {
    void events.refetch().then((result) => {
      if (result.isSuccess) {
        focusAfterPaint(() => {
          const heading = document.querySelector<HTMLElement>(
            '[data-testid^="audit-"] h1',
          );
          if (heading) heading.tabIndex = -1;
          return heading;
        });
      }
    });
  };
  const columnOf = <Row,>(
    id: ColumnId,
    cell: (row: Row) => ReactNode,
  ): UI.DataTableColumn<Row> => {
    const { header, ...layout } = COLUMN_LAYOUT[id];
    return { id, header: translate(header), ...layout, cell };
  };
  const loading = events.isPending && !offlineRead;
  const empty = !events.isPending && !events.isError && rows.length === 0;
  const showTable = !offlineRead && !events.isPending && !events.isError &&
    rows.length > 0;
  const badgeTone = (row: AuditEventItem) => failed(row) ? "danger" : "plain";
  return (
    <>
      <ShellActiveNavigation id="settings" />
      <UI.SettingsContent
        data-testid={`audit-${audience}`}
        variant="wide"
      >
        <UI.PageHeader
          flush
          heroActions
          variant="list"
          title={translate("settings.audit.title")}
          description={audience === "organization"
            ? translate("settings.audit.description.organization", {
              organization: organization.data?.name ??
                translate("settings.audit.thisOrganization"),
            })
            : translate("settings.audit.description.installation")}
          actions={audience === "organization" && organizationId && !forbidden
            ? <AuditExportDialog organizationId={organizationId} />
            : undefined}
        />
        {forbidden
          ? (
            <UI.AlertBanner tone="information">
              {translate("settings.audit.forbidden")}
            </UI.AlertBanner>
          )
          : (
            <>
              <form
                aria-label={translate("settings.audit.filters")}
                onSubmit={(event) => event.preventDefault()}
              >
                <UI.Inline gap="compact">
                  <UI.Combobox
                    appearance="filter"
                    label={translate("settings.audit.filter.operation")}
                    value={operation}
                    onChange={(event) => setOperation(event.target.value)}
                    options={[
                      {
                        value: "",
                        label: translate("settings.audit.filter.operation.all"),
                      },
                      ...SCOPE_OPERATIONS[audience].map((value) => ({
                        value,
                        label: label(OPERATION_KEYS, value),
                      })),
                    ]}
                  />
                  <UI.Combobox
                    appearance="filter"
                    label={translate("settings.audit.filter.since")}
                    value={String(period)}
                    onChange={(event) =>
                      setPeriod(Number(event.target.value) as Period)}
                    options={PERIODS.map((value) => ({
                      value: String(value),
                      label: translate(PERIOD_KEYS[value]),
                    }))}
                  />
                  {retention.data?.retentionDays
                    ? (
                      <UI.HelpTip
                        label={translate("settings.audit.help.label")}
                      >
                        {translate("settings.audit.help.retention", {
                          days: retention.data.retentionDays,
                        })}
                      </UI.HelpTip>
                    )
                    : null}
                </UI.Inline>
              </form>
              {events.isError
                ? (
                  <LoadFailed
                    data-testid="audit-error"
                    error={events.error}
                    page={false}
                    action={
                      <UI.Button
                        loading={events.isRefetching}
                        onClick={retry}
                        type="button"
                        variant="secondary"
                      >
                        {translate("settings.audit.error.retry")}
                      </UI.Button>
                    }
                    description={translate("settings.audit.error.description")}
                    title={translate("settings.audit.error.title")}
                  />
                )
                : null}
              {offlineRead
                ? (
                  <OfflineRead
                    page
                    message={translate("settings.audit.offline")}
                  />
                )
                : null}
              {loading
                ? (
                  <UI.Panel
                    data-testid="audit-loading"
                    padding={phone ? "padded" : "flush"}
                  >
                    {phone
                      ? (
                        <LoadingRows
                          label={translate("settings.audit.loading")}
                          rows={4}
                        />
                      )
                      : (
                        <div
                          aria-busy="true"
                          aria-label={translate("settings.audit.loading")}
                          role="status"
                        >
                          <UI.DataTable<number>
                            caption={translate("settings.audit.table.caption")}
                            captionHidden
                            columns={COLUMN_IDS.map((id) =>
                              columnOf(id, () => <UI.Skeleton shape="text" />)
                            )}
                            emptyMessage=""
                            error=""
                            getRowKey={String}
                            rowSize="double"
                            rows={PLACEHOLDER_ROWS}
                            state="ready"
                            variant="ruled"
                          />
                        </div>
                      )}
                  </UI.Panel>
                )
                : null}
              {empty
                ? (
                  <UI.Panel data-testid="audit-empty">
                    <UI.EmptyState
                      action={filtered
                        ? (
                          <UI.Button
                            onClick={clearFilters}
                            type="button"
                            variant="secondary"
                          >
                            {translate("settings.audit.empty.clear")}
                          </UI.Button>
                        )
                        : undefined}
                      description={translate(
                        filtered
                          ? "settings.audit.empty.filtered.description"
                          : "settings.audit.empty.none.description",
                      )}
                      layout="centered"
                      title={translate(
                        filtered
                          ? "settings.audit.empty.filtered.title"
                          : "settings.audit.empty.none.title",
                      )}
                      titleStyle="heading"
                      variant={filtered ? "filtered" : "firstUse"}
                    />
                  </UI.Panel>
                )
                : null}
              {showTable
                ? (
                  <UI.Panel data-testid="audit-log" padding="flush">
                    {phone
                      ? (
                        <div
                          aria-label={translate("settings.audit.table.caption")}
                          data-paged-list="audit"
                          role="list"
                        >
                          {rows.map((row) => {
                            const actor = actorOf(row);
                            const target = targetOf(row);
                            return (
                              <div key={row.id} role="listitem" tabIndex={-1}>
                                <UI.ListRow
                                  controlLabel={translate(
                                    "settings.audit.sheet.open",
                                    {
                                      action: label(
                                        OPERATION_KEYS,
                                        row.operation,
                                      ),
                                    },
                                  )}
                                  detail={
                                    <>
                                      {actor.name} · {target.name
                                        ? `${target.kind} · ${target.name}`
                                        : `${target.kind} · ${target.id}`}
                                      <br />
                                      {when.format(new Date(row.createdAt))}
                                    </>
                                  }
                                  onSelect={() =>
                                    setSelected(row)}
                                  selected={selected?.id === row.id}
                                  size="tall"
                                  title={label(OPERATION_KEYS, row.operation)}
                                  trailing={
                                    <UI.Badge tone={badgeTone(row)}>
                                      {label(OUTCOME_KEYS, row.outcome)}
                                    </UI.Badge>
                                  }
                                />
                              </div>
                            );
                          })}
                        </div>
                      )
                      : (
                        <div data-paged-list="audit">
                          <UI.DataTable<AuditEventItem>
                            caption={translate("settings.audit.table.caption")}
                            captionHidden
                            columns={[
                              columnOf(
                                "when",
                                (row: AuditEventItem) => (
                                  <UI.Text>
                                    <time dateTime={row.createdAt}>
                                      {when.format(new Date(row.createdAt))}
                                    </time>
                                  </UI.Text>
                                ),
                              ),
                              columnOf("actor", (row: AuditEventItem) => {
                                const actor = actorOf(row);
                                return (
                                  <UI.Stack
                                    gap="none"
                                    title={row.principalId ?? ""}
                                  >
                                    <UI.Text>{actor.name}</UI.Text>
                                    {actor.detail
                                      ? (
                                        <UI.DataText variant="timestamp">
                                          {actor.detail}
                                        </UI.DataText>
                                      )
                                      : null}
                                  </UI.Stack>
                                );
                              }),
                              columnOf(
                                "action",
                                (row: AuditEventItem) => (
                                  <UI.Text>
                                    {label(OPERATION_KEYS, row.operation)}
                                  </UI.Text>
                                ),
                              ),
                              columnOf("target", (row: AuditEventItem) => {
                                const target = targetOf(row);
                                return (
                                  <UI.Stack gap="none" title={row.resourceId}>
                                    <UI.Text>
                                      {target.kind}
                                      {target.name ? ` · ${target.name}` : null}
                                    </UI.Text>
                                    {target.name
                                      ? null
                                      : (
                                        <UI.DataText variant="timestamp">
                                          {target.id}
                                        </UI.DataText>
                                      )}
                                  </UI.Stack>
                                );
                              }),
                              columnOf(
                                "outcome",
                                (row: AuditEventItem) => (
                                  <UI.Badge tone={badgeTone(row)}>
                                    {label(OUTCOME_KEYS, row.outcome)}
                                  </UI.Badge>
                                ),
                              ),
                            ]}
                            emptyMessage=""
                            error=""
                            getRowKey={(row) => row.id}
                            onSelectRow={setSelected}
                            rowSize="double"
                            rows={rows}
                            selectedRowKey={selected?.id ?? null}
                            state="ready"
                            variant="ruled"
                          />
                        </div>
                      )}
                  </UI.Panel>
                )
                : null}
              {events.hasNextPage
                ? (
                  <UI.Inline>
                    <UI.Button
                      data-paged-more="audit"
                      data-paged-retry={events.isFetchNextPageError
                        ? "audit"
                        : undefined}
                      loading={events.isFetchingNextPage}
                      onClick={() => {
                        paging.ask();
                        void events.fetchNextPage();
                      }}
                      type="button"
                      variant="secondary"
                    >
                      {translate("settings.audit.loadMore")}
                    </UI.Button>
                  </UI.Inline>
                )
                : null}
              {audience === "organization" && organizationId
                ? <AuditRetentionControl organizationId={organizationId} />
                : null}
            </>
          )}
      </UI.SettingsContent>
      <UI.Sheet
        dismissLabel={translate("settings.audit.sheet.close")}
        onOpenChange={(open) => !open && setSelected(null)}
        open={selected !== null}
        title={selected
          ? label(OPERATION_KEYS, selected.operation)
          : translate("settings.audit.sheet.title")}
        variant="side"
      >
        {selected
          ? (
            <UI.DescriptionList data-testid="audit-event-detail">
              <UI.DescriptionItem
                description={whenFull.format(new Date(selected.createdAt))}
                title={translate("settings.audit.column.when")}
              />
              <UI.DescriptionItem
                description={(() => {
                  const actor = actorOf(selected);
                  return (
                    <UI.Stack gap="none">
                      <UI.Text>
                        {actor.serviceAccount
                          ? `${actor.name} · ${
                            translate("settings.audit.actor.serviceAccount")
                          }`
                          : actor.name}
                      </UI.Text>
                      {selected.principalId
                        ? (
                          <UI.DataText translate="no" variant="timestamp">
                            {selected.principalId}
                          </UI.DataText>
                        )
                        : null}
                    </UI.Stack>
                  );
                })()}
                title={translate("settings.audit.column.actor")}
              />
              <UI.DescriptionItem
                description={(() => {
                  const target = targetOf(selected);
                  return (
                    <UI.Stack gap="none">
                      <UI.Text>
                        {target.name
                          ? `${target.kind} · ${target.name}`
                          : target.kind}
                      </UI.Text>
                      <UI.DataText translate="no" variant="timestamp">
                        {selected.resourceId}
                      </UI.DataText>
                    </UI.Stack>
                  );
                })()}
                title={translate("settings.audit.column.target")}
              />
              <UI.DescriptionItem
                description={
                  <UI.Badge tone={badgeTone(selected)}>
                    {label(OUTCOME_KEYS, selected.outcome)}
                  </UI.Badge>
                }
                title={translate("settings.audit.column.outcome")}
              />
              <UI.DescriptionItem
                description={
                  <UI.DataText variant="code">
                    {selected.requestId}
                  </UI.DataText>
                }
                title={translate("settings.audit.sheet.request")}
              />
              {failed(selected) || reasonOf(selected) !== null
                ? (
                  <UI.DescriptionItem
                    description={reasonOf(selected)?.[1] ??
                      translate("settings.audit.sheet.noReason")}
                    title={translate("settings.audit.sheet.reason")}
                  />
                )
                : null}
              {Object.entries(selected.details ?? {}).filter(([key]) =>
                key !== reasonOf(selected)?.[0]
              ).map(([key, value]) => (
                <UI.DescriptionItem
                  description={typeof value === "string" && !UUID.test(value)
                    ? value
                    : (
                      <UI.DataText variant="code">
                        {typeof value === "string"
                          ? value
                          : JSON.stringify(value)}
                      </UI.DataText>
                    )}
                  key={key}
                  title={spellOut(key)}
                />
              ))}
            </UI.DescriptionList>
          )
          : null}
      </UI.Sheet>
    </>
  );
}
