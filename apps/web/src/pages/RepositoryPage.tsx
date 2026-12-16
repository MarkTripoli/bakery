import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { NothingHereState } from "@/components/states";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { StepItem, StepList } from "@/components/ui/step-list";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import type { RepositoryProfileResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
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
import { PROJECTS_HOME } from "../shell/breadcrumb-paths.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useCursorPages } from "../app/cursor-pages/useCursorPages.ts";
import {
  RepositoryBreadcrumbs,
  RepositoryFrame,
} from "./projects/RepositoryFrame.tsx";
import { CheckHostsCard } from "./projects/CheckHostsCard.tsx";
import { parseHostParam } from "./projects/check-hosts-state.ts";
import { NamesCard } from "./projects/NamesCard.tsx";
import { PreviewCommandCard } from "./projects/PreviewCommandCard.tsx";
import { ReadinessStep } from "./projects/ReadinessStep.tsx";
import { useCheckView } from "./projects/use-check-view.ts";
import { standingOf } from "./projects/check-state.ts";
import { SupportDetails } from "./projects/SupportDetails.tsx";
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
  const info = useCheckView(
    { id: repositoryId, applicationId: current?.applicationId ?? "" },
    checkId,
    current !== undefined,
  );
  const breadcrumbs = (
    <RepositoryBreadcrumbs
      name={current === undefined
        ? undefined
        : `${current.owner}/${current.name}`}
    />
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
        <SettingsContent data-testid="repository-page" variant="wide">
          <PageHeader variant="list" flush title={title} />
          {loadFailure === undefined
            ? (
              <LoadingArea page>
                <div className="flex flex-col gap-4" aria-busy="true">
                  <p className="text-sm text-muted-foreground" role="status">
                    {translate("projects.repository.loading" as never)}
                  </p>
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              </LoadingArea>
            )
            : forbidden
            ? <NoAccess page={translate("projects.list.title" as never)} />
            : notFound
            ? (
              <NothingHereState
                title={translate("projects.repository.notFound.title" as never)}
                description={translate(
                  "projects.repository.notFound.description" as never,
                )}
                action={{
                  label: translate("projects.repository.back" as never),
                  onClick: () => void navigate({ to: PROJECTS_HOME }),
                }}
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
                  <Button
                    type="button"
                    onClick={() => {
                      void repository.refetch();
                      void profilesQuery.refetch();
                    }}
                    variant="outline"
                  >
                    {translate("projects.repository.error.retry" as never)}
                  </Button>
                }
              />
            )}
        </SettingsContent>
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

  // The next action of the setup: at the end of the step's line, label-wide;
  // full width in the step's detail only on a phone.
  const choose = (
    <Button
      type="button"
      disabled={profiles.state !== "ready" || archived}
      onClick={openSheet}
    >
      {translate("projects.repository.step.settings.choose" as never)}
    </Button>
  );
  return (
    <>
      <RepositoryFrame
        repositoryId={current.id}
        tab="overview"
        testId="repository-page"
        status={setup !== null || (standing === null && !needsCheck)
          ? undefined
          : (
            <Badge
              variant={needsCheck
                ? "outline"
                : standing === "ready"
                ? "secondary"
                : "destructive"}
              data-testid="repository-standing"
            >
              {translate(
                (needsCheck
                  ? "projects.repository.badge.checkNeeded"
                  : standing === "ready"
                  ? "projects.repository.badge.ready"
                  : "projects.repository.badge.checkFailed") as never,
              )}
            </Badge>
          )}
      >
        <div className="flex flex-col gap-6">
          {access.isSuccess && !canManage
            ? (
              <ArtifactNotice tone="information">
                {translate("projects.repository.adminOnly" as never)}
              </ArtifactNotice>
            )
            : null}
          {archived
            ? (
              <ArtifactNotice tone="information">
                {translate("projects.repository.archivedNotice" as never)}
              </ArtifactNotice>
            )
            : null}
          <section className="flex flex-col gap-3">
            <h2 className="text-base font-medium">
              {translate("projects.repository.setup.title" as never)}
            </h2>
            <div className="rounded-lg border bg-card">
              <StepList
                label={translate("projects.repository.setup.label" as never)}
                data-testid="repository-setup"
              >
                <StepItem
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
                  action={connection.isError ||
                      (connection.data !== undefined &&
                        !connectionWorks)
                    ? (
                      <Button
                        type="button"
                        onClick={() =>
                          void navigate({
                            to: "/settings/organization/integrations",
                          })}
                        variant="ghost"
                      >
                        {translate(
                          "projects.repository.step.connection.open" as never,
                        )}
                      </Button>
                    )
                    : undefined}
                />
                <StepItem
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
                    ? translate(
                      "projects.repository.step.settings.todo" as never,
                    )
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
                      <Button
                        type="button"
                        disabled={profiles.state !== "ready" || archived}
                        onClick={openSheet}
                        variant="ghost"
                      >
                        {translate(
                          "projects.repository.step.settings.change" as never,
                        )}
                      </Button>
                    )}
                >
                  {!settingsLoading && active === null && phone
                    ? choose
                    : undefined}
                </StepItem>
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
              </StepList>
            </div>
          </section>
          <p className="text-sm text-muted-foreground">
            {translate(
              (standing === "ready"
                ? "projects.repository.setup.footnoteReady"
                : needsCheck
                ? "projects.repository.setup.footnoteCheckNeeded"
                : standing === "failed"
                ? "projects.repository.setup.footnoteCheckFailed"
                : "projects.repository.setup.footnote") as never,
            )}
          </p>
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
        </div>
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
      </RepositoryFrame>
    </>
  );
}
