import { type ReactNode, useMemo, useState } from "react";
import { CircleHelpIcon, XIcon } from "lucide-react";
import { LoadFailedAction } from "@/components/load-failed";
import { LoadingButton } from "@/components/loading-button";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice,
  Panel,
} from "@/components/page-layout";
import { RailPanel } from "@/components/page-rail/page-rail";
import { SelectField } from "@/components/select-field";
import { SettingsPage } from "@/components/settings/settings-page";
import { LoadingRows, NothingHereState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { MessageKey } from "@bakery/i18n";
import type { AuditEventItem } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { isForbiddenFailure } from "../app/async-state.ts";
import { LoadFailed, OfflineRead, useOffline } from "../shell/offline-read.tsx";
import { focusAfterPaint, usePagedFocus } from "../app/focus.ts";
import { organizationQueryOptions } from "../api/query.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import * as organizationSelection from "../app/organization-selection.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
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
  Record<ColumnId, { header: MessageKey; className: string }>
> = {
  when: { header: "settings.audit.column.when", className: "w-48" },
  actor: { header: "settings.audit.column.actor", className: "w-1/5" },
  action: { header: "settings.audit.column.action", className: "w-2/9" },
  target: { header: "settings.audit.column.target", className: "" },
  outcome: { header: "settings.audit.column.outcome", className: "w-1/8" },
};
const PLACEHOLDER_ROWS = [0, 1, 2, 3];

function RetentionHelp(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={label}
          className="text-muted-foreground pointer-coarse:size-11"
          onBlur={() => setOpen(false)}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CircleHelpIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="flex flex-col gap-1 text-sm"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <p className="font-medium">{label}</p>
        <p className="text-muted-foreground">{children}</p>
      </PopoverContent>
    </Popover>
  );
}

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
  const loading = events.isPending && !offlineRead;
  const empty = !events.isPending && !events.isError && rows.length === 0;
  const showTable = !offlineRead && !events.isPending && !events.isError &&
    rows.length > 0;
  const badgeVariant = (row: AuditEventItem) =>
    failed(row) ? "destructive" : "outline";
  const caption = translate("settings.audit.table.caption");
  const tableOf = (body: ReactNode) => (
    <Table className="table-fixed">
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          {COLUMN_IDS.map((id) => (
            <TableHead
              className={COLUMN_LAYOUT[id].className}
              key={id}
              scope="col"
            >
              {translate(COLUMN_LAYOUT[id].header)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{body}</TableBody>
    </Table>
  );
  const stacked = (title: ReactNode, line: ReactNode, hover?: string) => (
    <div className="flex min-w-0 flex-col" title={hover}>
      <span className="break-words">{title}</span>
      {line}
    </div>
  );
  const cellsOf = (row: AuditEventItem): Record<ColumnId, ReactNode> => {
    const actor = actorOf(row);
    const target = targetOf(row);
    return {
      when: (
        <Button
          aria-pressed={selected?.id === row.id}
          className="h-auto w-full cursor-pointer justify-start rounded-none border-0 p-0 text-left font-normal whitespace-normal underline-offset-4 hover:bg-transparent hover:underline active:not-aria-[haspopup]:translate-y-0"
          onClick={() => setSelected(row)}
          type="button"
          variant="ghost"
        >
          <time className="break-words" dateTime={row.createdAt}>
            {when.format(new Date(row.createdAt))}
          </time>
        </Button>
      ),
      actor: stacked(
        actor.name,
        actor.detail
          ? (
            <DataText className="text-muted-foreground">
              {actor.detail}
            </DataText>
          )
          : null,
        row.principalId ?? "",
      ),
      action: (
        <span className="break-words">
          {label(OPERATION_KEYS, row.operation)}
        </span>
      ),
      target: stacked(
        <>
          {target.kind}
          {target.name ? ` · ${target.name}` : null}
        </>,
        target.name
          ? null
          : <DataText className="text-muted-foreground">{target.id}</DataText>,
        row.resourceId,
      ),
      outcome: (
        <Badge variant={badgeVariant(row)}>
          {label(OUTCOME_KEYS, row.outcome)}
        </Badge>
      ),
    };
  };
  const loadingTable = tableOf(
    PLACEHOLDER_ROWS.map((placeholder) => (
      <TableRow key={placeholder}>
        {COLUMN_IDS.map((id) => (
          <TableCell className="py-3" key={id}>
            <Skeleton className="h-4 w-3/4" />
          </TableCell>
        ))}
      </TableRow>
    )),
  );
  const eventTable = tableOf(
    rows.map((row) => {
      const cells = cellsOf(row);
      return (
        <TableRow
          data-state={selected?.id === row.id ? "selected" : undefined}
          key={row.id}
        >
          {COLUMN_IDS.map((id) => (
            <TableCell
              className="py-3 align-top whitespace-normal"
              key={id}
            >
              {cells[id]}
            </TableCell>
          ))}
        </TableRow>
      );
    }),
  );
  const eventList = (
    <div
      aria-label={caption}
      data-paged-list="audit"
      role="list"
      className="flex flex-col divide-y"
    >
      {rows.map((row) => {
        const actor = actorOf(row);
        const target = targetOf(row);
        const action = label(OPERATION_KEYS, row.operation);
        return (
          <div key={row.id} role="listitem" tabIndex={-1}>
            <Button
              aria-label={translate("settings.audit.sheet.open", { action })}
              aria-pressed={selected?.id === row.id}
              className="h-auto w-full cursor-pointer items-start justify-start gap-3 rounded-none border-0 px-0 py-3 text-left font-normal whitespace-normal hover:bg-transparent active:not-aria-[haspopup]:translate-y-0 aria-pressed:bg-muted"
              onClick={() => setSelected(row)}
              type="button"
              variant="ghost"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-sm font-medium break-words">
                  {action}
                </span>
                <span className="text-xs text-muted-foreground break-words">
                  {actor.name} · {target.name
                    ? `${target.kind} · ${target.name}`
                    : `${target.kind} · ${target.id}`}
                  <br />
                  {when.format(new Date(row.createdAt))}
                </span>
              </span>
              <Badge variant={badgeVariant(row)}>
                {label(OUTCOME_KEYS, row.outcome)}
              </Badge>
            </Button>
          </div>
        );
      })}
    </div>
  );
  const detailOf = (event: AuditEventItem) => {
    const actor = actorOf(event);
    const target = targetOf(event);
    const reason = reasonOf(event);
    return (
      <DetailList data-testid="audit-event-detail">
        <DetailItem
          description={whenFull.format(new Date(event.createdAt))}
          title={translate("settings.audit.column.when")}
        />
        <DetailItem
          description={stacked(
            actor.serviceAccount
              ? `${actor.name} · ${
                translate("settings.audit.actor.serviceAccount")
              }`
              : actor.name,
            event.principalId
              ? (
                <DataText className="text-muted-foreground" translate="no">
                  {event.principalId}
                </DataText>
              )
              : null,
          )}
          title={translate("settings.audit.column.actor")}
        />
        <DetailItem
          description={stacked(
            target.name ? `${target.kind} · ${target.name}` : target.kind,
            <DataText className="text-muted-foreground" translate="no">
              {event.resourceId}
            </DataText>,
          )}
          title={translate("settings.audit.column.target")}
        />
        <DetailItem
          description={
            <Badge variant={badgeVariant(event)}>
              {label(OUTCOME_KEYS, event.outcome)}
            </Badge>
          }
          title={translate("settings.audit.column.outcome")}
        />
        <DetailItem
          description={<DataText>{event.requestId}</DataText>}
          title={translate("settings.audit.sheet.request")}
        />
        {failed(event) || reason !== null
          ? (
            <DetailItem
              description={reason?.[1] ??
                translate("settings.audit.sheet.noReason")}
              title={translate("settings.audit.sheet.reason")}
            />
          )
          : null}
        {Object.entries(event.details ?? {}).filter(([key]) =>
          key !== reason?.[0]
        ).map(([key, value]) => (
          <DetailItem
            description={typeof value === "string" && !UUID.test(value)
              ? value
              : (
                <DataText>
                  {typeof value === "string" ? value : JSON.stringify(value)}
                </DataText>
              )}
            key={key}
            title={spellOut(key)}
          />
        ))}
      </DetailList>
    );
  };
  return (
    <>
      <SettingsPage
        claimBreadcrumbs={false}
        rail={audience === "organization" && organizationId && !forbidden
          ? (
            <RailPanel
              defaultOpen
              phone={phone}
              title={translate("settings.audit.rail.title")}
            >
              <p className="text-sm leading-6 text-subtle">
                {translate("settings.audit.rail.body")}
              </p>
              <div className="mt-3 pb-1">
                <AuditExportDialog organizationId={organizationId} />
              </div>
            </RailPanel>
          )
          : undefined}
        data-testid={`audit-${audience}`}
        description={audience === "organization"
          ? translate("settings.audit.description.organization", {
            organization: organization.data?.name ??
              translate("settings.audit.thisOrganization"),
          })
          : translate("settings.audit.description.installation")}
        title={translate("settings.audit.title")}
      >
        {forbidden
          ? (
            <Notice tone="information">
              {translate("settings.audit.forbidden")}
            </Notice>
          )
          : (
            <>
              <form
                aria-label={translate("settings.audit.filters")}
                onSubmit={(event) => event.preventDefault()}
              >
                <div className="flex flex-wrap items-end gap-3">
                  <SelectField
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
                  <SelectField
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
                      <div className="flex h-9 items-center">
                        <RetentionHelp
                          label={translate("settings.audit.help.label")}
                        >
                          {translate("settings.audit.help.retention", {
                            days: retention.data.retentionDays,
                          })}
                        </RetentionHelp>
                      </div>
                    )
                    : null}
                </div>
              </form>
              {events.isError
                ? (
                  <LoadFailed
                    data-testid="audit-error"
                    error={events.error}
                    page={false}
                    action={
                      <LoadFailedAction
                        busy={events.isRefetching}
                        onClick={retry}
                        type="button"
                      >
                        {translate("settings.audit.error.retry")}
                      </LoadFailedAction>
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
                  <Panel data-testid="audit-loading">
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
                          {loadingTable}
                        </div>
                      )}
                  </Panel>
                )
                : null}
              {empty
                ? (
                  <Panel data-testid="audit-empty">
                    <NothingHereState
                      action={filtered
                        ? {
                          label: translate("settings.audit.empty.clear"),
                          onClick: clearFilters,
                        }
                        : undefined}
                      description={translate(
                        filtered
                          ? "settings.audit.empty.filtered.description"
                          : "settings.audit.empty.none.description",
                      )}
                      size="panel"
                      title={translate(
                        filtered
                          ? "settings.audit.empty.filtered.title"
                          : "settings.audit.empty.none.title",
                      )}
                    />
                  </Panel>
                )
                : null}
              {showTable
                ? (
                  <Panel data-testid="audit-log">
                    {phone
                      ? eventList
                      : <div data-paged-list="audit">{eventTable}</div>}
                  </Panel>
                )
                : null}
              {events.hasNextPage
                ? (
                  <div className="flex">
                    <LoadingButton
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
                    </LoadingButton>
                  </div>
                )
                : null}
              {audience === "organization" && organizationId
                ? <AuditRetentionControl organizationId={organizationId} />
                : null}
            </>
          )}
      </SettingsPage>
      <Sheet
        onOpenChange={(open) => !open && setSelected(null)}
        open={selected !== null}
      >
        <SheetContent
          aria-describedby={undefined}
          className="overflow-y-auto"
          showCloseButton={false}
          side="right"
        >
          <SheetHeader className="flex-row items-start justify-between gap-2">
            <SheetTitle>
              {selected
                ? label(OPERATION_KEYS, selected.operation)
                : translate("settings.audit.sheet.title")}
            </SheetTitle>
            <SheetClose asChild>
              <Button
                aria-label={translate("settings.audit.sheet.close")}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </SheetClose>
          </SheetHeader>
          <div className="px-4 pb-4">
            {selected ? detailOf(selected) : null}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
