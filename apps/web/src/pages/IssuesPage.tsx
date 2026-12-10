import { useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectionRepositoriesQueryOptions,
  effectiveAccessQueryOptions,
  externalTicketsPagesQueryOptions,
  repositoriesAllQueryOptions,
  ticketSourcesListQueryOptions,
} from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { usePagedFocus } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useConnectivity } from "../app/connectivity.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { IssuesList } from "./IssuesList.tsx";
import { IssuesRail } from "./issues/IssuesRail.tsx";
import { WorkTabs } from "./WorkTabs.tsx";
import { issuesInBatch, noticesFor } from "./issues/batch-notice-model.ts";
import { useLiveBatches } from "./issues/useLiveBatches.ts";
import { ChooseRepositoriesSheet } from "./ChooseRepositoriesSheet.tsx";
import { presetOfPolicy } from "./issue-sources.ts";
import {
  IssuesSourcesUnreadBanner,
  IssuesTroubleBanner,
} from "./IssuesTroubleBanner.tsx";
import { type StartRefusal, StartWorkDialog } from "./StartWorkDialog.tsx";
import { StartWorkNotices } from "./StartWorkNotices.tsx";
import {
  ageOf,
  ISSUE_FILTERS,
  type IssueFilter,
  issueMatchesFilter,
  issueNumber,
  type IssueRow,
  issueSnapshot,
  startOffer,
  troubleOf,
  unreadableOf,
} from "./issue-state.ts";

function issueSearchText(row: IssueRow): string {
  const { title, repository } = issueSnapshot(row);
  return [issueNumber(row), title, repository].filter((part) => part !== null)
    .join(" ").toLocaleLowerCase();
}

/** Issues are read 25 at a time. */
const PAGE_SIZE = 25;

/**
 * Can start and In progress are decided from each issue's saved check and
 * request, which the list route cannot filter on, so those views keep reading
 * pages while nothing matches, up to this many (200 issues), and then say so.
 */
const MAX_SEARCH_PAGES = 8;

/**
 * The GitHub issues Bakery has read for the organization, newest first, with
 * what can be started now by default. The list is the server's saved copy and
 * says how old it is; Refresh (administrators) asks the server to read GitHub
 * again.
 */
