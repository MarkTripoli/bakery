import { type ReactNode, useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { LoadingButton } from "@/components/loading-button";
import {
  ConfirmDialog,
  DataText,
  Notice,
  PageCrumbs,
  Panel,
} from "@/components/page-layout";
import { LoadingRows, NothingHereState } from "@/components/states";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { SetupKey } from "@/components/ui/code-block";
import { Combobox } from "@/components/ui/combobox";
import { DataTable } from "@/components/ui/data-table";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { StepItem, StepList } from "@/components/ui/step-list";
import type { ScimConnection } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { scimConnectionQueryOptions } from "../api/query.ts";
import { failureStatus, isForbiddenFailure } from "../app/async-state.ts";
import { useSingleFlightSubmit } from "../app/auth-form.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { CopyValueButton } from "./CopyValueButton.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

type Credential = ScimConnection["credentials"][number];
type Failure = "error" | "conflict" | "forbidden";
type Pending = "rotate" | "revoke" | null;

/** The setup guide's three steps, in the order an administrator does them. */
const GUIDE_STEPS = [
  "settings.scim.guide.copyAddress",
  "settings.scim.guide.createToken",
  "settings.scim.guide.paste",
] as const;

const LIFETIMES = [30, 90, 365, 730] as const;
const OVERLAPS = [0, 30, 1440] as const;
/** A token that expires within this many days is flagged with a Rotate action. */
const EXPIRY_WARNING_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The group names the server maps to a role, and the role each one gives. */
const ROLE_GROUPS = [
  { group: "bakery-admin", role: "admin" },
  { group: "bakery-developer", role: "developer" },
  { group: "bakery-viewer", role: "viewer" },
  { group: "bakery-guest", role: "guest" },
] as const;
type RoleGroup = (typeof ROLE_GROUPS)[number];

/**
 * A person who cannot manage SCIM is refused: a change answers 403, and the
 * real server answers a plain member's read with 404 (observed against the
 * real API in sso-real-api.spec.ts), so a refused read is either.
 */
function isRefusedRead(error: unknown): boolean {
  return isForbiddenFailure(error) || failureStatus(error) === 404;
}

function failureKind(error: unknown): Failure {
  if (isForbiddenFailure(error)) return "forbidden";
  return failureStatus(error) === 409 ? "conflict" : "error";
}

/**
 * `/settings/scim`: the organization's SCIM provisioning connection. Admins
 * create it, rotate its credential and revoke it. The bearer secret exists
 * only in this component's state, once, right after create or rotate; it is
 * never written to the query cache, storage or the URL, and it is cleared on
 * dismissal and on leaving the page.
 */
export function ScimConnectionPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const lifetimeId = useId();
  const [lifetime, setLifetime] = useState<number>(365);
  const [overlap, setOverlap] = useState<number>(0);
  const [pending, setPending] = useState<Pending>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const connectionOptions = scimConnectionQueryOptions(api, scope);
  const connection = useQuery(connectionOptions);
  const offline = useOffline();
  useEffect(() => () => setSecret(null), []);

  const organizationId = scope.organizationId;
  const data = connection.data;
  const forbidden = failure === "forbidden" ||
    (connection.isError && isRefusedRead(connection.error));
  const phone = useShellViewport() === "phone";
  // The phone list drops the time so a date never wraps: "Nov 12, 2026".
  const shortDate = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      }).format(new Date(value))
      : translate("settings.scim.never");

  const apply = (next: ScimConnection) =>
    queryClient.setQueryData(connectionOptions.queryKey, next);

  const [creating, create] = useSingleFlightSubmit(async () => {
    if (!organizationId) return;
    setFailure(null);
    const result = await api.scimConnection.create({
      organizationId,
      input: { expiresInDays: lifetime },
    });
    if (!result.ok) return setFailure(failureKind(result.error));
    apply(result.data.connection);
    setSecret(result.data.token);
    setCopied(false);
  });
  const [rotating, rotate] = useSingleFlightSubmit(async () => {
    if (!organizationId) return;
    setFailure(null);
    const result = await api.scimConnection.rotate({
      organizationId,
      input: {
        expiresInDays: lifetime,
        ...(overlap > 0 ? { previousCredentialsExpireInMinutes: overlap } : {}),
      },
    });
    setPending(null);
    if (!result.ok) return setFailure(failureKind(result.error));
    apply(result.data.connection);
    setSecret(result.data.token);
    setCopied(false);
  });
  const [revoking, revoke] = useSingleFlightSubmit(async () => {
    if (!organizationId) return;
    setFailure(null);
    const result = await api.scimConnection.revoke({ organizationId });
    setPending(null);
    if (!result.ok) return setFailure(failureKind(result.error));
    apply(result.data);
    setSecret(null);
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret ?? "");
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const status = data?.status ?? "none";
  // The token the identity provider uses is the active credential that
  // expires last. When none is active the connection still exists but
  // provisioning has stopped.
  const activeExpiries = (data?.credentials ?? [])
    .filter((row) => row.status === "active")
    .map((row) => new Date(row.expiresAt).getTime());
  const lastExpiry = activeExpiries.length > 0
    ? Math.max(...activeExpiries)
    : null;
  const tokenExpired = status === "active" && lastExpiry === null;
  const tokenExpiring = status === "active" && lastExpiry !== null &&
    lastExpiry - Date.now() <= EXPIRY_WARNING_DAYS * DAY_MS;
  const badgeStatus = tokenExpired ? "expired" : status;
  // The identity provider has used a token once it has synced; until then the
  // setup guide stays open.
  const hasSynced = (data?.credentials ?? []).some((row) =>
    row.lastUsedAt !== null
  );
  const lifetimeField = (
    <Combobox
      id={lifetimeId}
      label={translate("settings.scim.lifetime.label")}
      value={String(lifetime)}
      onChange={(event) => setLifetime(Number(event.target.value))}
      options={LIFETIMES.map((days) => ({
        value: String(days),
        label: translate("settings.scim.lifetime.days", { days }),
      }))}
    />
  );
  const gated = (content: ReactNode) => <div>{content}</div>;
  const createForm = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="flex flex-col gap-4">
        {lifetimeField}
        <LoadingButton className="self-start" type="submit" loading={creating}>
          {translate("settings.scim.create")}
        </LoadingButton>
      </div>
    </form>
  );
  const rotateButton = (
    <Button
      type="button"
      variant="outline"
      onClick={() => setPending("rotate")}
    >
      {translate("settings.scim.rotate")}
    </Button>
  );
  // The credential the identity provider holds: the active one that expires last.
  const shownCredential = (data?.credentials ?? [])
    .filter((row) => row.status === "active")
    .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
  const credentialsView = data
    ? (
      phone
        ? (
          <div
            aria-label={translate(
              "settings.scim.credentials.caption",
            )}
            data-testid="scim-credentials-list"
            role="list"
          >
            {data.credentials.map((row) => (
              <div key={row.id} role="listitem">
                <div className="flex min-w-0 flex-col gap-1 border-b py-3 text-sm last:border-b-0">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-medium">
                      {`${row.prefix}…`}
                    </span>
                    <ToneBadge
                      tone={row.status === "active" ? "success" : "neutral"}
                    >
                      <span className="sr-only">
                        {`${translate("settings.scim.column.status")}: `}
                      </span>
                      {translate(
                        `settings.scim.credential.${row.status}`,
                      )}
                    </ToneBadge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[
                      translate("settings.scim.credential.expires", {
                        date: shortDate(row.expiresAt),
                      }),
                      row.lastUsedAt
                        ? translate(
                          "settings.scim.credential.lastUsed",
                          {
                            date: shortDate(row.lastUsedAt),
                          },
                        )
                        : translate(
                          "settings.scim.credential.neverUsed",
                        ),
                    ].join(" · ")}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )
        : (
          <DataTable<Credential>
            caption={translate("settings.scim.credentials.caption")}
            captionHidden
            columns={[
              {
                id: "prefix",
                header: translate("settings.scim.column.prefix"),
                cell: (row) => `${row.prefix}…`,
              },
              {
                id: "status",
                header: translate("settings.scim.column.status"),
                cell: (row) =>
                  translate(
                    `settings.scim.credential.${row.status}`,
                  ),
              },
              {
                id: "expires",
                header: translate("settings.scim.column.expires"),
                cell: (row) => date(row.expiresAt),
              },
              {
                id: "lastUsed",
                header: translate("settings.scim.column.lastUsed"),
                cell: (row) => date(row.lastUsedAt),
              },
            ]}
            emptyMessage=""
            error=""
            getRowKey={(row) => row.id}
            rows={data.credentials}
            state="ready"
            variant="table"
          />
        )
    )
    : null;
  const revokeButton = (
    <Button
      type="button"
      variant="destructive"
      onClick={() => setPending("revoke")}
    >
      {translate("settings.scim.revoke")}
    </Button>
  );
  const failureNotice = failure === "conflict" || failure === "error"
    ? (
      <Notice
        role="alert"
        tone={failure === "conflict" ? "warning" : "error"}
      >
        {translate(
          failure === "conflict"
            ? "settings.scim.conflict"
            : "settings.scim.error",
        )}
      </Notice>
    )
    : null;
  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <PageCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            { label: translate("shell.navigation.userProvisioning") },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="scim-connection" variant="wide">
        <PageHeader
          aside={data && !forbidden
            ? (
              <ToneBadge
                data-testid="scim-status"
                tone={badgeStatus === "active"
                  ? "success"
                  : badgeStatus === "expired"
                  ? "danger"
                  : "neutral"}
              >
                {translate(`settings.scim.status.${badgeStatus}`)}
              </ToneBadge>
            )
            : undefined}
          description={translate("settings.scim.description")}
          flush
          title={translate("settings.scim.title")}
          variant="list"
        />
        {offline && connection.isPending && !forbidden
          ? <OfflineRead page />
          : forbidden
          ? (
            <Panel data-testid="scim-forbidden">
              <NothingHereState
                description={translate("settings.scim.forbidden")}
                size="panel"
                title={translate("settings.scim.forbiddenTitle")}
              />
            </Panel>
          )
          : connection.isPending
          ? (
            <Panel>
              <LoadingRows label={translate("settings.scim.loading")} />
            </Panel>
          )
          : connection.isError
          ? (
            <Panel>
              <LoadFailedState
                action={
                  <LoadFailedAction onClick={() => void connection.refetch()}>
                    {translate("core.actions.retry")}
                  </LoadFailedAction>
                }
                size="panel"
                title={translate("settings.scim.loadError")}
              />
            </Panel>
          )
          : null}
        {failureNotice}
        {secret
          ? (
            <Panel
              aria-label={translate("settings.scim.token.title")}
              data-testid="scim-token-once"
            >
              <Notice tone="success">
                <div className="flex flex-col gap-2">
                  {translate("settings.scim.token.warning")}
                  <SetupKey>{secret}</SetupKey>
                </div>
              </Notice>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" onClick={copy}>
                  {copied
                    ? translate("settings.scim.token.copied")
                    : translate("settings.scim.token.copy")}
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    setSecret(null);
                    setCopied(false);
                  }}
                >
                  {translate("settings.scim.token.done")}
                </Button>
              </div>
            </Panel>
          )
          : null}
        {data && !forbidden
          ? status === "none"
            ? (
              <Panel>
                <Empty
                  data-state="empty"
                  className="gap-3 p-6 font-sans text-foreground"
                >
                  <EmptyHeader>
                    <h2 className="text-sm font-medium text-foreground">
                      {translate("settings.scim.empty.title")}
                    </h2>
                    <EmptyDescription>
                      {translate("settings.scim.empty.description")}
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>{createForm}</EmptyContent>
                </Empty>
              </Panel>
            )
            : (
              <>
                {tokenExpired
                  ? (
                    <Notice
                      action={rotateButton}
                      data-testid="scim-token-expired"
                      tone="error"
                    >
                      {translate("settings.scim.expired")}
                    </Notice>
                  )
                  : tokenExpiring && lastExpiry !== null
                  ? (
                    <Notice
                      action={rotateButton}
                      data-testid="scim-token-expiring"
                      tone="warning"
                    >
                      {translate("settings.scim.expiring", {
                        date: shortDate(new Date(lastExpiry).toISOString()),
                      })}
                    </Notice>
                  )
                  : null}
                <Panel title={translate("settings.scim.connection.title")}>
                  {status === "active" && !hasSynced
                    ? (
                      <StepList
                        data-testid="scim-setup-guide"
                        label={translate("settings.scim.guide.label")}
                      >
                        {GUIDE_STEPS.map((step, index) => (
                          <StepItem
                            key={step}
                            number={index + 1}
                            status="upcoming"
                            statusLabel={translate("settings.scim.guide.step", {
                              number: index + 1,
                            })}
                            title={translate(step)}
                          />
                        ))}
                      </StepList>
                    )
                    : null}
                  <DescriptionList labels="quiet">
                    {data.baseUrl
                      ? (
                        <DescriptionItem
                          action={
                            <CopyValueButton
                              label={translate("settings.scim.baseUrl.copy")}
                              value={data.baseUrl}
                            />
                          }
                          actionPlacement="below"
                          description={<DataText>{data.baseUrl}</DataText>}
                          title={translate("settings.scim.baseUrl")}
                        />
                      )
                      : null}
                    {data.createdAt
                      ? (
                        <DescriptionItem
                          title={translate("settings.scim.created")}
                          description={date(data.createdAt)}
                        />
                      )
                      : null}
                  </DescriptionList>
                </Panel>
                <Panel
                  action={status === "active"
                    ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {gated(rotateButton)}
                        {revokeButton}
                      </div>
                    )
                    : undefined}
                  title={translate("settings.scim.credentials.title")}
                >
                  {status === "active" && !secret && shownCredential
                    ? (
                      <DescriptionList labels="quiet">
                        <DescriptionItem
                          description={`${shownCredential.prefix}… ${
                            translate("settings.scim.token.hidden")
                          }`}
                          title={translate("settings.scim.token.label")}
                        />
                      </DescriptionList>
                    )
                    : null}
                  {status !== "active" ? gated(createForm) : null}
                </Panel>
                {data.credentials.length > 0
                  ? (
                    <Panel
                      title={translate("settings.scim.credentials.caption")}
                    >
                      {credentialsView}
                    </Panel>
                  )
                  : null}
                <Panel title={translate("settings.scim.roles.title")}>
                  <DataTable<RoleGroup>
                    caption={translate("settings.scim.roles.caption")}
                    captionHidden
                    columns={[
                      {
                        id: "group",
                        header: translate("settings.scim.roles.group"),
                        cell: (row) => <DataText>{row.group}</DataText>,
                      },
                      {
                        id: "role",
                        header: translate("settings.scim.roles.role"),
                        cell: (row) => translate(`access.role.${row.role}`),
                      },
                    ]}
                    emptyMessage=""
                    error=""
                    getRowKey={(row) => row.group}
                    rows={[...ROLE_GROUPS]}
                    state="ready"
                    variant="table"
                  />
                  <p className="text-sm text-muted-foreground">
                    {translate("settings.scim.roles.default")}
                  </p>
                </Panel>
              </>
            )
          : null}
        <ConfirmDialog
          open={pending === "rotate"}
          onOpenChange={(open) => !open && setPending(null)}
          busy={rotating}
          title={translate("settings.scim.rotate.title")}
          cancelAction={
            <Button
              type="button"
              variant="outline"
              disabled={rotating}
              onClick={() => setPending(null)}
            >
              {translate("settings.scim.cancel")}
            </Button>
          }
          confirmAction={
            <LoadingButton
              type="button"
              loading={rotating}
              onClick={() => void rotate()}
            >
              {translate("settings.scim.rotate.confirm")}
            </LoadingButton>
          }
        >
          <div className="flex flex-col gap-4 text-foreground">
            <p>{translate("settings.scim.rotate.body")}</p>
            {lifetimeField}
            <Combobox
              label={translate("settings.scim.overlap.label")}
              value={String(overlap)}
              onChange={(event) => setOverlap(Number(event.target.value))}
              options={OVERLAPS.map((minutes) => ({
                value: String(minutes),
                label: translate(`settings.scim.overlap.${minutes}`),
              }))}
            />
          </div>
        </ConfirmDialog>
        <ConfirmDialog
          open={pending === "revoke"}
          onOpenChange={(open) => !open && setPending(null)}
          busy={revoking}
          title={translate("settings.scim.revoke.title")}
          cancelAction={
            <Button
              type="button"
              variant="outline"
              disabled={revoking}
              onClick={() => setPending(null)}
            >
              {translate("settings.scim.cancel")}
            </Button>
          }
          confirmAction={
            <LoadingButton
              type="button"
              variant="destructive"
              loading={revoking}
              onClick={() => void revoke()}
            >
              {translate("settings.scim.revoke.confirm")}
            </LoadingButton>
          }
        >
          <p>{translate("settings.scim.revoke.body")}</p>
        </ConfirmDialog>
      </SettingsContent>
    </>
  );
}
