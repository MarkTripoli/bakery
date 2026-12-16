import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  IconGlyph,
  ListSection,
  PageHeader,
  PresetTiles,
  SearchField,
  SettingsContent,
} from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SkillCrumbs, SkillNotice } from "@/components/skills/skill-layout";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { useTabStrip } from "@/hooks/use-tab-strip";
import type {
  AgentDefinitionResponse,
  MemoryEntryResponse,
  WorkflowDefinitionResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { useLiveEvents } from "../api/use-live-events.ts";

import { focusAfterPaint } from "../app/focus.ts";
import {
  effectiveAccessQueryOptions,
  libraryAgentsQueryOptions,
  libraryMemoriesQueryOptions,
  libraryRepositoriesQueryOptions,
  libraryWorkflowsQueryOptions,
  memoryQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  byName,
  definitionBadge,
  libraryTab,
  presetTileGlyph,
  workflowsMatching,
} from "./library/library-state.ts";
import { displayAgentName } from "./library/agent-state.ts";
import { EvaluationsTab } from "./library/EvaluationsTab.tsx";
import { EvaluationStartDialog } from "./library/EvaluationStartDialog.tsx";
import { SkillsTab } from "./library/SkillsTab.tsx";
import { type LibraryRow, LibraryRows } from "./library/LibraryRows.tsx";
import { mayAddSkills } from "./library/skills-state.ts";
import { ImportDialog } from "./library/ImportDialog.tsx";
import { SkillNewDialog } from "./library/SkillNewDialog.tsx";
import { NewWorkflowDialog } from "./library/NewWorkflowDialog.tsx";
import {
  memoryBadgeTone,
  MemoryFactProblem,
  MemoryFactSheet,
} from "./library/MemoryFactSheet.tsx";
import {
  correctionCount,
  memoryBadge,
  orderMemories,
  sourceLine,
} from "./library/memory-state.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { LoadingArea, OfflineRead } from "../shell/offline-read.tsx";
import { changedWhen } from "./library/skills-state.ts";

/**
 * The workflows and agents Bakery uses to do work (design-ux, #66): what is
 * built in and what the organization has made, each with one badge. This
 * built-in workflows open read-only and can be copied; importing follows.
 */
export function LibraryPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const search = useSearch({ strict: false }) as {
    tab?: string;
    fact?: string;
  };
  const tab = libraryTab(search.tab);
  const tabStrip = useTabStrip(tab);
  const [creating, setCreating] = useState(false);
  const ready = Boolean(scope.organizationId);
  const workflows = useQuery({
    ...libraryWorkflowsQueryOptions(api, scope),
    enabled: ready && tab === "workflows",
  });
  const presets = useQuery({
    ...workflowPresetsQueryOptions(api, scope, null),
    enabled: ready && (tab === "workflows" || creating),
  });
  const agents = useQuery({
    ...libraryAgentsQueryOptions(api, scope),
    enabled: ready && tab === "agents",
  });
  const memories = useQuery({
    ...libraryMemoriesQueryOptions(api, scope),
    enabled: ready && tab === "memory",
  });
  // Repository names for the rows: one read, never one per fact.
  const repositories = useQuery({
    ...libraryRepositoriesQueryOptions(api, scope),
    enabled: ready && tab === "memory",
  });
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const offlineNow = useConnectivity() === "offline";
  const queryClient = useQueryClient();
  // Another person's change to a fact reaches an open Memory tab as a signal;
  // the page then reads again. A dropped connection is said out loud.
  const live = useLiveEvents(
    ready && tab === "memory" && scope.organizationId
      ? [{ type: "memory", id: scope.organizationId }]
      : [],
    () => void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  );
  const memoryStale = tab === "memory" && (offlineNow || live === "lost");
  const [searchText, setSearchText] = useState("");
  const [importing, setImporting] = useState(false);
  const [newSkill, setNewSkill] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const dialogOpener = useRef<HTMLElement | null>(null);
  const openNewSkill = () => {
    dialogOpener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setNewSkill(true);
  };
  const active = tab === "workflows"
    ? [workflows, presets]
    : tab === "memory"
    ? [memories]
    : [agents];
  const failure = active.find((query) => query.isError)?.error;
  const refuses = useAccessRefusal();
  const forbidden = failure !== undefined && refuses(failure);
  const refused = forbidden || (access.isError && refuses(access.error));
  const offline = failure !== undefined && !forbidden &&
    asyncKindForError(failure) === "offline";
  const regionsLoadAlone = tab === "workflows";
  const loading = !regionsLoadAlone && !forbidden && failure === undefined &&
    active.some((query) => query.isPending);

  const listedFact = tab === "memory" && search.fact !== undefined
    ? memories.data?.items.find((entry) => entry.id === search.fact)
    : undefined;
  // A link to a fact the loaded list does not hold (the list was cut short, or
  // the fact is gone) reads that one fact, so the page never opens nothing.
  const unlisted = tab === "memory" && search.fact !== undefined &&
    memories.data !== undefined && listedFact === undefined;
  const fetchedFact = useQuery({
    ...memoryQueryOptions(api, scope, search.fact ?? ""),
    enabled: ready && unlisted,
  });
  const openFact = listedFact ?? (unlisted ? fetchedFact.data : undefined);
  const factProblem = unlisted && fetchedFact.isError
    ? [403, 404].includes(failureStatus(fetchedFact.error) ?? 0)
      ? "missing" as const
      : "failed" as const
    : null;

  const badgeRow = (
    definition: WorkflowDefinitionResponse | AgentDefinitionResponse,
    href: string,
  ): LibraryRow => {
    const badge = definitionBadge(definition);
    return {
      id: definition.id,
      name: definition.name,
      line: definition.description === null ||
          definition.description === undefined || definition.description === ""
        ? translate("library.noDescription" as never)
        : definition.description,
      badge: translate(`library.badge.${badge}` as never),
      tone: badge === "inUse"
        ? "success"
        : badge === "noVersionInUse"
        ? "warning"
        : "neutral",
      note: "",
      href,
      openLabel: translate("library.workflow.openNamed" as never, {
        name: definition.name,
      }),
    };
  };
  const repositoryNames = new Map(
    (repositories.data ?? []).map((
      repository,
    ) => [repository.id, repository.name] as const),
  );
  const memoryRow = (entry: MemoryEntryResponse): LibraryRow => {
    const badge = memoryBadge(entry);
    const source = sourceLine(entry);
    const corrected = correctionCount(entry);
    const sourceText = source.kind === "available"
      ? translate("library.memory.source.available" as never, {
        name: source.name,
        version: source.revision,
      })
      : translate(`library.memory.source.${source.kind}.row` as never);
    const fact = entry.currentRevision?.body ?? entry.topic;
    const repositoryName = repositoryNames.get(entry.repositoryId);
    return {
      id: entry.id,
      name: fact,
      line: corrected > 0
        ? `${sourceText} · ${
          translate("library.memory.corrected" as never, { count: corrected })
        }`
        : sourceText,
      badge: translate(`library.memory.badge.${badge}` as never),
      tone: memoryBadgeTone(badge),
      note: repositoryName === undefined
        ? ""
        : translate("library.memory.repository" as never, {
          name: repositoryName,
        }),
      href: `/library?tab=memory&fact=${entry.id}`,
      openLabel: translate("library.memory.openNamed" as never, { fact }),
      ...(badge === "noLongerUsed" ? { muted: true } : {}),
    };
  };
  const builtInTiles = (
    <PresetTiles
      aria-label={translate("library.builtIn.listLabel")}
      tiles={(presets.data?.items ?? []).map((preset) => {
        const copy = presetCopy(translate, preset.id);
        const href = `/library/built-in/${preset.id}`;
        return {
          id: preset.id,
          description: copy.description ?? undefined,
          flag: translate("library.builtIn.locked"),
          href,
          icon: <IconGlyph name={presetTileGlyph(preset.id)} />,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            if (
              event.metaKey || event.ctrlKey || event.shiftKey ||
              event.button !== 0
            ) return;
            event.preventDefault();
            void navigate({ to: href });
          },
          title: copy.title,
        };
      })}
    />
  );
  const openRow = (row: LibraryRow) =>
    void (tab === "memory"
      ? navigate({
        to: "/library",
        search: { tab: "memory", fact: row.id },
      })
      : navigate({ to: row.href }));
  const section = (
    id: string,
    title: string,
    description: string | undefined,
    rows: readonly LibraryRow[],
    label: string,
  ) => (
    <ListSection
      data-testid={id}
      flush
      title={title}
      description={description}
      variant={phone ? "list" : "table"}
    >
      <LibraryRows
        arrowKeys={tab === "memory"}
        label={label}
        onNavigate={openRow}
        phone={phone}
        rows={rows}
      />
    </ListSection>
  );
  const regionLoading = (id: string, title: string) => (
    <ListSection
      data-testid={id}
      flush
      title={title}
      variant={phone ? "list" : "table"}
    >
      <LoadingArea>
        <div
          aria-busy="true"
          aria-label={translate("library.loading" as never)}
          className="flex flex-col gap-2"
          data-testid={`${id}-loading`}
          role="status"
        >
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </LoadingArea>
    </ListSection>
  );
  const regionFailed = (
    id: string,
    title: string,
    query: { readonly error: unknown; readonly refetch: () => unknown },
  ) => {
    const offlineRegion = asyncKindForError(query.error) === "offline";
    return (
      <ListSection
        data-testid={id}
        flush
        title={title}
        variant={phone ? "list" : "table"}
      >
        <LoadFailedState
          size="panel"
          action={
            <LoadFailedAction
              onClick={() => void query.refetch()}
            >
              {translate("library.retry" as never)}
            </LoadFailedAction>
          }
          description={translate(
            (offlineRegion
              ? "library.offlineDescription"
              : "library.error.description") as never,
          )}
          title={translate(
            (offlineRegion
              ? "library.offlineTitle"
              : "library.error.title") as never,
          )}
        />
      </ListSection>
    );
  };
  const empty = (
    title: string,
    description: string,
    action?: React.ReactNode,
  ) => (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );

  const ownWorkflows = (workflows.data?.items ?? []).filter((row) =>
    row.origin.kind !== "catalog"
  );
  const matchingWorkflows = workflowsMatching(
    byName(ownWorkflows),
    searchText,
  );
  const workflowRows = matchingWorkflows.map((row) => ({
    ...badgeRow(row, `/library/workflows/${row.id}`),
    note: translate("library.workflows.edited", {
      when: changedWhen(row.updatedAt, new Date(), locale, timeZone),
    }),
  }));
  const unnamedAgent = translate("library.agent.unnamed" as never);
  const agentRows = byName(agents.data?.items ?? []).map((row) => ({
    ...badgeRow(
      { ...row, name: displayAgentName(row.name, unnamedAgent) },
      `/library/agents/${row.id}`,
    ),
    muted: row.name.trim() === "",
  }));
  const memoryEntries = orderMemories(memories.data?.items ?? []);
  const memoryRows = memoryEntries.map(memoryRow);
  const truncated = tab === "workflows"
    ? workflows.data?.truncated
    : tab === "memory"
    ? memories.data?.truncated
    : agents.data?.truncated;

  const newWorkflowButton = (variant: "default" | "outline") => (
    <Button
      variant={variant}
      disabled={offlineNow}
      onClick={() => {
        dialogOpener.current = document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
        setCreating(true);
      }}
    >
      {translate("library.workflow.new")}
    </Button>
  );
  const importAction = canManage
    ? (
      <Button
        variant="outline"
        disabled={offlineNow}
        onClick={() => {
          dialogOpener.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
          setImporting(true);
        }}
      >
        {translate("library.workflow.import")}
      </Button>
    )
    : null;
  const content = tab === "memory" && openFact !== undefined
    ? (
      <MemoryFactSheet
        key={openFact.id}
        canManage={canManage}
        entry={openFact}
        phone={phone}
        onOpenSource={(href) => void navigate({ to: href })}
        repositoryName={repositoryNames.get(openFact.repositoryId) ?? null}
        onClose={() => {
          const id = openFact.id;
          void navigate({
            to: "/library",
            search: { tab: "memory" },
            replace: true,
          });
          focusAfterPaint(() =>
            document.querySelector<HTMLElement>(
              `[data-library-id="${id}"] a`,
            )
          );
        }}
      />
    )
    : tab === "memory" && factProblem !== null
    ? (
      <MemoryFactProblem
        kind={factProblem}
        phone={phone}
        onClose={() =>
          void navigate({
            to: "/library",
            search: { tab: "memory" },
            replace: true,
          })}
        onRetry={() => void fetchedFact.refetch()}
      />
    )
    : tab === "evaluations"
    ? <EvaluationsTab />
    : tab === "skills"
    ? <SkillsTab onNewSkill={openNewSkill} offline={offlineNow} />
    : forbidden
    ? <NoAccess page={translate("library.title" as never)} />
    : loading
    ? (
      <LoadingArea page>
        <div className="flex flex-col gap-4" aria-busy="true">
          <p className="text-sm text-foreground/70" role="status">
            {translate("library.loading" as never)}
          </p>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </LoadingArea>
    )
    : failure !== undefined && !regionsLoadAlone
    ? (
      <LoadFailedState
        scene={offline ? "offline" : "server-error"}
        title={translate(
          (offline ? "library.offlineTitle" : "library.error.title") as never,
        )}
        description={translate(
          (offline
            ? "library.offlineDescription"
            : "library.error.description") as never,
        )}
        action={
          <LoadFailedAction
            onClick={() => active.forEach((query) => void query.refetch())}
          >
            {translate("library.retry" as never)}
          </LoadFailedAction>
        }
      />
    )
    : (
      <div className="flex flex-col gap-6">
        {truncated
          ? (
            <SkillNotice tone="warning">
              {translate("library.truncated" as never)}
            </SkillNotice>
          )
          : null}
        {memoryStale
          ? (
            <SkillNotice tone="information" data-testid="memory-stale">
              {translate(
                (offlineNow
                  ? "library.memory.live.offline"
                  : "library.memory.live.lost") as never,
              )}
            </SkillNotice>
          )
          : null}
        {tab === "memory"
          ? memoryRows.length > 0
            ? (
              <>
                <p className="text-sm text-foreground/70">
                  {translate("library.memory.intro" as never)}
                </p>
                {section(
                  "library-memory",
                  translate("library.memory.title" as never),
                  undefined,
                  memoryRows,
                  translate("library.memory.listLabel" as never),
                )}
              </>
            )
            : (
              <ListSection
                data-testid="library-memory"
                flush
                title={translate("library.memory.title" as never)}
                variant={phone ? "list" : "table"}
              >
                {empty(
                  translate("library.memory.emptyTitle" as never),
                  translate("library.memory.emptyDescription" as never),
                )}
              </ListSection>
            )
          : tab === "workflows" && offlineNow && presets.isPending &&
              workflows.isPending
          ? (
            <OfflineRead
              message={translate("shell.states.areaOfflineLibrary" as never)}
              page
            />
          )
          : tab === "workflows"
          ? (
            <>
              {workflows.isPending
                ? regionLoading(
                  "library-organization",
                  translate("library.workflows.yours" as never),
                )
                : workflows.isError
                ? regionFailed(
                  "library-organization",
                  translate("library.workflows.yours" as never),
                  workflows,
                )
                : ownWorkflows.length > 0
                ? (
                  <ListSection
                    actions={
                      <div className="flex flex-wrap items-center gap-2">
                        <SearchField
                          aria-label={translate("library.workflows.search")}
                          clearLabel={translate("core.actions.clearSearch")}
                          onChange={(event) =>
                            setSearchText(event.currentTarget.value)}
                          placeholder={translate("library.workflows.search")}
                          value={searchText}
                        />
                        {importAction}
                      </div>
                    }
                    data-testid="library-organization"
                    flush
                    title={translate("library.workflows.yours")}
                    variant={phone ? "list" : "table"}
                  >
                    {workflowRows.length > 0
                      ? (
                        <LibraryRows
                          label={translate("library.workflows.listLabel")}
                          onNavigate={openRow}
                          phone={phone}
                          rows={workflowRows}
                        />
                      )
                      : (
                        <Empty>
                          <EmptyHeader>
                            <EmptyTitle>
                              {translate("library.workflows.noMatch.title", {
                                text: searchText.trim(),
                              })}
                            </EmptyTitle>
                            <EmptyDescription>
                              {translate(
                                "library.workflows.noMatch.description",
                              )}
                            </EmptyDescription>
                          </EmptyHeader>
                          <EmptyContent>
                            <Button
                              variant="outline"
                              onClick={() => setSearchText("")}
                            >
                              {translate("library.workflows.clearSearch")}
                            </Button>
                          </EmptyContent>
                        </Empty>
                      )}
                  </ListSection>
                )
                : (
                  <ListSection
                    actions={importAction}
                    data-testid="library-organization"
                    flush
                    title={translate("library.workflows.yours")}
                    variant={phone ? "list" : "table"}
                  >
                    {empty(
                      translate("library.workflows.emptyTitle" as never),
                      translate("library.workflows.emptyDescription" as never),
                      canManage ? newWorkflowButton("default") : undefined,
                    )}
                  </ListSection>
                )}
              {presets.isPending
                ? regionLoading(
                  "library-built-in",
                  translate("library.builtIn.title" as never),
                )
                : presets.isError
                ? regionFailed(
                  "library-built-in",
                  translate("library.builtIn.title" as never),
                  presets,
                )
                : (
                  <ListSection
                    data-testid="library-built-in"
                    flush
                    title={translate("library.builtIn.title")}
                    description={translate("library.builtIn.description")}
                    variant={phone ? "list" : "table"}
                  >
                    {builtInTiles}
                  </ListSection>
                )}
            </>
          )
          : agentRows.length > 0
          ? section(
            "library-organization",
            translate("library.agents.yours" as never),
            undefined,
            agentRows,
            translate("library.agents.listLabel" as never),
          )
          : (
            <ListSection
              data-testid="library-organization"
              flush
              title={translate("library.agents.yours" as never)}
              variant={phone ? "list" : "table"}
            >
              {empty(
                translate("library.agents.emptyTitle"),
                translate(
                  canManage
                    ? "library.agents.emptyDescription"
                    : "library.agents.emptyDescriptionMember",
                ),
                <Button
                  variant={canManage ? "default" : "outline"}
                  onClick={() =>
                    void navigate({
                      to: "/library",
                      search: {},
                    })}
                >
                  {translate("library.agents.emptyAction")}
                </Button>,
              )}
            </ListSection>
          )}
      </div>
    );

  const startRunButton = tab === "evaluations" &&
      access.data?.capabilities.includes("evaluationRun:write") === true
    ? (
      <Button
        variant="default"
        disabled={offlineNow}
        onClick={() => {
          dialogOpener.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
          setStartingRun(true);
        }}
      >
        {translate("library.evaluations.start.button")}
      </Button>
    )
    : null;
  const addSkillButtons = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="default"
        disabled={offlineNow}
        onClick={openNewSkill}
      >
        {translate("library.skills.new")}
      </Button>
      {mayAddSkills(access.data?.role)
        ? (
          <Button
            variant="outline"
            disabled={offlineNow}
            onClick={() => void navigate({ to: "/library/skills/add" })}
          >
            {translate("library.skills.add.button")}
          </Button>
        )
        : null}
    </div>
  );
  const heroActions = refused
    ? null
    : tab === "workflows"
    ? (canManage ? newWorkflowButton("default") : null)
    : tab === "skills"
    ? addSkillButtons
    : tab === "evaluations"
    ? startRunButton
    : null;
  const libraryTabs = [
    { id: "workflows", label: translate("library.tab.workflows" as never) },
    { id: "agents", label: translate("library.tab.agents" as never) },
    { id: "skills", label: translate("library.tab.skills") },
    { id: "memory", label: translate("library.tab.memory" as never) },
    { id: "evaluations", label: translate("library.tab.evaluations" as never) },
  ] as const;
  const factPage = tab === "memory" &&
    (openFact !== undefined || factProblem !== null);

  return (
    <>
      <ShellSlot name="breadcrumbs">
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={factPage
            ? [
              { href: "/library", label: translate("library.title" as never) },
              {
                href: "/library?tab=memory",
                label: translate("library.tab.memory" as never),
              },
              { label: translate("library.memory.fact.title" as never) },
            ]
            : [{ label: translate("library.title" as never) }]}
        />
      </ShellSlot>
      {factPage
        ? (
          <ShellSlot name="back">
            <InlineLink
              aria-label={translate("library.memory.fact.close" as never)}
              className="inline-flex items-center gap-1 text-foreground no-underline"
              href="/library?tab=memory"
              onClick={(event) => {
                event.preventDefault();
                void navigate({
                  to: "/library",
                  search: { tab: "memory" },
                  replace: true,
                });
              }}
            >
              <IconGlyph name="chevron-left" />
              {translate("library.memory.fact.title" as never)}
            </InlineLink>
          </ShellSlot>
        )
        : null}
      <SettingsContent data-testid="library-page" variant="wide">
        {factPage ? content : null}
        {factPage ? null : (
          <>
            <PageHeader
              variant="list"
              flush
              title={translate("library.title" as never)}
              subtitle={translate("library.description" as never)}
              actions={heroActions}
              heroActions
            />
            <Tabs
              value={tab}
              onValueChange={(id) =>
                void navigate({
                  to: "/library",
                  search: {
                    tab:
                      id === "agents" || id === "skills" || id === "memory" ||
                        id === "evaluations"
                        ? id
                        : undefined,
                  },
                  replace: true,
                })}
            >
              <TabsList
                {...tabStrip}
                aria-label={translate("library.tabs.label" as never)}
                className="w-full max-w-full justify-start overflow-x-auto [scrollbar-width:none] data-[fade-left=true]:[mask-image:linear-gradient(to_right,transparent,black_var(--space-6))] data-[fade-right=true]:[mask-image:linear-gradient(to_left,transparent,black_var(--space-6))] data-[fade-left=true]:data-[fade-right=true]:[mask-image:linear-gradient(to_right,transparent,black_var(--space-6),black_calc(100%-var(--space-6)),transparent)]"
                variant="line"
              >
                {libraryTabs.map((item) => (
                  <TabsTrigger
                    className="flex-none"
                    key={item.id}
                    value={item.id}
                  >
                    {item.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {libraryTabs.map((item) => (
                <TabsContent key={item.id} value={item.id}>
                  {tab === item.id ? content : null}
                </TabsContent>
              ))}
            </Tabs>
          </>
        )}
      </SettingsContent>
      {newSkill
        ? (
          <SkillNewDialog
            onClose={() => {
              setNewSkill(false);
              focusAfterPaint(() => dialogOpener.current);
            }}
          />
        )
        : null}
      {startingRun
        ? (
          <EvaluationStartDialog
            onClose={() => {
              setStartingRun(false);
              focusAfterPaint(() => dialogOpener.current);
            }}
          />
        )
        : null}
      {importing
        ? (
          <ImportDialog
            onClose={() => {
              setImporting(false);
              focusAfterPaint(() => dialogOpener.current);
            }}
            onMade={(workflow) => {
              setImporting(false);
              void navigate({
                to: "/library/workflows/$workflowId",
                params: { workflowId: workflow.id },
              });
            }}
          />
        )
        : null}
      {creating
        ? (
          <NewWorkflowDialog
            presets={presets.data?.items ?? []}
            presetsStatus={presets.status}
            onRetryPresets={() => void presets.refetch()}
            onClose={() => {
              setCreating(false);
              focusAfterPaint(() => dialogOpener.current);
            }}
            onMade={(workflow) => {
              setCreating(false);
              void navigate({
                to: "/library/workflows/$workflowId",
                params: { workflowId: workflow.id },
              });
            }}
          />
        )
        : null}
    </>
  );
}
