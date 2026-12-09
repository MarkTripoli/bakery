import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { RepositoryProfileResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  applicationQueryOptions,
  effectiveAccessQueryOptions,
  integrationConnectionQueryOptions,
  repositoryProfilesListQueryOptions,
  repositoryQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { settingsCrumb } from "../shell/settings-crumb.tsx";
import { PROJECTS_HOME } from "../shell/breadcrumb-paths.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { useCursorPages } from "../app/cursor-pages/useCursorPages.ts";
import { CheckHostsCard } from "./projects/CheckHostsCard.tsx";
import { parseHostParam } from "./projects/check-hosts-state.ts";
import { NamesCard } from "./projects/NamesCard.tsx";
import { PreviewCommandCard } from "./projects/PreviewCommandCard.tsx";
import { ReadinessStep } from "./projects/ReadinessStep.tsx";
import { useCheckView } from "./projects/use-check-view.ts";
import { standingOf } from "./projects/check-state.ts";
import { SupportDetails } from "./projects/SupportDetails.tsx";
import { TestNameDialog } from "./projects/TestNameDialog.tsx";
import { EditRepositoryDialog } from "./projects/EditRepositoryDialog.tsx";
import { useArchiveRepository } from "./projects/use-archive-repository.ts";
import { WorkingSettingsSheet } from "./projects/WorkingSettingsSheet.tsx";
import {
  activeProfile,
  branchesOf,
  isCheckMade,
  needsCheck as needsCheckOf,
  setupBadge,
} from "./projects/repository-state.ts";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

/** Versions are read a page at a time; the page wants every one so the next number is right. */
const PROFILE_PAGE = 100;

/**
 * One repository (design-ux, #65): a header with what is known about its
 * setup and a list of the steps that make Bakery ready to work in it. The
 * connection and the working settings are shown here; the readiness check is
 * still the earlier page until its own slice.
 */
export function RepositoryPage(
  { repositoryId }: { readonly repositoryId: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const browserOffline = useOffline();
  const phone = useShellViewport() === "phone";
  // The check being shown is in the address, so a reload or a shared link
  // shows the same one; no other check is known to the page.
  const address = useSearch({ strict: false }) as {
    check?: string;
    settings?: boolean;
    hosts?: "allow";
    host?: string;
  };
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const repository = useQuery(repositoryQueryOptions(api, scope, repositoryId));
  const checkId = address.check ?? repository.data?.latestCheckId ?? null;
  const application = useQuery({
    ...applicationQueryOptions(
      api,
      scope,
      repository.data?.applicationId ?? "",
    ),
    enabled: repository.data !== undefined,
  });
  const connection = useQuery({
    ...integrationConnectionQueryOptions(
      api,
      scope,
      repository.data?.integrationConnectionId ?? "",
    ),
    enabled: repository.data !== undefined,
  });
  const profilesQuery = useQuery({
    ...repositoryProfilesListQueryOptions(api, scope, repositoryId, {
      limit: PROFILE_PAGE,
    }),
    enabled: repository.data !== undefined,
  });
  const profiles = useCursorPages<RepositoryProfileResponse>(
    profilesQuery,
    `${scope.sessionGeneration}:${
      scope.organizationId ?? "none"
    }:${repositoryId}`,
    useCallback((cursor) =>
      queryClient.fetchQuery(
        repositoryProfilesListQueryOptions(api, scope, repositoryId, {
          cursor,
          limit: PROFILE_PAGE,
        }),
      ), [api, queryClient, scope, repositoryId]),
  );
  // Read every version, so the next number and the one in use are right.
  const { hasNext, loadingMore, moreError, loadMore } = profiles;
  useEffect(() => {
    if (hasNext && !loadingMore && !moreError) loadMore();
  }, [hasNext, loadingMore, moreError, loadMore]);

  const [sheet, setSheet] = useState(address.settings === true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const openSheet = () => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setSheet(true);
  };
  const closeSheet = () => {
    setSheet(false);
    focusAfterPaint(() => opener.current);
  };

  const current = repository.data;
  const archiveChange = useArchiveRepository(current);
  const info = useCheckView(
    { id: repositoryId, applicationId: current?.applicationId ?? "" },
    checkId,
    current !== undefined,
  );
  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <UI.Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
          settingsCrumb(translate("shell.states.settingsTitle")),
          {
            href: PROJECTS_HOME,
            label: translate("projects.list.title" as never),
          },
          {
            label: current === undefined
              ? translate("projects.repository.breadcrumb" as never)
              : `${current.owner}/${current.name}`,
          },
        ]}
      />
    </ShellSlot>
  );
  const refuses = useAccessRefusal();
  const title = current === undefined
    ? translate("projects.repository.breadcrumb" as never)
    : `${current.owner}/${current.name}`;

  const loadFailure = repository.isError
    ? repository.error
    : profilesQuery.isError
    ? profilesQuery.error
    : undefined;
  if (current === undefined || loadFailure !== undefined) {
    const forbidden = refuses(loadFailure);
    const notFound = !forbidden && failureStatus(loadFailure) === 404;
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="repository-page" variant="wide">
          <UI.PageHeader variant="list" flush title={title} />
          {loadFailure === undefined
            ? (
              <LoadingArea page>
                <UI.Stack gap="standard" aria-busy="true">
                  <UI.Text variant="muted" role="status">
                    {translate("projects.repository.loading" as never)}
                  </UI.Text>
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                </UI.Stack>
              </LoadingArea>
            )
            : forbidden
            ? <NoAccess page={translate("projects.list.title" as never)} />
            : notFound
            ? (
              <UI.EmptyState
                title={translate("projects.repository.notFound.title" as never)}
                description={translate(
                  "projects.repository.notFound.description" as never,
                )}
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() => void navigate({ to: PROJECTS_HOME })}
                  >
                    {translate("projects.repository.back" as never)}
                  </UI.Button>
                }
                variant="firstUse"
              />
            )
            : (
              <LoadFailed
                error={loadFailure}
                title={translate(
                  (asyncKindForError(loadFailure) === "offline"
                    ? "library.offlineTitle"
                    : "projects.repository.error.title") as never,
                )}
                description={translate(
                  (asyncKindForError(loadFailure) === "offline"
                    ? "library.offlineDescription"
                    : "projects.repository.error.description") as never,
                )}
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() => {
                      void repository.refetch();
                      void profilesQuery.refetch();
                    }}
                  >
                    {translate("projects.repository.error.retry" as never)}
                  </UI.Button>
                }
              />
            )}
        </UI.SettingsContent>
      </>
    );
  }

  const active = activeProfile(current, profiles.items);
  const settingsLoading = profilesQuery.isPending;
  const settingsOffline = browserOffline && settingsLoading;
  const connectionOffline = browserOffline && connection.isPending;
  const archived = current.archivedAt !== null;
  const status = (value: "done" | "loading" | "todo" | "unknown") =>
    translate(`projects.repository.status.${value}` as never);
  const account = connection.data?.label ?? "";
  const connectionWorks = connection.data?.status === "enabled";
  // The header says where the setup stands when it is known: Archived and Not
  // set up from the repository itself, Ready or Check failed from the check
  // for the version in use (and only when the connection works too); with no
  // check known for that version it says nothing, never a guess.
  const setup = setupBadge(current);
  // No check named in the address: a check-made version in use is itself the
  // evidence that a check passed for it (the server puts a version made by a
  // check in use only when the check passed, and a person's save replaces it),
  // so the page agrees with the sheet instead of saying nothing.
  const madeByCheck = active !== null && isCheckMade(active.config);
  const standing = connectionWorks
    ? standingOf(info.view, info.observedRevision, active?.revision ?? null) ??
      (info.view.kind === "none" && madeByCheck ? "ready" : null)
    : null;
  // A person's version is in use over one a check made: tasks start, and stop at
  // the steps where Bakery runs its checks until the check passes again.
  const needsCheck = connectionWorks &&
    needsCheckOf(active, profiles.items) && standing === null;

  // On a wide screen the page's actions are in the top bar; on a phone they
  // follow the title (the header's own actions row is for the phone only).
  const rulesButton = (
    <UI.Button
      variant="secondary"
      onClick={() =>
        void navigate({
          to: "/projects/repositories/$repositoryId/rules",
          params: { repositoryId: current.id },
        })}
    >
      {translate("projects.repository.rules" as never)}
    </UI.Button>
  );
  const moreMenu = (
    <UI.Inline gap="compact" data-trailing-popover={phone ? "start" : ""}>
      <UI.Popover
        label={translate("projects.repository.moreNamed" as never, {
          name: title,
        })}
        variant="interactive"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        triggerAppearance="toolbar"
        trigger={
          <>
            {translate("projects.repository.more" as never)}
            <UI.VisuallyHidden>
              {translate("projects.repository.moreAbout" as never, {
                name: title,
              })}
            </UI.VisuallyHidden>
          </>
        }
      >
        <UI.Menu
          aria-label={translate("projects.repository.moreNamed" as never, {
            name: title,
          })}
          items={[
            ...(canManage && !archived
              ? [{
                id: "edit",
                label: translate("projects.repository.edit.menu" as never),
              }]
              : []),
            {
              id: "test",
              label: translate("projects.repository.test.menu" as never),
            },
            ...(canManage
              ? [{
                id: archived ? "restore" : "archive",
                label: translate(
                  (archived
                    ? "projects.repository.restore"
                    : "projects.repository.archive") as never,
                ),
              }]
              : []),
          ]}
          onSelect={(id) => {
            const trigger = document.querySelector<HTMLElement>(
              '[data-testid="repository-page"] .ui-popover__trigger, .bakery-top-bar__actions .ui-popover__trigger',
            );
            setMenuOpen(false);
            if (id === "edit") {
              opener.current = trigger;
              setSaved(false);
              setEditing(true);
            } else if (id === "test") {
              opener.current = trigger;
              setTesting(true);
            } else if (id === "archive") {
              opener.current = trigger;
              archiveChange.clearFailure();
              setArchiving(true);
            } else if (id === "restore") {
              void archiveChange.run(false);
            }
          }}
        />
      </UI.Popover>
    </UI.Inline>
  );
  const actions = (
    <UI.Inline gap="compact">
      {rulesButton}
      {moreMenu}
    </UI.Inline>
  );
  // The next action of the setup: at the end of the step's line, label-wide;
  // full width in the step's detail only on a phone.
  const choose = (
    <UI.Button
      variant="primary"
      disabled={profiles.state !== "ready" || archived}
      onClick={openSheet}
    >
      {translate("projects.repository.step.settings.choose" as never)}
    </UI.Button>
  );
  return (
    <>
      {breadcrumbs}
      {!phone ? <ShellSlot name="actions">{actions}</ShellSlot> : null}
      <UI.SettingsContent data-testid="repository-page" variant="wide">
        <UI.PageHeader
          variant="list"
          flush
          title={title}
          subtitle={
            <UI.Stack gap="compact">
              <UI.Text variant="muted">
                {translate("projects.repository.subtitle" as never, {
                  application: application.data?.name ?? "",
                  branch: current.defaultBranch,
                })}
              </UI.Text>
              {setup === null && standing === null && !needsCheck
                ? null
                : (
                  <UI.Inline gap="compact">
                    {setup !== null
                      ? (
                        <UI.Badge tone="neutral">
                          {translate(`projects.list.badge.${setup}` as never)}
                        </UI.Badge>
                      )
                      : (
                        <UI.Badge
                          tone={needsCheck
                            ? "warning"
                            : standing === "ready"
                            ? "success"
                            : "danger"}
                          data-testid="repository-standing"
                        >
                          {translate(
                            (needsCheck
                              ? "projects.repository.badge.checkNeeded"
                              : standing === "ready"
                              ? "projects.repository.badge.ready"
                              : "projects.repository.badge.checkFailed") as never,
                          )}
                        </UI.Badge>
                      )}
                  </UI.Inline>
                )}
            </UI.Stack>
          }
          actions={phone ? actions : null}
        />
        <UI.Stack gap="spacious">
          {access.isSuccess && !canManage
            ? (
              <UI.InlineNotice tone="information">
                {translate("projects.repository.adminOnly" as never)}
              </UI.InlineNotice>
            )
            : null}
          {saved
            ? (
              <UI.InlineNotice tone="success" role="status">
                {translate("projects.repository.edit.saved" as never)}
              </UI.InlineNotice>
            )
            : null}
          {archived
            ? (
              <UI.InlineNotice tone="information">
                {translate("projects.repository.archivedNotice" as never)}
              </UI.InlineNotice>
            )
            : null}
          <UI.ListSection
            flush
            title={translate("projects.repository.setup.title" as never)}
            variant="list"
          >
            <UI.StepList
              label={translate("projects.repository.setup.label" as never)}
              data-testid="repository-setup"
            >
              <UI.StepItem
                data-testid="setup-connection"
                status={connection.isError || connectionOffline
                  ? "unknown"
                  : connection.data === undefined
                  ? "running"
                  : connectionWorks
                  ? "done"
                  : "failed"}
                statusLabel={connection.isError || connectionOffline
                  ? status("unknown")
                  : connection.data === undefined
                  ? status("loading")
                  : connectionWorks
                  ? status("done")
                  : status("todo")}
                title={translate(
                  "projects.repository.step.connection.title" as never,
                )}
                summary={connection.isError
                  ? translate(
                    "projects.repository.step.connection.unknown" as never,
                  )
                  : connectionOffline
                  ? <OfflineRead />
                  : connection.data === undefined
                  ? undefined
                  : translate(
                    (connectionWorks
                      ? "projects.repository.step.connection.done"
                      : "projects.repository.step.connection.problem") as never,
                    { account },
                  )}
                action={connection.isError || (connection.data !== undefined &&
                    !connectionWorks)
                  ? (
                    <UI.Button
                      variant="text"
                      onClick={() =>
                        void navigate({
                          to: "/settings/organization/integrations",
                        })}
                    >
                      {translate(
                        "projects.repository.step.connection.open" as never,
                      )}
                    </UI.Button>
                  )
                  : undefined}
              />
              <UI.StepItem
                data-testid="setup-settings"
                status={settingsOffline
                  ? "unknown"
                  : active === null
                  ? "running"
                  : "done"}
                statusLabel={settingsOffline
                  ? status("unknown")
                  : settingsLoading
                  ? status("loading")
                  : status(active === null ? "todo" : "done")}
                title={translate(
                  "projects.repository.step.settings.title" as never,
                )}
                summary={settingsOffline
                  ? <OfflineRead />
                  : settingsLoading
                  ? undefined
                  : active === null
                  ? translate("projects.repository.step.settings.todo" as never)
                  : translate(
                    "projects.repository.step.settings.done" as never,
                    {
                      branches: branchesOf(active.config).join(", "),
                      version: active.revision,
                    },
                  )}
                action={settingsLoading
                  ? undefined
                  : active === null
                  ? phone ? undefined : choose
                  : (
                    <UI.Button
                      variant="text"
                      disabled={profiles.state !== "ready" || archived}
                      onClick={openSheet}
                    >
                      {translate(
                        "projects.repository.step.settings.change" as never,
                      )}
                    </UI.Button>
                  )}
              >
                {!settingsLoading && active === null && phone
                  ? choose
                  : undefined}
              </UI.StepItem>
              <ReadinessStep
                repository={current}
                info={info}
                profiles={profiles.items}
                needsCheck={needsCheckOf(active, profiles.items)}
                active={active}
                canManage={canManage}
                onStarted={(id) =>
                  void navigate({
                    to: "/projects/repositories/$repositoryId",
                    params: { repositoryId: current.id },
                    search: { check: id, settings: undefined },
                    replace: true,
                  })}
              />
            </UI.StepList>
          </UI.ListSection>
          <UI.Text variant="muted">
            {translate(
              (standing === "ready"
                ? "projects.repository.setup.footnoteReady"
                : needsCheck
                ? "projects.repository.setup.footnoteCheckNeeded"
                : standing === "failed"
                ? "projects.repository.setup.footnoteCheckFailed"
                : "projects.repository.setup.footnote") as never,
            )}
          </UI.Text>
          <CheckHostsCard
            repository={current}
            canManage={canManage}
            allow={address.hosts === "allow"
              ? { hosts: parseHostParam(address.host) }
              : null}
            onAllowHandled={() =>
              void navigate({
                to: "/projects/repositories/$repositoryId",
                params: { repositoryId: current.id },
                search: {
                  check: address.check,
                  settings: address.settings,
                },
                replace: true,
                resetScroll: false,
              })}
          />
          <PreviewCommandCard repository={current} canManage={canManage} />
          <NamesCard repository={current} canManage={canManage} />
          <SupportDetails
            repository={current}
            active={active}
            checkId={checkId}
          />
        </UI.Stack>
        {testing
          ? (
            <TestNameDialog
              repository={current}
              onClose={() => {
                setTesting(false);
                focusAfterPaint(() => opener.current);
              }}
            />
          )
          : null}
        {editing
          ? (
            <EditRepositoryDialog
              repository={current}
              onClose={() => {
                setEditing(false);
                focusAfterPaint(() => opener.current);
              }}
              onSaved={() => {
                setEditing(false);
                setSaved(true);
                focusAfterPaint(() => opener.current);
              }}
            />
          )
          : null}
        {archiving
          ? (
            <UI.AlertDialog
              open
              onOpenChange={(open) => {
                if (!open) {
                  setArchiving(false);
                  focusAfterPaint(() => opener.current);
                }
              }}
              state={archiveChange.pending ? "confirming" : "open"}
              title={translate(
                "projects.repository.archiveDialog.title" as never,
                {
                  name: title,
                },
              )}
              cancelAction={
                <UI.Button
                  variant="secondary"
                  onClick={() => {
                    setArchiving(false);
                    focusAfterPaint(() => opener.current);
                  }}
                >
                  {translate("core.actions.cancel" as never)}
                </UI.Button>
              }
              confirmAction={
                <UI.Button
                  variant="primary"
                  disabled={archiveChange.pending}
                  onClick={() =>
                    void archiveChange.run(true).then((done) => {
                      if (done) setArchiving(false);
                    })}
                >
                  {translate(
                    "projects.repository.archiveDialog.confirm" as never,
                  )}
                </UI.Button>
              }
            >
              <UI.Stack gap="compact">
                <UI.Text>
                  {translate("projects.repository.archiveDialog.body" as never)}
                </UI.Text>
                <UI.Text variant="muted">
                  {translate(
                    "projects.repository.archiveDialog.restore" as never,
                  )}
                </UI.Text>
                {archiveChange.failure !== null
                  ? (
                    <UI.InlineNotice tone="error">
                      {translate(
                        `projects.list.failure.${archiveChange.failure}` as never,
                      )}
                    </UI.InlineNotice>
                  )
                  : null}
              </UI.Stack>
            </UI.AlertDialog>
          )
          : null}
        {sheet
          ? (
            <WorkingSettingsSheet
              repository={current}
              profiles={profiles.items}
              active={active}
              canManage={canManage}
              offline={offline}
              onClose={closeSheet}
            />
          )
          : null}
      </UI.SettingsContent>
    </>
  );
}
