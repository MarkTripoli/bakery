import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Notice, PageFrame } from "@/components/page-layout";
import { PageHero } from "@/components/ui/page-hero";
import { Panel } from "@/components/ui/panel";
import { IssueSourceNotConnectedState } from "@/components/issue-source-not-connected";
import {
  IssueEmpty,
  IssueFailed,
  IssueNoAccess,
} from "./issues/issue-states.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectionRepositoriesQueryOptions,
  effectiveAccessQueryOptions,
  externalTicketsPagesQueryOptions,
  repositoriesAllQueryOptions,
  ticketSourcesListQueryOptions,
} from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { useAccessRefusal } from "../app/no-access.tsx";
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

const PAGE_SIZE = 25;

const MAX_SEARCH_PAGES = 8;

const MAX_BATCH_ISSUES = 20;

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
  const opener = useRef<HTMLElement | null>(null);
  const [workStarted, setWorkStarted] = useState<number | null | false>(false);
  const [refusal, setRefusal] = useState<StartRefusal | null>(null);
  const offline = useConnectivity() === "offline";
  const repositoryFieldId = useId();
  const searchField = useRef<HTMLInputElement>(null);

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
  const chosenRepositoryId = sourceId === ""
    ? null
    : sources.data?.items.find((source) => source.id === sourceId)
      ?.repositoryId ?? null;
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
  const searchKey = needle !== ""
    ? "query"
    : filter === "canStart" || filter === "inProgress"
    ? filter
    : null;
  const searchingKey = searchKey === null
    ? null
    : (`issues.searching.${searchKey}` as const);
  const partialKey = searchKey === null
    ? null
    : (`issues.partial.${searchKey}` as const);
  const pagesRead = issues.data?.pages.length ?? 0;
  const searching = searchable && visible.length === 0 &&
    issues.hasNextPage && !issues.isFetchNextPageError &&
    pagesRead < MAX_SEARCH_PAGES;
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
    translate(`issues.empty.${filter}.description`),
    ...(filter === "canStart" && switchedOff > 0
      ? [
        translate("issues.empty.canStart.switchedOff", {
          count: switchedOff,
        }),
      ]
      : []),
  ].join(" ");

  const refreshButton = (
    <Button
      variant="outline"
      size="sm"
      className="pointer-coarse:h-11"
      disabled={refresh.isPending || offline}
      onClick={() => refresh.mutate()}
    >
      {translate("issues.refresh")}
    </Button>
  );
  const canRefresh = isAdmin && sources.isSuccess && enabledSources.length > 0;
  const moreMenu = isAdmin && sources.isSuccess
    ? (
      <Button
        data-choose-open=""
        variant="outline"
        size="sm"
        className="pointer-coarse:h-11"
        disabled={offline}
        onClick={() => setChoosing(true)}
      >
        {translate("issues.choose.title")}
      </Button>
    )
    : null;
  const canReadBatches = access.data?.capabilities.includes("batch:read") ===
    true;
  const headerActions = canRefresh
    ? (
      <div className="flex flex-wrap items-center gap-2">
        {refreshButton}
        {moreMenu}
      </div>
    )
    : moreMenu;
  const sourceFor = (row: IssueRow) =>
    sources.data?.items.find((source) => source.id === row.ticketSourceId);
  const startOffered = (row: IssueRow) => {
    const trouble = troubleOf(
      sourceFor(row) ? [sourceFor(row)!.syncHealth] : [],
    );
    return sources.isSuccess && !repositoryOff(row) &&
      startOffer(row) === "start" && !offline &&
      unreadableOf(trouble) === null;
  };
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(new Set());
  const canStartBatch = access.data?.capabilities.includes("batch:control") ===
    true;
  const pickedRows = rows.filter((row) =>
    pickedIds.has(row.id) && startOffered(row)
  );
  const pickedRepositoryId = pickedRows.length === 0
    ? null
    : sourceFor(pickedRows[0])?.repositoryId ?? null;
  const pickable = (row: IssueRow) => {
    const repositoryId = sourceFor(row)?.repositoryId ?? null;
    return canStartBatch && repositoryId !== null && startOffered(row) &&
      (pickedRepositoryId === null || pickedRepositoryId === repositoryId) &&
      (pickedIds.has(row.id) || pickedRows.length < MAX_BATCH_ISSUES);
  };
  const pick = (row: IssueRow, on: boolean) =>
    setPickedIds((current) => {
      const next = new Set(current);
      if (on) next.add(row.id);
      else next.delete(row.id);
      return next;
    });
  const startPickedBatch = () =>
    void navigate({
      to: "/tasks/issues/batches/new",
      search: {
        repository: pickedRepositoryId ?? undefined,
        issues: pickedRows.map((row) => row.id).join(","),
      },
    });
  const refuses = useAccessRefusal();
  const refused = issues.isError && refuses(issues.error);
  const loadOffline = issues.isError &&
    asyncKindForError(issues.error) === "offline";
  const noSources = sources.isSuccess && sources.data.items.length === 0;
  const connection = useQuery(
    connectionRepositoriesQueryOptions(api, scope, isAdmin && noSources),
  );
  const connected = !connection.isSuccess ||
    connection.data.connections.length > 0;
  const notConnected = noSources && (!isAdmin || !connected);
  const actions = notConnected ? null : headerActions;
  if (refused) {
    return (
      <>
        <ShellActiveNavigation id="work" />
        <PageFrame wide data-testid="issues-page">
          <div className="flex min-w-0 flex-col gap-4">
            <WorkTabs selected="issues" />
            <PageHero
              lead={translate("issues.hero.lead")}
              title={translate("issues.hero.title")}
            />
          </div>
          <IssueNoAccess page={translate("issues.title")} />
        </PageFrame>
      </>
    );
  }

  return (
    <>
      <ShellActiveNavigation id="work" />
      <PageFrame wide data-testid="issues-page">
        <div className="flex min-w-0 flex-col gap-4">
          <WorkTabs selected="issues" />
          <PageHero
            actions={actions}
            lead={translate("issues.hero.lead")}
            title={translate("issues.hero.title")}
          />
        </div>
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
            <Notice tone="information">
              {translate("issues.refreshing")}
            </Notice>
          )
          : refresh.isError && enabledSources.length > 0
          ? (
            <Notice tone="error">
              {translate("issues.refreshFailed")}
            </Notice>
          )
          : null}
        {notConnected
          ? (
            <IssueSourceNotConnectedState
              data-testid="issues-not-connected"
              isAdmin={isAdmin}
              onConnect={() =>
                void navigate({ to: "/settings/organization/integrations" })}
            />
          )
          : (
            <div className="flex min-w-0 flex-col gap-6 lg:flex-row lg:items-start">
              <div className="flex min-w-0 flex-1 flex-col gap-4">
                {sources.isSuccess && enabledSources.length === 0
                  ? (
                    <IssueEmpty
                      title={translate("issues.notTaking.title")}
                      body={translate(
                        isAdmin
                          ? "issues.notTaking.description"
                          : "issues.notTaking.askAdmin",
                      )}
                    />
                  )
                  : issues.isError && rows.length === 0
                  ? (
                    <IssueFailed
                      kind={loadOffline ? "offline" : "server-error"}
                      title={translate(
                        loadOffline
                          ? "issues.offline.title"
                          : "issues.error.title",
                      )}
                      body={translate(
                        loadOffline
                          ? "issues.offline.description"
                          : "issues.error.description",
                      )}
                      retryLabel={translate("issues.retry")}
                      onRetry={() => void issues.refetch()}
                    />
                  )
                  : (
                    <div className="flex min-w-0 flex-col gap-4">
                      <div className="flex flex-wrap items-end justify-between gap-4">
                        <div className="relative min-w-0 flex-[1_1_16rem]">
                          <Input
                            ref={searchField}
                            type="search"
                            aria-label={translate("issues.search.label")}
                            placeholder={translate("issues.search.label")}
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            className="pe-9 pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
                          />
                          {query === "" ? null : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={translate("core.actions.clearSearch")}
                              onClick={() => {
                                setQuery("");
                                searchField.current?.focus();
                              }}
                              className="absolute inset-y-0 end-1 my-auto"
                            >
                              <XIcon aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                        <ToggleGroup
                          aria-label={translate("issues.filter.label")}
                          type="single"
                          variant="outline"
                          value={filter}
                          onValueChange={(value) => {
                            const next = ISSUE_FILTERS.find((option) =>
                              option === value
                            );
                            if (next !== undefined) setFilter(next);
                          }}
                          className="w-full flex-wrap sm:w-auto"
                        >
                          {ISSUE_FILTERS.map((value) => (
                            <ToggleGroupItem
                              key={value}
                              value={value}
                              className="flex-auto pointer-coarse:h-11 sm:flex-none data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground"
                            >
                              {translate(`issues.filter.${value}`)}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                        {repositories.length > 1 || sourceId
                          ? (
                            <div className="flex min-w-0 flex-col gap-1.5">
                              <Label htmlFor={repositoryFieldId}>
                                {translate("issues.filter.repository")}
                              </Label>
                              <NativeSelect
                                id={repositoryFieldId}
                                value={sourceId}
                                onChange={(event) => {
                                  chosenByHand.current = true;
                                  setSourceId(event.target.value);
                                }}
                              >
                                <NativeSelectOption value="">
                                  {translate("issues.filter.allRepositories")}
                                </NativeSelectOption>
                                {repositories.map(([id, name]) => (
                                  <NativeSelectOption key={id} value={id}>
                                    {name}
                                  </NativeSelectOption>
                                ))}
                              </NativeSelect>
                            </div>
                          )
                          : null}
                      </div>
                      {age !== null
                        ? (
                          <p className="text-sm text-subtle">
                            {age === "now"
                              ? translate("issues.updatedNow")
                              : translate("issues.updated", {
                                age: translate(
                                  `issues.age.${age.unit}`,
                                  {
                                    count: age.count,
                                  },
                                ),
                              })}
                          </p>
                        )
                        : null}
                      <div className="flex min-w-0 flex-col">
                        {visible.length === 0 && !loading && searching &&
                            searchingKey !== null
                          ? (
                            <p
                              className="px-5 py-4 text-sm text-subtle"
                              role="status"
                            >
                              {translate(searchingKey)}
                            </p>
                          )
                          : visible.length === 0 && !loading &&
                              searchedPartly &&
                              partialKey !== null
                          ? (
                            <Notice tone="information">
                              {translate(partialKey)}
                            </Notice>
                          )
                          : visible.length === 0 && !loading && neverRead
                          ? refresh.isPending ? null : (
                            <IssueEmpty
                              title={translate(
                                "issues.neverRead.title",
                              )}
                              body={translate(
                                isAdmin
                                  ? "issues.neverRead.description"
                                  : "issues.neverRead.askAdmin",
                              )}
                            />
                          )
                          : visible.length === 0 && !loading && needle !== ""
                          ? (
                            <IssueEmpty
                              testId="issues-no-match"
                              title={translate("issues.noMatch.title")}
                              body={translate(
                                "issues.noMatch.description",
                              )}
                              action={{
                                label: translate(
                                  sourceId === ""
                                    ? "issues.noMatch.clearSearch"
                                    : "issues.noMatch.clear",
                                ),
                                onClick: () => {
                                  chosenByHand.current = true;
                                  setQuery("");
                                  setSourceId("");
                                },
                              }}
                            />
                          )
                          : visible.length === 0 && !loading
                          ? (
                            <IssueEmpty
                              title={translate(
                                `issues.empty.${filter}.title`,
                              )}
                              body={emptyDescription}
                              action={filter === "canStart"
                                ? {
                                  label: translate("issues.filter.open"),
                                  onClick: () => setFilter("open"),
                                }
                                : undefined}
                            />
                          )
                          : (
                            <Panel className="min-w-0 overflow-hidden">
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
                                  pickable={pickable}
                                  picked={pickedIds}
                                  onPick={pick}
                                  rows={loading ? [] : visible}
                                  loading={loading}
                                  phone={phone}
                                  translate={translate}
                                />
                              </div>
                              {pickedRows.length > 0
                                ? (
                                  <div
                                    className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3"
                                    data-testid="issues-batch-footer"
                                  >
                                    <p
                                      className="text-sm text-subtle"
                                      role="status"
                                    >
                                      {translate("issues.batch.selected", {
                                        count: pickedRows.length,
                                      })}
                                    </p>
                                    <Button
                                      className="pointer-coarse:h-11"
                                      onClick={startPickedBatch}
                                    >
                                      {translate("issues.batch.start")}
                                    </Button>
                                  </div>
                                )
                                : null}
                            </Panel>
                          )}
                      </div>
                      {issues.isFetchNextPageError
                        ? (
                          <Notice tone="error">
                            {translate("issues.pagination.error")}
                          </Notice>
                        )
                        : null}
                      {issues.hasNextPage
                        ? (
                          <Button
                            variant="outline"
                            className="w-fit pointer-coarse:h-11"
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
                                "issues.pagination.loadingMore",
                              )
                              : issues.isFetchNextPageError
                              ? translate("issues.retry")
                              : translate(
                                "issues.pagination.loadMore",
                              )}
                          </Button>
                        )
                        : null}
                    </div>
                  )}
              </div>
              <IssuesRail
                admin={isAdmin}
                batches={canReadBatches}
                notices={batchNotices}
                repositories={nameBatchRepository ? batchRepositories : null}
                missingHint={enabledSources.length > 0 &&
                  !(issues.isError && rows.length === 0)}
              />
            </div>
          )}
      </PageFrame>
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
