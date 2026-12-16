import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { NothingHereState } from "@/components/states";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import type { ApplicationResponse, RepositoryResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectionRepositoriesQueryOptions,
  effectiveAccessQueryOptions,
  projectApplicationsPagesQueryOptions,
  projectRepositoriesQueryOptions,
} from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { focusAfterPaint, usePagedFocus } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { settingsCrumb } from "../shell/settings-crumb.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  ApplicationDialog,
  type ApplicationDraft,
} from "./projects/ApplicationDialog.tsx";
import {
  AddRepositoryDialog,
  type AddRepositoryDraft,
} from "./projects/AddRepositoryDialog.tsx";
import { ProjectRows } from "./projects/ProjectRows.tsx";
import {
  candidates as candidatesOf,
  hasArchived,
  repositoryAttention,
  repositoryName,
  sections,
} from "./projects/project-state.ts";
import {
  type ProjectFailure,
  projectFailure,
  useProjectMutations,
} from "./projects/useProjectMutations.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

type Dialog =
  | { readonly kind: "add" }
  | {
    readonly kind: "application";
    readonly application: ApplicationResponse | null;
  }
  | { readonly kind: "archive"; readonly application: ApplicationResponse }
  | null;

/**
 * The applications Bakery works for and the repositories in each, with what
 * is missing for a repository named in a sentence and one button on every row.
 * Administrators add applications and repositories here; everyone else reads.
 */
