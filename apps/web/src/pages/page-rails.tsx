import type { ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createLink } from "@tanstack/react-router";
import {
  BotIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  GitMergeIcon,
  ScrollTextIcon,
  WorkflowIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import {
  RailAnchor,
  RailError,
  RailList,
  RailLoading,
  RailNote,
  RailPanel,
  RailRow,
  RailStat,
} from "@/components/page-rail/page-rail";
import { TaskStateIcon } from "@/components/task-list/task-list";
import { useBakeryApi } from "../api/context.tsx";
import {
  evaluationBatchesQueryOptions,
  libraryAgentsQueryOptions,
  metricSeriesQueryOptions,
  notificationsInfiniteQueryOptions,
  skillsQueryOptions,
  tasksListQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { isForbiddenFailure } from "../app/async-state.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  countFigure,
  leadTimeOf,
} from "../screens/delivery/delivery-display.ts";
import { relativeTime } from "./session-thread-model.ts";
import { STAGE_ROWS, stageOf } from "./task-list/rows.ts";
import {
  byName,
  definitionBadge,
  type DefinitionBadge,
} from "./library/library-state.ts";
import { displayAgentName } from "./library/agent-state.ts";
import {
  compareSideVersion,
  compareTitle,
  olderFirst,
} from "./library/evaluations-compare.ts";
import { pinTitle, type Words } from "./library/evaluations-state.ts";
import { usd } from "../screens/usage/usage-money.ts";
import type { EvaluationBatch } from "../api/client.ts";

const INBOX_PAGE_SIZE = 30;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const ANSWERED_KINDS = new Set(["approval_requested", "question_asked"]);

function usePhone() {
  return useShellViewport() === "phone";
}

const ActionLink = createLink(InlineLink);
const RowLink = createLink(RailAnchor);

function RailLink(
  { children, to, view }: {
    readonly to: "/tasks" | "/delivery" | "/library" | "/notifications";
    readonly view?: "working";
    readonly children: ReactNode;
  },
) {
  return view === undefined
    ? <ActionLink to={to}>{children}</ActionLink>
    : <ActionLink to="/tasks" search={{ view }}>{children}</ActionLink>;
}

function TaskLink({ id, title }: { id: string; title: string }) {
  return <RowLink to="/tasks/$taskId" params={{ taskId: id }}>{title}</RowLink>;
}

export function RailFailed(
  { error, onRetry, panel }: {
    readonly error: unknown;
    readonly panel: string;
    readonly onRetry: () => void;
  },
) {
  const { translate: t } = useI18n();
  if (isForbiddenFailure(error)) {
    return <RailNote>{t("tasks.rails.denied")}</RailNote>;
  }
  return (
    <RailError
      message={t("tasks.rails.failed")}
      retry={t("tasks.rails.retry")}
      retryLabel={t("tasks.rails.retryLabel", { panel })}
      onRetry={onRetry}
    />
  );
}

function useEnabled() {
  return useProtectedScope().organizationId !== null;
}

export function InboxRail() {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const enabled = useEnabled();
  const phone = usePhone();
  const running = useQuery({
    ...tasksListQueryOptions(api, scope, { view: "working", limit: 5 }),
    enabled,
  });
  const inbox = useInfiniteQuery({
    ...notificationsInfiniteQueryOptions(api, scope, {
      filter: "all",
      limit: INBOX_PAGE_SIZE,
    }),
    enabled,
  });
  const now = new Date();
  const answered = (inbox.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((row) => row.read && ANSWERED_KINDS.has(row.kind)).slice(0, 5);
  return (
    <>
      <RailPanel
        phone={phone}
        title={t("tasks.rails.running.title")}
        action={
          <RailLink to="/tasks" view="working">
            {t("tasks.rails.running.all")}
          </RailLink>
        }
      >
        {running.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : running.isError
          ? (
            <RailFailed
              error={running.error}
              panel={t("tasks.rails.running.title")}
              onRetry={() => void running.refetch()}
            />
          )
          : running.data.items.length === 0
          ? <RailNote>{t("tasks.rails.running.none")}</RailNote>
          : (
            <RailList>
              {running.data.items.map((task) => (
                <RailRow
                  key={task.id}
                  icon={<TaskStateIcon state="running" />}
                  label={<TaskLink id={task.id} title={task.title} />}
                  meta={t("tasks.rails.running.started", {
                    time: relativeTime(task.createdAt, locale, now).label,
                  })}
                />
              ))}
            </RailList>
          )}
      </RailPanel>
      <RailPanel
        phone={phone}
        title={t("tasks.rails.answered.title")}
        action={
          <RailLink to="/notifications">
            {t("tasks.rails.answered.all")}
          </RailLink>
        }
      >
        {inbox.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : inbox.isError
          ? (
            <RailFailed
              error={inbox.error}
              panel={t("tasks.rails.answered.title")}
              onRetry={() => void inbox.refetch()}
            />
          )
          : answered.length === 0
          ? <RailNote>{t("tasks.rails.answered.none")}</RailNote>
          : (
            <RailList>
              {answered.map((row) => (
                <RailRow
                  key={row.id}
                  icon={<CheckIcon aria-hidden="true" />}
                  label={row.destination.available
                    ? (
                      <RowLink
                        to="/notifications"
                        search={{ open: row.id, r: row.revision }}
                      >
                        {row.destination.title ??
                          t("notifications.row.untitled")}
                      </RowLink>
                    )
                    : t("notifications.row.unavailable")}
                  meta={relativeTime(row.createdAt, locale, now).label}
                />
              ))}
            </RailList>
          )}
      </RailPanel>
    </>
  );
}

function hoursText(
  hours: number,
  t: ReturnType<typeof useI18n>["translate"],
) {
  return hours < 1
    ? t("tasks.rails.week.minutes", {
      count: Math.max(1, Math.round(hours * 60)),
    })
    : t("tasks.rails.week.hours", { count: Math.round(hours * 10) / 10 });
}

export function TasksRail() {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const enabled = useEnabled();
  const phone = usePhone();
  const [from, to] = useWeek();
  const base = { from, to, resolution: "day" as const };
  const tasks = useQuery({
    ...metricSeriesQueryOptions(api, scope, {
      ...base,
      metric: "tasks.leadTimeHours",
    }),
    enabled,
  });
  const merged = useQuery({
    ...metricSeriesQueryOptions(api, scope, { ...base, metric: "prs.merged" }),
    enabled,
  });
  const lead = leadTimeOf(tasks.data);
  const mergedFigure = countFigure(merged.data);
  const mergedCount = mergedFigure.kind === "value" ? mergedFigure.value : 0;
  const stats = lead === null && mergedCount === 0 ? [] : [
    ...(lead === null ? [] : [{
      icon: <CircleCheckIcon aria-hidden="true" />,
      label: t("tasks.rails.week.delivered"),
      value: String(lead.count),
    }]),
    ...(mergedFigure.kind === "value"
      ? [{
        icon: <GitMergeIcon aria-hidden="true" />,
        label: t("tasks.rails.week.merged"),
        value: String(mergedFigure.value),
      }]
      : []),
    ...(lead?.median == null ? [] : [{
      icon: <ClockIcon aria-hidden="true" />,
      label: t("tasks.rails.week.median"),
      value: hoursText(lead.median, t),
    }]),
  ];
  return (
    <RailPanel
      phone={phone}
      title={t("tasks.rails.week.title")}
      action={<RailLink to="/delivery">{t("tasks.rails.week.more")}</RailLink>}
    >
      {tasks.isPending || merged.isPending
        ? <RailLoading label={t("tasks.rails.loading")} />
        : tasks.isError || merged.isError
        ? (
          <RailFailed
            error={tasks.error ?? merged.error}
            panel={t("tasks.rails.week.title")}
            onRetry={() =>
              void Promise.all([tasks.refetch(), merged.refetch()])}
          />
        )
        : stats.length === 0
        ? <RailNote>{t("tasks.rails.week.none")}</RailNote>
        : (
          <RailList>
            {stats.map((stat) => <RailStat key={stat.label} {...stat} />)}
          </RailList>
        )}
    </RailPanel>
  );
}

function useWeek(): [string, string] {
  const end = new Date();
  end.setMinutes(0, 0, 0);
  end.setHours(end.getHours() + 1);
  return [new Date(end.getTime() - WEEK_MS).toISOString(), end.toISOString()];
}

export type RailWorkflow = Readonly<{
  id: string;
  title: string;
  description?: string;
  disabled: boolean;
}>;

export function NewTaskRail(
  { onUse, workflows }: {
    readonly workflows: readonly RailWorkflow[];
    readonly onUse: (id: string) => void;
  },
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const enabled = useEnabled();
  const phone = usePhone();
  const recent = useQuery({
    ...tasksListQueryOptions(api, scope, { limit: 4 }),
    enabled,
  });
  return (
    <>
      <RailPanel
        phone={phone}
        title={t("tasks.rails.workflows.title")}
        action={
          <RailLink to="/library">
            {t("tasks.rails.workflows.library")}
          </RailLink>
        }
      >
        {workflows.length === 0
          ? <RailNote>{t("tasks.rails.workflows.none")}</RailNote>
          : (
            <RailList>
              {workflows.map((workflow) => (
                <RailRow
                  key={workflow.id}
                  icon={<WorkflowIcon aria-hidden="true" />}
                  label={workflow.title}
                  description={workflow.description}
                  trailing={
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={workflow.disabled}
                      aria-label={t("tasks.rails.workflows.useLabel", {
                        workflow: workflow.title,
                      })}
                      onClick={() => onUse(workflow.id)}
                    >
                      {t("tasks.rails.workflows.use")}
                    </Button>
                  }
                />
              ))}
            </RailList>
          )}
      </RailPanel>
      <RailPanel
        phone={phone}
        title={t("tasks.rails.recent.title")}
        action={<RailLink to="/tasks">{t("tasks.rails.recent.all")}</RailLink>}
      >
        {recent.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : recent.isError
          ? (
            <RailFailed
              error={recent.error}
              panel={t("tasks.rails.recent.title")}
              onRetry={() => void recent.refetch()}
            />
          )
          : recent.data.items.length === 0
          ? <RailNote>{t("tasks.rails.recent.none")}</RailNote>
          : (
            <RailList>
              {recent.data.items.map((task) => {
                const stage = stageOf(task);
                return (
                  <RailRow
                    key={task.id}
                    icon={<TaskStateIcon state={STAGE_ROWS[stage].state} />}
                    label={<TaskLink id={task.id} title={task.title} />}
                    meta={t(`tasks.list.status.${stage}`)}
                  />
                );
              })}
            </RailList>
          )}
      </RailPanel>
    </>
  );
}

const LIBRARY_RAIL_ROWS = 5;
const MINUTE_SECONDS = 60;
const HOUR_MINUTES = 60;

type Translate = ReturnType<typeof useI18n>["translate"];

function latestComparison(runs: readonly EvaluationBatch[]) {
  const latest = runs[0];
  if (latest === undefined) return null;
  const partner = runs.slice(1).find((run) =>
    run.datasetDigest === latest.datasetDigest
  );
  if (partner === undefined) return null;
  const order = olderFirst(latest, partner);
  const first = order.id === latest.id ? latest : partner;
  const second = first === latest ? partner : latest;
  return { id: order.id, other: order.other, first, second };
}

function passRateOf(run: EvaluationBatch): number {
  return run.requiredCount === 0 ? 0 : run.counts.passed / run.requiredCount;
}

function durationText(run: EvaluationBatch, t: Translate): string {
  if (run.completedAt === null) return t("library.rail.evaluation.running");
  const seconds = Math.max(
    0,
    Math.round(
      (Date.parse(run.completedAt) - Date.parse(run.createdAt)) / 1000,
    ),
  );
  if (seconds < MINUTE_SECONDS) {
    return t("library.rail.evaluation.seconds", { count: seconds });
  }
  const minutes = Math.round(seconds / MINUTE_SECONDS);
  if (minutes < HOUR_MINUTES) {
    return t("library.rail.evaluation.minutes", { count: minutes });
  }
  return t("library.rail.evaluation.hours", {
    hours: Math.floor(minutes / HOUR_MINUTES),
    minutes: minutes % HOUR_MINUTES,
  });
}

function EvaluationCard(
  { better, label, run }: {
    readonly run: EvaluationBatch;
    readonly label: string;
    readonly better: boolean;
  },
) {
  const { translate: t } = useI18n();
  return (
    <div
      className={`flex min-w-0 flex-1 flex-col gap-1 rounded-md border p-2 text-xs ${
        better ? "border-success/40 bg-success/5" : "border-border"
      }`}
      data-testid="library-rail-evaluation-card"
      data-tone={better ? "success" : "neutral"}
    >
      <p className="m-0 truncate font-medium">{label}</p>
      <p className="m-0">
        {t("library.rail.evaluation.passed", {
          passed: run.counts.passed,
          required: run.requiredCount,
        })}
      </p>
      <p className="m-0 text-muted-foreground">
        {usd(
          run.budget.settledUsd,
          (smallest) =>
            t("library.evaluation.cost.lessThanCent", { amount: smallest }),
        )}
        {" · "}
        {durationText(run, t)}
      </p>
    </div>
  );
}

const AGENT_BADGE_KEYS = {
  inUse: "library.badge.inUse",
  turnedOff: "library.badge.turnedOff",
  noVersionInUse: "library.badge.noVersionInUse",
} as const satisfies Record<DefinitionBadge, string>;

export function LibraryRail() {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const enabled = useEnabled();
  const phone = usePhone();
  const agents = useQuery({
    ...libraryAgentsQueryOptions(api, scope),
    enabled,
  });
  const skills = useInfiniteQuery({
    ...skillsQueryOptions(api, scope, {}, LIBRARY_RAIL_ROWS),
    enabled,
  });
  const evaluations = useInfiniteQuery({
    ...evaluationBatchesQueryOptions(api, scope),
    enabled,
  });
  const comparison = latestComparison(
    evaluations.data?.pages.flatMap((page) => page.items) ?? [],
  );
  const unnamed = t("library.agent.unnamed");
  const agentRows = byName(agents.data?.items ?? []).slice(
    0,
    LIBRARY_RAIL_ROWS,
  );
  const skillRows = (skills.data?.pages[0]?.items ?? []).slice(
    0,
    LIBRARY_RAIL_ROWS,
  );
  return (
    <>
      <RailPanel
        phone={phone}
        title={t("library.rail.agents.title")}
        action={
          <ActionLink to="/library" search={{ tab: "agents" }}>
            {t("library.rail.agents.all")}
          </ActionLink>
        }
      >
        {agents.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : agents.isError
          ? (
            <RailFailed
              error={agents.error}
              panel={t("library.rail.agents.title")}
              onRetry={() => void agents.refetch()}
            />
          )
          : agentRows.length === 0
          ? <RailNote>{t("library.rail.agents.none")}</RailNote>
          : (
            <RailList>
              {agentRows.map((agent) => (
                <RailRow
                  key={agent.id}
                  icon={<BotIcon aria-hidden="true" />}
                  label={
                    <RowLink
                      to="/library/agents/$agentId"
                      params={{ agentId: agent.id }}
                    >
                      {displayAgentName(agent.name, unnamed)}
                    </RowLink>
                  }
                  meta={t(AGENT_BADGE_KEYS[definitionBadge(agent)])}
                />
              ))}
            </RailList>
          )}
      </RailPanel>
      <RailPanel
        phone={phone}
        title={t("library.rail.skills.title")}
        action={
          <ActionLink to="/library" search={{ tab: "skills" }}>
            {t("library.rail.skills.all")}
          </ActionLink>
        }
      >
        {skills.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : skills.isError
          ? (
            <RailFailed
              error={skills.error}
              panel={t("library.rail.skills.title")}
              onRetry={() => void skills.refetch()}
            />
          )
          : skillRows.length === 0
          ? <RailNote>{t("library.rail.skills.none")}</RailNote>
          : (
            <RailList>
              {skillRows.map((skill) => (
                <RailRow
                  key={skill.id}
                  icon={<ScrollTextIcon aria-hidden="true" />}
                  label={
                    <RowLink
                      to="/library/skills/$skillId"
                      params={{ skillId: skill.id }}
                    >
                      {skill.name}
                    </RowLink>
                  }
                />
              ))}
            </RailList>
          )}
      </RailPanel>
      <RailPanel phone={phone} title={t("library.rail.evaluation.title")}>
        {evaluations.isPending
          ? <RailLoading label={t("tasks.rails.loading")} />
          : evaluations.isError
          ? (
            <RailFailed
              error={evaluations.error}
              panel={t("library.rail.evaluation.title")}
              onRetry={() => void evaluations.refetch()}
            />
          )
          : evaluations.data.pages[0]?.items.length === 0
          ? <RailNote>{t("library.rail.evaluation.none")}</RailNote>
          : comparison === null
          ? <RailNote>{t("library.rail.evaluation.noComparison")}</RailNote>
          : <EvaluationSummary comparison={comparison} />}
      </RailPanel>
    </>
  );
}

function EvaluationSummary(
  { comparison }: {
    readonly comparison: NonNullable<ReturnType<typeof latestComparison>>;
  },
) {
  const { translate: t } = useI18n();
  const { first, second } = comparison;
  const title = compareTitle(
    first,
    second,
    (run) => pinTitle(run.candidate, run.candidateDefinition),
  );
  const text = (words: Words) => t(words.key, words.values);
  const heading = title.kind === "same"
    ? t("library.compare.title.same", {
      name: title.name,
      left: title.left,
      right: title.right,
    })
    : t("library.compare.title.two", {
      left: text(title.left),
      right: text(title.right),
    });
  const labelOf = (side: "left" | "right", run: EvaluationBatch) => {
    const version = compareSideVersion(first, second, side);
    return version === null
      ? text(pinTitle(run.candidate, run.candidateDefinition))
      : t("library.compare.side.version", { version });
  };
  const firstRate = passRateOf(first);
  const secondRate = passRateOf(second);
  return (
    <div className="flex flex-col gap-2">
      <RowLink
        to="/library/evaluations/$batchId/compare"
        params={{ batchId: comparison.id }}
        search={{ other: comparison.other }}
      >
        {heading}
      </RowLink>
      <div className="flex gap-2">
        <EvaluationCard
          run={first}
          label={labelOf("left", first)}
          better={firstRate > secondRate}
        />
        <EvaluationCard
          run={second}
          label={labelOf("right", second)}
          better={secondRate > firstRate}
        />
      </div>
    </div>
  );
}