export function IssuesPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const [filter, setFilter] = useState<IssueFilter>("canStart");
  const [sourceId, setSourceId] = useState("");
  const [query, setQuery] = useState("");
  // The Choose repositories sheet: opened here, or by an issue that says its repository is off.
  const search = useSearch({ strict: false }) as {
    choose?: boolean;
    repository?: string;
  };
  const [choosing, setChoosingOpen] = useState(search.choose === true);
  const chooser = useRef<HTMLElement | null>(null);
  const setChoosing = (open: boolean) => {
    if (open) {
      chooser.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    }
    setChoosingOpen(open);
  };
  const [startFor, setStartFor] = useState<IssueRow | null>(null);
  // The row's Start work button that opened the confirmation.
  const opener = useRef<HTMLElement | null>(null);
  const [workStarted, setWorkStarted] = useState<number | null | false>(false);
  const [refusal, setRefusal] = useState<StartRefusal | null>(null);
  const offline = useConnectivity() === "offline";

  const state = filter === "closed" ? "closed" : "open";
  const issues = useInfiniteQuery(
    externalTicketsPagesQueryOptions(api, scope, {
      sourceId: sourceId || undefined,
      state,
      limit: PAGE_SIZE,
    }),
  );
  const sources = useQuery(ticketSourcesListQueryOptions(api, scope));
  const projectRepositories = useQuery(repositoriesAllQueryOptions(api, scope));
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  // Batches (#58): a live batch in the repository in view is said under the
  // header, and the issues it has taken wear "In the batch".
  const chosenRepositoryId = sourceId === ""
    ? null
    : sources.data?.items.find((source) => source.id === sourceId)
      ?.repositoryId ?? null;
  // A chosen repository with no Bakery repository behind it has no batches.
  const batchesInView = sourceId === "" || chosenRepositoryId !== null;
  const batches = useLiveBatches({
    repositoryId: chosenRepositoryId,
    enabled: access.data?.capabilities.includes("batch:read") === true &&
      batchesInView,
  });
  const batchNotices = batchesInView
    ? noticesFor(batches, chosenRepositoryId)
    : [];
  const inBatch = useMemo(
    () => issuesInBatch(batchesInView ? batches : []),
    [batches, batchesInView],
  );
  const batchRepositories = new Map<string, string>();
  for (const source of sources.data?.items ?? []) {
    const repository = projectRepositories.data?.find((entry) =>
      entry.id === source.repositoryId
    );
    if (repository !== undefined) {
      batchRepositories.set(
        repository.id,
        `${repository.owner}/${repository.name}`,
      );
    }
  }
  // Name the repository only when the list shows more than one.
  const nameBatchRepository = sourceId === "" && batchRepositories.size > 1;

  const rows = useMemo(
    () => issues.data?.pages.flatMap((page) => page.items) ?? [],
    [issues.data],
  );
  const offSourceIds = new Set(
    (sources.data?.items ?? []).filter((source) => !source.enabled).map((
      source,
    ) => source.id),
  );
  const repositoryOff = (row: IssueRow) => offSourceIds.has(row.ticketSourceId);
  const needle = query.trim().toLocaleLowerCase();
  const visible = rows.filter((row) =>
    issueMatchesFilter(row, filter, repositoryOff(row)) &&
    (needle === "" || issueSearchText(row).includes(needle))
  );
  const loading = issues.isPending || sources.isPending;
  const searchable = filter === "canStart" || filter === "inProgress" ||
    needle !== "";
  const searchKey = needle !== "" ? "query" : filter;
  const pagesRead = issues.data?.pages.length ?? 0;
  // Nothing matches yet but more pages exist: keep looking rather than say
  // "nothing" over a Load more button.
  const searching = searchable && visible.length === 0 &&
    issues.hasNextPage && !issues.isFetchNextPageError &&
    pagesRead < MAX_SEARCH_PAGES;
  // The search gave up at the page limit: say how far it looked.
  const searchedPartly = searchable && visible.length === 0 &&
    issues.hasNextPage && !searching && !loading;
  const fetchMore = issues.fetchNextPage;
  const fetchingMore = issues.isFetchingNextPage;
  useEffect(() => {
    if (searching && !fetchingMore) void fetchMore();
  }, [searching, fetchingMore, pagesRead, fetchMore]);
  const repositories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      const name = issueSnapshot(row).repository;
      if (name && !seen.has(row.ticketSourceId)) {
        seen.set(row.ticketSourceId, name);
      }
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const paging = usePagedFocus("issues", {
    pending: issues.isFetchingNextPage,
    failed: issues.isFetchNextPageError,
    rowCount: rows.length,
    hasMore: Boolean(issues.hasNextPage),
  });
  // A different organization means a different list.
  useEffect(() => setSourceId(""), [scope.organizationId]);
  const chosenByHand = useRef(false);
  useEffect(() => {
    if (chosenByHand.current || search.repository === undefined) return;
    const source = sources.data?.items.find((entry) =>
      entry.repositoryId === search.repository
    );
    if (source !== undefined) setSourceId(source.id);
  }, [sources.data, search.repository, scope.organizationId]);

  const enabledSources =
    sources.data?.items.filter((source) => source.enabled) ?? [];
  const refresh = useMutation({
    mutationKey: ["ticketSources.sync"],
    mutationFn: async () => {
      const refusals: unknown[] = [];
      for (const source of enabledSources) {
        const result = await api.tickets.sync({
          organizationId: scope.organizationId as string,
          sourceId: source.id,
          idempotencyKey: crypto.randomUUID(),
        });
        if (!result.ok) refusals.push(result.error);
      }
      if (refusals.length > 0) throw refusals[0];
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const lastSyncedAt = enabledSources
    .map((source) => source.lastSyncedAt)
    .filter((value): value is string => typeof value === "string")
    .sort()
    .at(-1) ?? null;
  const health = enabledSources.map((source) => source.syncHealth);
  const trouble = troubleOf(health);
  const unreadable = unreadableOf(trouble);
  const neverRead = trouble === "unknown";
  const age = neverRead ? null : ageOf(lastSyncedAt, Date.now());
  const switchedOff = sourceId === ""
    ? offSourceIds.size
    : Number(offSourceIds.has(sourceId));
  const emptyDescription = [
    translate(`issues.empty.${filter}.description` as never),
    ...(filter === "canStart" && switchedOff > 0
      ? [
        translate("issues.empty.canStart.switchedOff" as never, {
          count: switchedOff,
        }),
      ]
      : []),
  ].join(" ");

  const refreshButton = (
    <UI.Button
      variant="secondary"
      disabled={refresh.isPending || offline}
      onClick={() => refresh.mutate()}
    >
      {translate("issues.refresh" as never)}
    </UI.Button>
  );
  const canRefresh = isAdmin && sources.isSuccess && enabledSources.length > 0;
  // Administrators also reach Choose repositories from a button beside Refresh.
  const moreMenu = isAdmin && sources.isSuccess
    ? (
      <UI.Button
        data-choose-open=""
        variant="secondary"
        disabled={offline}
        onClick={() => setChoosing(true)}
      >
        {translate("issues.choose.title" as never)}
      </UI.Button>
    )
    : null;
  const canReadBatches = access.data?.capabilities.includes("batch:read") ===
    true;
  const headerActions = canRefresh
    ? (
      <UI.Inline gap="compact">
        {refreshButton}
        {moreMenu}
      </UI.Inline>
    )
    : moreMenu;
  const sourceFor = (row: IssueRow) =>
    sources.data?.items.find((source) => source.id === row.ticketSourceId);
  // Start work is offered only where the answer is current: can start, GitHub
  // readable for that repository, and online.
  const startOffered = (row: IssueRow) => {
    const trouble = troubleOf(
      sourceFor(row) ? [sourceFor(row)!.syncHealth] : [],
    );
    return sources.isSuccess && !repositoryOff(row) &&
      startOffer(row) === "start" && !offline &&
      unreadableOf(trouble) === null;
  };
  const refuses = useAccessRefusal();
  const refused = issues.isError && refuses(issues.error);
  const loadOffline = issues.isError &&
    asyncKindForError(issues.error) === "offline";
  const noSources = sources.isSuccess && sources.data.items.length === 0;
  const connection = useQuery(
    connectionRepositoriesQueryOptions(api, scope, isAdmin && noSources),
  );
  // Until it is read, an administrator is shown the choice, not a wrong dead end.
  const connected = !connection.isSuccess ||
    connection.data.connections.length > 0;
  const noGithub = noSources && (!isAdmin || !connected);
  const actions = noGithub ? null : headerActions;
  if (refused) {
    return (
      <>
        <ShellActiveNavigation id="work" />
        <UI.Stack gap="spacious" data-testid="issues-page">
          <UI.Stack gap="none">
            <WorkTabs selected="issues" />
            <UI.PageHeader
              variant="list"
              flush
              title={translate("issues.title" as never)}
              subtitle={translate("issues.description" as never)}
            />
          </UI.Stack>
          <NoAccess page={translate("issues.title" as never)} />
        </UI.Stack>
      </>
    );
  }

  return (
    <>
      <ShellActiveNavigation id="work" />
      <UI.Stack gap="spacious" data-testid="issues-page">
        <UI.Stack gap="none">
          <WorkTabs selected="issues" />
          <UI.PageHeader
            variant="list"
            flush
            heroActions
            title={translate("issues.title" as never)}
            subtitle={translate("issues.description" as never)}
            actions={actions}
          />
        </UI.Stack>
        <StartWorkNotices
          number={workStarted === false ? null : workStarted}
          started={workStarted !== false}
          refusal={refusal}
          onDismiss={() => setRefusal(null)}
        />
        {sources.isError
          ? (
            <IssuesSourcesUnreadBanner
              retrying={sources.isFetching}
              onRetry={() => void sources.refetch()}
            />
          )
          : unreadable !== null
          ? (
            <IssuesTroubleBanner
              trouble={unreadable}
              admin={isAdmin}
              refreshRefused={refresh.isError}
            />
          )
          : refresh.isPending
          ? (
            <UI.AlertBanner tone="information">
              {translate("issues.refreshing" as never)}
            </UI.AlertBanner>
          )
          : refresh.isError && enabledSources.length > 0
          ? (
            <UI.InlineNotice tone="error">
              {translate("issues.refreshFailed" as never)}
            </UI.InlineNotice>
          )
          : null}
        {noGithub
          ? (
            <UI.Panel>
              <UI.EmptyState
                layout="centered"
                scene="welcome"
                title={translate("issues.noGithub.title" as never)}
                description={isAdmin
                  ? translate("issues.noGithub.description" as never)
                  : [
                    translate("issues.noGithub.description" as never),
                    translate("issues.noGithub.askAdmin" as never),
                  ].join(" ")}
                action={isAdmin
                  ? (
                    <UI.Button
                      variant="primary"
                      onClick={() =>
                        void navigate({
                          to: "/settings/organization/integrations",
                        })}
                    >
                      {translate("issues.noGithub.connect" as never)}
                    </UI.Button>
                  )
                  : undefined}
                variant="firstUse"
              />
            </UI.Panel>
          )
          : (
            <UI.Inline variant="rail" gap="spacious">
              <UI.Stack gap="standard">
                {sources.isSuccess && enabledSources.length === 0
                  ? (
                    <UI.Panel>
                      <UI.EmptyState
                        layout="centered"
                        scene="empty-workers"
                        title={translate("issues.notTaking.title" as never)}
                        description={translate(
                          (isAdmin
                            ? "issues.notTaking.description"
                            : "issues.notTaking.askAdmin") as never,
                        )}
                        variant="firstUse"
                      />
                    </UI.Panel>
                  )
                  : issues.isError && rows.length === 0
                  ? (
                    <UI.Panel>
                      <UI.ErrorState
                        layout="centered"
                        scene={loadOffline ? "offline" : "server-error"}
                        title={translate(
                          (loadOffline
                            ? "issues.offline.title"
                            : "issues.error.title") as never,
                        )}
                        description={translate(
                          (loadOffline
                            ? "issues.offline.description"
                            : "issues.error.description") as never,
                        )}
                        action={
                          <UI.Button
                            variant="secondary"
                            onClick={() => void issues.refetch()}
                          >
                            {translate("issues.retry" as never)}
                          </UI.Button>
                        }
                      />
                    </UI.Panel>
                  )
                  : (
                    <UI.Stack gap="standard">
                      <UI.Inline gap="standard" variant="between">
                        <UI.SearchField
                          clearLabel={translate(
                            "core.actions.clearSearch" as never,
                          )}
                          aria-label={translate("issues.search.label" as never)}
                          placeholder={translate(
                            "issues.search.label" as never,
                          )}
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                        />
                        <UI.SegmentedControl
                          aria-label={translate("issues.filter.label" as never)}
                          name="issue-filter"
                          variant="inline"
                          value={filter}
                          onChange={(value) => setFilter(value as IssueFilter)}
                          options={ISSUE_FILTERS.map((value) => ({
                            value,
                            label: translate(`issues.filter.${value}` as never),
                          }))}
                        />
                        {repositories.length > 1 || sourceId
                          ? (
                            <UI.ResourcePicker
                              label={translate(
                                "issues.filter.repository" as never,
                              )}
                              value={sourceId}
                              onChange={(event) => {
                                chosenByHand.current = true;
                                setSourceId(event.target.value);
                              }}
                              options={[
                                {
                                  value: "",
                                  label: translate(
                                    "issues.filter.allRepositories" as never,
                                  ),
                                },
                                ...repositories.map(([id, name]) => ({
                                  value: id,
                                  label: name,
                                })),
                              ]}
                            />
                          )
                          : null}
                      </UI.Inline>
                      {age !== null
                        ? (
                          <UI.Text variant="muted">
                            {age === "now"
                              ? translate("issues.updatedNow" as never)
                              : translate("issues.updated" as never, {
                                age: translate(
                                  `issues.age.${age.unit}` as never,
                                  {
                                    count: age.count,
                                  },
                                ),
                              })}
                          </UI.Text>
                        )
                        : null}
                      <UI.Panel
                        padding={visible.length === 0 && !loading
                          ? "padded"
                          : "flush"}
                      >
                        {visible.length === 0 && !loading && searching
                          ? (
                            <UI.Text variant="muted" role="status">
                              {translate(
                                `issues.searching.${searchKey}` as never,
                              )}
                            </UI.Text>
                          )
                          : visible.length === 0 && !loading && searchedPartly
                          ? (
                            <UI.InlineNotice tone="information">
                              {translate(
                                `issues.partial.${searchKey}` as never,
                              )}
                            </UI.InlineNotice>
                          )
                          : visible.length === 0 && !loading && neverRead
                          ? refresh.isPending ? null : (
                            <UI.EmptyState
                              layout="centered"
                              title={translate(
                                "issues.neverRead.title" as never,
                              )}
                              description={translate(
                                (isAdmin
                                  ? "issues.neverRead.description"
                                  : "issues.neverRead.askAdmin") as never,
                              )}
                              variant="firstUse"
                            />
                          )
                          : visible.length === 0 && !loading && needle !== ""
                          ? (
                            <UI.EmptyState
                              layout="centered"
                              title={translate("issues.noMatch.title" as never)}
                              description={translate(
                                "issues.noMatch.description" as never,
                              )}
                              scene="empty-search"
                              action={
                                <UI.Button
                                  variant="secondary"
                                  onClick={() => {
                                    chosenByHand.current = true;
                                    setQuery("");
                                    setSourceId("");
                                  }}
                                >
                                  {translate(
                                    (sourceId === ""
                                      ? "issues.noMatch.clearSearch"
                                      : "issues.noMatch.clear") as never,
                                  )}
                                </UI.Button>
                              }
                              variant="filtered"
                            />
                          )
                          : visible.length === 0 && !loading
                          ? (
                            <UI.EmptyState
                              layout="centered"
                              scene={filter !== "canStart" || sourceId !== ""
                                ? "empty-search"
                                : undefined}
                              title={translate(
                                `issues.empty.${filter}.title` as never,
                              )}
                              description={emptyDescription}
                              action={filter === "canStart"
                                ? (
                                  <UI.Button
                                    variant="secondary"
                                    onClick={() => setFilter("open")}
                                  >
                                    {translate("issues.filter.open" as never)}
                                  </UI.Button>
                                )
                                : undefined}
                              variant="firstUse"
                            />
                          )
                          : (
                            <div data-paged-list="issues">
                              <IssuesList
                                offered={startOffered}
                                repositoryOff={repositoryOff}
                                inBatch={inBatch}
                                onStart={(row) => {
                                  opener.current =
                                    document.activeElement instanceof
                                        HTMLElement
                                      ? document.activeElement
                                      : null;
                                  setRefusal(null);
                                  setWorkStarted(false);
                                  setStartFor(row);
                                }}
                                rows={loading ? [] : visible}
                                loading={loading}
                                phone={phone}
                                translate={translate}
                              />
                            </div>
                          )}
                      </UI.Panel>
                      {issues.isFetchNextPageError
                        ? (
                          <UI.AlertBanner tone="error">
                            {translate("issues.pagination.error" as never)}
                          </UI.AlertBanner>
                        )
                        : null}
                      {issues.hasNextPage
                        ? (
                          <UI.Button
                            variant="secondary"
                            data-paged-more="issues"
                            data-paged-retry={issues.isFetchNextPageError
                              ? "issues"
                              : undefined}
                            disabled={issues.isFetchingNextPage}
                            onClick={() => {
                              paging.ask("more", rows.length);
                              void issues.fetchNextPage();
                            }}
                          >
                            {issues.isFetchingNextPage
                              ? translate(
                                "issues.pagination.loadingMore" as never,
                              )
                              : issues.isFetchNextPageError
                              ? translate("issues.retry" as never)
                              : translate(
                                "issues.pagination.loadMore" as never,
                              )}
                          </UI.Button>
                        )
                        : null}
                    </UI.Stack>
                  )}
              </UI.Stack>
              <IssuesRail
                admin={isAdmin}
                batches={canReadBatches}
                notices={batchNotices}
                repositories={nameBatchRepository ? batchRepositories : null}
                missingHint={enabledSources.length > 0}
              />
            </UI.Inline>
          )}
      </UI.Stack>
      {startFor !== null
        ? (
          <StartWorkDialog
            intent="start"
            row={startFor}
            policyRevision={sourceFor(startFor)?.policyRevision ?? null}
            repositoryId={sourceFor(startFor)?.repositoryId ?? null}
            sourcePreset={presetOfPolicy(sourceFor(startFor)?.policy)}
            onClose={() => {
              setStartFor(null);
              // Cancel or Escape: back to the button that opened it.
              focusAfterPaint(() => opener.current);
            }}
            onDone={() => {
              setWorkStarted(issueNumber(startFor));
              setStartFor(null);
              focusAfterPaint(() =>
                document.querySelector<HTMLElement>("[data-start-notice]")
              );
            }}
            onRefused={(why) => {
              setRefusal(why);
              setStartFor(null);
              focusAfterPaint(() =>
                document.querySelector<HTMLElement>("[data-start-notice]")
              );
            }}
          />
        )
        : null}
      {choosing && isAdmin
        ? (
          <ChooseRepositoriesSheet
            onClose={() => {
              setChoosing(false);
              // Back to the control that opened the sheet; when it was opened
              // from the address (the issue page's action) or its opener has
              // gone (the first-use card), the button beside Refresh.
              focusAfterPaint(() =>
                chooser.current?.isConnected
                  ? chooser.current
                  : document.querySelector<HTMLElement>("[data-choose-open]")
              );
              if (search.choose) {
                void navigate({
                  to: "/tasks/issues",
                  search: { choose: undefined },
                  replace: true,
                });
              }
            }}
          />
        )
        : null}
    </>
  );
}