export function ProjectsPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const applications = useInfiniteQuery(
    projectApplicationsPagesQueryOptions(api, scope),
  );
  const repositories = useQuery(projectRepositoriesQueryOptions(api, scope));
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [failure, setFailure] = useState<ProjectFailure | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const mutations = useProjectMutations();

  const applicationItems = useMemo(
    () => applications.data?.pages.flatMap((page) => page.items) ?? [],
    [applications.data],
  );
  const repositoryItems = repositories.data?.items ?? [];
  const phone = useShellViewport() === "phone";
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = sections(applicationItems, repositoryItems, showArchived)
    .map((group) => ({
      ...group,
      repositories: group.repositories.filter((repository) =>
        needle === "" ||
        repositoryName(repository).toLowerCase().includes(needle)
      ),
    }))
    .filter((group) => needle === "" || group.repositories.length > 0);
  const attention = repositories.isSuccess
    ? repositoryAttention(repositoryItems)
    : null;
  const lead = attention === null
    ? translate("projects.list.description" as never)
    : translate("projects.list.lead" as never, {
      attention: attention.waiting,
      total: attention.total,
    });
  const empty = applications.isSuccess && applicationItems.length === 0 &&
    repositories.isSuccess && repositoryItems.length === 0;
  const connection = useQuery(
    connectionRepositoriesQueryOptions(
      api,
      scope,
      canManage && (dialog?.kind === "add" || empty),
    ),
  );
  const candidates = useMemo(
    () => candidatesOf(connection.data?.resources ?? [], repositoryItems),
    [connection.data, repositoryItems],
  );
  const githubConnected = (connection.data?.connections.length ?? 0) > 0;

  const paging = usePagedFocus("projects", {
    pending: applications.isFetchingNextPage,
    failed: applications.isFetchNextPageError,
    rowCount: applicationItems.length,
    hasMore: Boolean(applications.hasNextPage),
  });
  useEffect(() => setShowArchived(false), [scope.organizationId]);

  const open = (next: Dialog) => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setFailure(null);
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    focusAfterPaint(() => opener.current);
  };
  const openRepository = (repository: RepositoryResponse) =>
    void navigate({
      to: "/projects/repositories/$repositoryId",
      params: { repositoryId: repository.id },
      search: { check: undefined, settings: undefined },
    });

  const addRepository = async (draft: AddRepositoryDraft) => {
    setFailure(null);
    try {
      const applicationId = "id" in draft.application
        ? draft.application.id
        : (await mutations.createApplication.mutateAsync({
          slug: draft.application.create.slug,
          name: draft.application.create.name,
          description: "",
        })).id;
      const created = await mutations.createRepository.mutateAsync({
        applicationId,
        slug: draft.slug,
        integrationConnectionId: draft.candidate.resource.connectionId,
        providerRepoId: draft.candidate.resource.externalId,
        owner: draft.candidate.owner,
        name: draft.candidate.name,
        defaultBranch: draft.branch,
      });
      setDialog(null);
      openRepository(created);
    } catch (error) {
      setFailure(projectFailure(error));
    }
  };
  const saveApplication = async (
    application: ApplicationResponse | null,
    draft: ApplicationDraft,
  ) => {
    setFailure(null);
    try {
      if (application === null) {
        await mutations.createApplication.mutateAsync({
          slug: draft.slug,
          name: draft.name,
          description: draft.description,
        });
      } else {
        await mutations.updateApplication.mutateAsync({
          application,
          input: { name: draft.name },
        });
      }
      close();
    } catch (error) {
      setFailure(projectFailure(error));
    }
  };
  const archive = async (
    application: ApplicationResponse,
    restore: boolean,
  ) => {
    setFailure(null);
    try {
      await mutations.updateApplication.mutateAsync({
        application,
        input: { archivedAt: restore ? null : new Date().toISOString() },
      });
      if (!restore) close();
    } catch (error) {
      setFailure(projectFailure(error));
    }
  };

  const refuses = useAccessRefusal();
  const forbidden = (applications.isError && refuses(applications.error)) ||
    (repositories.isError && refuses(repositories.error));
  const applicationsFailed = applications.isError &&
    applicationItems.length === 0;
  const repositoriesFailed = repositories.isError &&
    repositories.data === undefined;
  const loadOffline = (applicationsFailed || repositoriesFailed) &&
    asyncKindForError(
        applicationsFailed ? applications.error : repositories.error,
      ) === "offline";
  const loadFailed = !forbidden && (applicationsFailed || repositoriesFailed);
  const loading = applications.isPending || repositories.isPending;

  const addButton = canManage
    ? (
      <Button
        type="button"
        disabled={offline}
        onClick={() => open({ kind: "add" })}
      >
        {translate("projects.list.add.button" as never)}
      </Button>
    )
    : null;
  const newApplicationButton = canManage
    ? (
      <Button
        type="button"
        disabled={offline}
        onClick={() => open({ kind: "application", application: null })}
        variant="outline"
      >
        {translate("projects.list.application.new" as never)}
      </Button>
    )
    : null;

  return (
    <>
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            settingsCrumb(translate("shell.states.settingsTitle")),
            { label: translate("projects.list.title" as never) },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="projects-page" variant="wide">
        <PageHeader
          variant="list"
          flush
          heroActions
          title={translate("projects.list.title" as never)}
          subtitle={lead}
          actions={canManage && !empty
            ? (
              <div className="flex flex-wrap items-center gap-2">
                {phone ? null : newApplicationButton}
                {addButton}
              </div>
            )
            : null}
        />
        {offline && !loading
          ? (
            <ArtifactNotice tone="information">
              {translate("projects.list.offline" as never)}
            </ArtifactNotice>
          )
          : null}
        {forbidden
          ? <NoAccess page={translate("projects.list.title" as never)} />
          : loading
          ? (
            <LoadingArea
              page
              offlineMessage={translate(
                "shell.states.areaOfflineProjects" as never,
              )}
            >
              <div className="flex flex-col gap-4" aria-busy="true">
                <p className="text-sm text-muted-foreground" role="status">
                  {translate("projects.list.loading" as never)}
                </p>
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            </LoadingArea>
          )
          : loadFailed
          ? (
            <LoadFailedState
              scene={loadOffline ? "offline" : "server-error"}
              title={translate(
                (loadOffline
                  ? "projects.list.offlineTitle"
                  : "projects.list.error.title") as never,
              )}
              description={translate(
                (loadOffline
                  ? "projects.list.offlineDescription"
                  : "projects.list.error.description") as never,
              )}
              action={
                <LoadFailedAction
                  onClick={() => {
                    void applications.refetch();
                    void repositories.refetch();
                  }}
                >
                  {translate("projects.list.retry" as never)}
                </LoadFailedAction>
              }
            />
          )
          : empty
          ? connection.isSuccess && !githubConnected
            ? (
              <NothingHereState
                title={translate("projects.list.empty.noGithub.title" as never)}
                description={translate(
                  (canManage
                    ? "projects.list.empty.noGithub.description"
                    : "projects.list.empty.adminOnly") as never,
                )}
                action={canManage
                  ? {
                    label: translate("projects.list.openIntegrations" as never),
                    onClick: () =>
                      void navigate({
                        to: "/settings/organization/integrations",
                      }),
                  }
                  : undefined}
              />
            )
            : (
              <NothingHereState
                title={translate("projects.list.empty.title" as never)}
                description={
                  <>
                    {translate(
                      (canManage
                        ? "projects.list.empty.description"
                        : "projects.list.empty.adminOnly") as never,
                    )}
                    {addButton
                      ? (
                        <span className="mt-4 flex justify-center">
                          {addButton}
                        </span>
                      )
                      : null}
                  </>
                }
              />
            )
          : (
            <div className="flex flex-col gap-6" data-paged-list="projects">
              {repositories.data?.truncated
                ? (
                  <ArtifactNotice tone="warning">
                    {translate("projects.list.truncated" as never)}
                  </ArtifactNotice>
                )
                : null}
              {repositoryItems.length > 0
                ? (
                  <div
                    className="relative flex min-w-0 items-center"
                    data-slot="search-field"
                  >
                    <SearchIcon
                      aria-hidden="true"
                      className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
                    />
                    <Input
                      className="pr-9 pl-8"
                      aria-label={translate("projects.list.search" as never)}
                      placeholder={translate("projects.list.search" as never)}
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.currentTarget.value)}
                    />
                    {query.length > 0
                      ? (
                        <Button
                          aria-label={translate(
                            "core.actions.clearSearch" as never,
                          )}
                          className="absolute right-0.5"
                          onClick={() => setQuery("")}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      )
                      : null}
                  </div>
                )
                : null}
              {needle !== "" && groups.length === 0
                ? (
                  <NothingHereState
                    size="panel"
                    title={translate("projects.list.noMatch.title" as never, {
                      text: query.trim(),
                    })}
                    description={translate(
                      "projects.list.noMatch.description" as never,
                    )}
                    action={{
                      label: translate("core.actions.clearSearch" as never),
                      onClick: () => setQuery(""),
                    }}
                  />
                )
                : null}
              {groups.map((
                { application, hiddenArchived, repositories: own },
              ) => (
                <div key={application.id} data-application-id={application.id}>
                  <div className="flex flex-col gap-2">
                    <div
                      className="flex flex-wrap items-center gap-2 justify-between"
                      data-trailing-popover=""
                    >
                      <div className="flex flex-col gap-1">
                        <h2 className="text-base font-medium">
                          {application.name}
                          {application.archivedAt !== null
                            ? (
                              <>
                                {" "}
                                <Badge variant="secondary">
                                  {translate(
                                    "projects.list.badge.archived" as never,
                                  )}
                                </Badge>
                              </>
                            )
                            : null}
                        </h2>
                        <p className="text-sm text-muted-foreground">
                          {translate(
                            "projects.list.application.count" as never,
                            { count: own.length },
                          )}
                        </p>
                      </div>
                      {canManage
                        ? (
                          <DropdownMenu
                            open={menuFor === application.id}
                            onOpenChange={(next) =>
                              setMenuFor(next ? application.id : null)}
                          >
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                data-application-more={application.id}
                                variant="outline"
                              >
                                {translate(
                                  "projects.list.application.more" as never,
                                )}
                                <span className="sr-only">
                                  {translate(
                                    "projects.list.application.moreAbout" as never,
                                    { application: application.name },
                                  )}
                                </span>
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              aria-label={translate(
                                "projects.list.application.moreNamed" as never,
                                { application: application.name },
                              )}
                            >
                              {[
                                {
                                  id: "rename",
                                  label: translate(
                                    "projects.list.application.rename" as never,
                                  ),
                                },
                                {
                                  id: application.archivedAt === null
                                    ? "archive"
                                    : "restore",
                                  label: translate(
                                    (application.archivedAt === null
                                      ? "projects.list.application.archive"
                                      : "projects.list.application.restore") as never,
                                  ),
                                },
                              ].map((item) => (
                                <DropdownMenuItem
                                  key={item.id}
                                  disabled={offline}
                                  onSelect={() => {
                                    const trigger = document.querySelector<
                                      HTMLElement
                                    >(
                                      `[data-application-more="${application.id}"]`,
                                    );
                                    setMenuFor(null);
                                    if (item.id === "rename") {
                                      open({
                                        kind: "application",
                                        application,
                                      });
                                    } else if (item.id === "archive") {
                                      open({ kind: "archive", application });
                                    } else void archive(application, true);
                                    if (
                                      trigger !== null && item.id !== "restore"
                                    ) {
                                      opener.current = trigger;
                                    }
                                  }}
                                >
                                  {item.label}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )
                        : null}
                    </div>
                    {own.length > 0
                      ? (
                        <ProjectRows
                          onOpen={openRepository}
                          repositories={own}
                          translate={translate}
                        />
                      )
                      : (
                        <p className="text-sm text-muted-foreground">
                          {translate(
                            (hiddenArchived > 0
                              ? "projects.list.application.onlyArchived"
                              : "projects.list.application.noRepositories") as never,
                          )}
                        </p>
                      )}
                  </div>
                </div>
              ))}
              {applications.isFetchNextPageError
                ? (
                  <ArtifactNotice tone="error">
                    {translate("projects.list.pagination.error" as never)}
                  </ArtifactNotice>
                )
                : null}
              {applications.hasNextPage
                ? (
                  <Button
                    type="button"
                    data-paged-more="projects"
                    data-paged-retry={applications.isFetchNextPageError
                      ? "projects"
                      : undefined}
                    disabled={applications.isFetchingNextPage}
                    onClick={() => {
                      paging.ask("more", applicationItems.length);
                      void applications.fetchNextPage();
                    }}
                    variant="outline"
                  >
                    {applications.isFetchingNextPage
                      ? translate(
                        "projects.list.pagination.loadingMore" as never,
                      )
                      : applications.isFetchNextPageError
                      ? translate("projects.list.retry" as never)
                      : translate("projects.list.pagination.loadMore" as never)}
                  </Button>
                )
                : null}
              <div className="flex flex-wrap items-center gap-2">
                {phone ? newApplicationButton : null}
                {hasArchived(applicationItems, repositoryItems)
                  ? (
                    <Button
                      type="button"
                      aria-pressed={showArchived}
                      onClick={() => setShowArchived(!showArchived)}
                      variant="ghost"
                    >
                      {translate(
                        (showArchived
                          ? "projects.list.archived.hide"
                          : "projects.list.archived.show") as never,
                      )}
                    </Button>
                  )
                  : null}
              </div>
            </div>
          )}
      </SettingsContent>
      {dialog?.kind === "add"
        ? (
          <AddRepositoryDialog
            applications={applicationItems}
            candidates={candidates}
            failure={failure}
            githubMissing={connection.isSuccess && !githubConnected}
            loadFailed={connection.isError}
            loading={connection.isPending}
            pending={mutations.createRepository.isPending ||
              mutations.createApplication.isPending}
            onClose={close}
            onSubmit={(draft) => void addRepository(draft)}
          />
        )
        : null}
      {dialog?.kind === "application"
        ? (
          <ApplicationDialog
            application={dialog.application}
            failure={failure}
            pending={mutations.createApplication.isPending ||
              mutations.updateApplication.isPending}
            onClose={close}
            onSubmit={(draft) =>
              void saveApplication(dialog.application, draft)}
          />
        )
        : null}
      {dialog?.kind === "archive"
        ? (
          <ArtifactAlertDialog
            open
            busy={mutations.updateApplication.isPending}
            onOpenChange={(openState) => !openState && close()}
            title={translate("projects.list.archiveDialog.title" as never, {
              application: dialog.application.name,
            })}
            cancelAction={
              <Button type="button" onClick={close} variant="outline">
                {translate("core.actions.cancel" as never)}
              </Button>
            }
            confirmAction={
              <Button
                type="button"
                aria-busy={mutations.updateApplication.isPending || undefined}
                disabled={mutations.updateApplication.isPending}
                onClick={() => void archive(dialog.application, false)}
              >
                {mutations.updateApplication.isPending
                  ? <Loader2Icon className="animate-spin" aria-hidden="true" />
                  : null}
                {translate("projects.list.application.archive" as never)}
              </Button>
            }
          >
            <div className="flex flex-col gap-2">
              <p className="text-sm">
                {translate("projects.list.archiveDialog.body" as never)}
              </p>
              <p className="text-sm text-muted-foreground">
                {translate("projects.list.archiveDialog.restore" as never)}
              </p>
              {failure !== null
                ? (
                  <ArtifactNotice tone="error">
                    {translate(`projects.list.failure.${failure}` as never)}
                  </ArtifactNotice>
                )
                : null}
            </div>
          </ArtifactAlertDialog>
        )
        : null}
    </>
  );
}
