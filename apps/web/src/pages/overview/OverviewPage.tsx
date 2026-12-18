import { type ReactNode, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  ChevronUpIcon,
  ListTodoIcon,
  ServerIcon,
  ServerOffIcon,
} from "lucide-react";
import { formatDate, formatNumber } from "@bakery/i18n";
import { cn } from "cn";
import { AppLink } from "@/components/ui/app-link";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { CanvasFrame } from "@/components/workflow/canvas-frame";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBakeryApi } from "../../api/context.tsx";
import {
  machineCurrentWorkQueryOptions,
  metricSeriesQueryOptions,
  organizationQueryOptions,
  tasksCreatedSinceQueryOptions,
  tasksListQueryOptions,
  workersListQueryOptions,
} from "../../api/query.ts";
import { asyncKindForError } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../../app/restore-organization.ts";
import { useNow } from "../../app/use-now.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../../shell/shell-slots.tsx";
import { machineLastSeen } from "../machine-state.ts";
import {
  longestOffline,
  type MachineNode,
  machineNodes,
  needsYouItems,
  type NeedsYouItem,
  readouts,
  releasedThisWeek,
  type TaskNode,
  taskNodes,
  type WeekDay,
  weekDays,
  weekWindow,
} from "./overview-state.ts";

const ROWS_SHOWN = 8;
const TASK_WIDTH = 336;
const MACHINE_X = 456;
const MACHINE_WIDTH = 240;
const ROW_HEIGHT = 90;
const NODE_HEIGHT = 64;
const GRAPH_WIDTH = MACHINE_X + MACHINE_WIDTH;

const rem = (px: number) => `${px / 16}rem`;

type Translate = ReturnType<typeof useI18n>["translate"];

function useAgo() {
  const { locale, timeZone } = useI18n();
  const now = useNow(60_000);
  return (value: string) => machineLastSeen(value, locale, timeZone, now).label;
}

function Readout(
  { value, unit, label }: {
    readonly value: ReactNode;
    readonly unit?: ReactNode;
    readonly label: string;
  },
) {
  return (
    <div className="min-w-0" data-overview-readout>
      <div className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="text-3xl leading-none font-light tracking-tight">
          {value}
        </span>
        {unit === undefined
          ? null
          : <span className="text-xs text-muted-foreground">{unit}</span>}
      </div>
      <div className="mt-2 text-xs tracking-wider text-muted-foreground uppercase">
        {label}
      </div>
    </div>
  );
}

function Dot({ tone }: { readonly tone: "ok" | "live" | "needs" | "idle" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        tone === "ok" && "bg-success",
        tone === "live" &&
          "animate-pulse bg-foreground motion-reduce:animate-none",
        tone === "needs" && "bg-warning",
        tone === "idle" && "bg-muted-foreground/50",
      )}
    />
  );
}

type NodePlace = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
};

function GraphNode(
  { href, place, icon, title, sub, look, dot, testId }: {
    readonly href: string;
    readonly place?: NodePlace;
    readonly icon: ReactNode;
    readonly title: string;
    readonly sub: string;
    readonly look: "plain" | "needs" | "pending" | "off";
    readonly dot?: "ok" | "live" | "needs" | "idle";
    readonly testId: string;
  },
) {
  return (
    <a
      href={href}
      data-testid={testId}
      data-look={look}
      className={cn(
        "flex items-center gap-3 rounded-lg border px-3.5 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
        place === undefined ? "relative w-full" : "absolute",
        look === "plain" && "border-border bg-card",
        look === "needs" &&
          "border-warning/70 bg-card shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-warning)_12%,transparent)]",
        look === "pending" && "border-dashed border-border bg-transparent",
        look === "off" && "border-border/60 bg-transparent opacity-60",
      )}
      style={place === undefined ? { height: rem(NODE_HEIGHT) } : {
        left: rem(place.x),
        top: rem(place.y),
        width: rem(place.width),
        height: rem(NODE_HEIGHT),
      }}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span
          className={cn(
            "block truncate text-xs",
            look === "needs" ? "text-warning" : "text-muted-foreground",
          )}
        >
          {sub}
        </span>
      </span>
      {dot === undefined ? null : <Dot tone={dot} />}
    </a>
  );
}

function machineLine(
  node: MachineNode,
  translate: Translate,
  ago: (value: string) => string,
): string {
  const count = node.runningTaskIds.length;
  switch (node.state) {
    case "online":
      return count > 0
        ? translate("overview.graph.machine.onlineRunning", { count })
        : translate("overview.graph.machine.online");
    case "draining":
      return count > 0
        ? translate("overview.graph.machine.drainingRunning", { count })
        : translate("overview.graph.machine.draining");
    case "offline":
      return node.lastHeartbeatAt === null
        ? translate("overview.graph.machine.offlineNever")
        : translate("overview.graph.machine.offline", {
          when: ago(node.lastHeartbeatAt),
        });
    case "revoked":
      return translate("overview.graph.machine.revoked");
  }
}

function TaskCard(
  { task, place }: { readonly task: TaskNode; readonly place?: NodePlace },
) {
  const { translate } = useI18n();
  const ago = useAgo();
  return (
    <GraphNode
      testId="overview-task"
      href={`/tasks/${task.id}`}
      place={place}
      icon={<ListTodoIcon aria-hidden="true" />}
      title={task.title}
      sub={translate(
        task.state === "running"
          ? "overview.graph.taskRunning"
          : "overview.graph.taskWaiting",
        { since: ago(task.since) },
      )}
      look={task.state === "running" ? "plain" : "pending"}
      dot={task.state === "running" ? "live" : undefined}
    />
  );
}

function MachineCard(
  { machine, place }: {
    readonly machine: MachineNode;
    readonly place?: NodePlace;
  },
) {
  const { translate } = useI18n();
  const ago = useAgo();
  return (
    <GraphNode
      testId="overview-machine"
      href={`/machines/${machine.id}`}
      place={place}
      icon={machine.state === "offline" || machine.state === "revoked"
        ? <ServerOffIcon aria-hidden="true" />
        : <ServerIcon aria-hidden="true" />}
      title={machine.name}
      sub={machineLine(machine, translate, ago)}
      look={machine.state === "revoked"
        ? "off"
        : machine.needsYou
        ? "needs"
        : "plain"}
      dot={machine.state === "online"
        ? "ok"
        : machine.state === "draining"
        ? "idle"
        : machine.state === "offline"
        ? "needs"
        : undefined}
    />
  );
}

function StackedGraph(
  { tasks, machines }: {
    readonly tasks: readonly TaskNode[];
    readonly machines: readonly MachineNode[];
  },
) {
  const { translate } = useI18n();
  const shownTasks = tasks.slice(0, ROWS_SHOWN);
  const shownMachines = machines.slice(0, ROWS_SHOWN);
  return (
    <section
      aria-label={translate("overview.graph.label")}
      className="grid gap-5"
    >
      <div className="grid gap-2">
        <h2 className="text-sm font-medium">
          {translate("overview.graph.tasksHeading")}
        </h2>
        {shownTasks.length === 0
          ? (
            <p className="text-sm text-muted-foreground">
              {translate("overview.graph.noTasks")}
            </p>
          )
          : shownTasks.map((task) => <TaskCard key={task.id} task={task} />)}
        {tasks.length > ROWS_SHOWN
          ? (
            <span className="text-sm">
              <AppLink href="/tasks" variant="quiet">
                {translate("overview.graph.moreTasks", {
                  count: tasks.length - ROWS_SHOWN,
                })}
              </AppLink>
            </span>
          )
          : null}
      </div>
      <div className="grid gap-2">
        <h2 className="text-sm font-medium">
          {translate("overview.graph.machinesHeading")}
        </h2>
        {shownMachines.length === 0
          ? (
            <p className="text-sm text-muted-foreground">
              {translate("overview.graph.noMachines")}
            </p>
          )
          : shownMachines.map((machine) => (
            <MachineCard key={machine.id} machine={machine} />
          ))}
        {machines.length > ROWS_SHOWN
          ? (
            <span className="text-sm">
              <AppLink href="/machines" variant="quiet">
                {translate("overview.graph.moreMachines", {
                  count: machines.length - ROWS_SHOWN,
                })}
              </AppLink>
            </span>
          )
          : null}
      </div>
    </section>
  );
}

function Graph(
  { tasks, machines }: {
    readonly tasks: readonly TaskNode[];
    readonly machines: readonly MachineNode[];
  },
) {
  const { translate } = useI18n();
  const shownTasks = tasks.slice(0, ROWS_SHOWN);
  const shownMachines = machines.slice(0, ROWS_SHOWN);
  const rows = Math.max(shownTasks.length, shownMachines.length, 1) +
    (tasks.length > ROWS_SHOWN || machines.length > ROWS_SHOWN ? 1 : 0);
  const height = rows * ROW_HEIGHT;
  const machineRow = new Map(
    shownMachines.map((machine, index) => [machine.id, index]),
  );
  const middle = (index: number) => index * ROW_HEIGHT + NODE_HEIGHT / 2;
  return (
    <div
      data-pan
      data-testid="overview-graph"
      className="flex touch-pan-x touch-pan-y overflow-x-auto overscroll-contain rounded-xl border border-border bg-card/40 p-4"
    >
      <div
        role="group"
        aria-label={translate("overview.graph.label")}
        className="relative shrink-0"
        style={{ width: rem(GRAPH_WIDTH), height: rem(height) }}
      >
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full stroke-muted-foreground"
          viewBox={`0 0 ${GRAPH_WIDTH} ${height}`}
          fill="none"
          strokeWidth={1}
        >
          {shownTasks.map((task, index) => {
            const target = task.machineId === null
              ? undefined
              : machineRow.get(task.machineId);
            if (target === undefined) {
              return null;
            }
            const from = middle(index);
            const to = middle(target);
            const bend = (MACHINE_X - TASK_WIDTH) / 2;
            return (
              <path
                key={task.id}
                data-wire={task.id}
                d={`M${TASK_WIDTH} ${from} C${TASK_WIDTH + bend} ${from} ${
                  MACHINE_X - bend
                } ${to} ${MACHINE_X} ${to}`}
                strokeDasharray="4 4"
              />
            );
          })}
        </svg>
        {shownTasks.length === 0
          ? (
            <p className="absolute top-5 left-0 text-sm text-muted-foreground">
              {translate("overview.graph.noTasks")}
            </p>
          )
          : shownTasks.map((task, index) => (
            <TaskCard
              key={task.id}
              task={task}
              place={{ x: 0, y: index * ROW_HEIGHT, width: TASK_WIDTH }}
            />
          ))}
        {shownMachines.length === 0
          ? (
            <p
              className="absolute top-5 text-sm text-muted-foreground"
              style={{ left: rem(MACHINE_X) }}
            >
              {translate("overview.graph.noMachines")}
            </p>
          )
          : shownMachines.map((machine, index) => (
            <MachineCard
              key={machine.id}
              machine={machine}
              place={{
                x: MACHINE_X,
                y: index * ROW_HEIGHT,
                width: MACHINE_WIDTH,
              }}
            />
          ))}
        {tasks.length > ROWS_SHOWN
          ? (
            <span
              className="absolute left-0 text-sm"
              style={{ top: rem(ROWS_SHOWN * ROW_HEIGHT + 20) }}
            >
              <AppLink href="/tasks" variant="quiet">
                {translate("overview.graph.moreTasks", {
                  count: tasks.length - ROWS_SHOWN,
                })}
              </AppLink>
            </span>
          )
          : null}
        {machines.length > ROWS_SHOWN
          ? (
            <span
              className="absolute text-sm"
              style={{
                left: rem(MACHINE_X),
                top: rem(ROWS_SHOWN * ROW_HEIGHT + 20),
              }}
            >
              <AppLink href="/machines" variant="quiet">
                {translate("overview.graph.moreMachines", {
                  count: machines.length - ROWS_SHOWN,
                })}
              </AppLink>
            </span>
          )
          : null}
      </div>
    </div>
  );
}

function needsLine(item: NeedsYouItem, translate: Translate): string {
  if (item.kind === "task") {
    return item.status === "blocked"
      ? translate("overview.needs.task.blocked")
      : item.status === "failed"
      ? translate("overview.needs.task.failed")
      : translate("overview.needs.task.waiting_input");
  }
  return translate(`overview.needs.machine.${item.badge}`);
}

function NeedsYou({ items }: { readonly items: readonly NeedsYouItem[] }) {
  const { translate } = useI18n();
  const ago = useAgo();
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-labelledby="overview-needs-title"
      data-sheet={open ? "open" : "peek"}
      data-testid="overview-needs"
      className="flex min-h-0 flex-col rounded-xl border border-border bg-card/80 backdrop-blur-sm"
    >
      <div className="flex min-h-12 items-center gap-2 pr-4 xl:hidden">
        <h2 className="min-w-0 flex-1 text-sm">
          <button
            type="button"
            aria-expanded={open}
            aria-controls="overview-needs-body"
            onClick={() => setOpen(!open)}
            className="flex min-h-12 w-full items-center gap-2.5 py-2 pl-4 text-left text-sm font-medium"
          >
            <Dot tone={items.length > 0 ? "needs" : "ok"} />
            <span className="min-w-0 flex-1">
              {translate("overview.needs.count", { count: items.length })}
            </span>
            <ChevronUpIcon
              aria-hidden="true"
              className={cn(
                "size-5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
            />
          </button>
        </h2>
        <span className="inline-flex min-h-10 shrink-0 items-center text-xs">
          <AppLink href="/notifications" variant="quiet">
            {translate("overview.needs.openInbox")}
          </AppLink>
        </span>
      </div>
      <div
        id="overview-needs-body"
        className={cn("min-h-0 flex-col xl:flex", open ? "flex" : "hidden")}
      >
        <div className="hidden min-h-12 items-center gap-2.5 px-4 py-2 text-sm font-medium xl:flex">
          <Dot tone={items.length > 0 ? "needs" : "ok"} />
          <h2 id="overview-needs-title" className="min-w-0 flex-1 text-sm">
            {translate("overview.needs.title")}
          </h2>
          <span className="inline-flex min-h-10 items-center text-xs">
            <AppLink href="/notifications" variant="quiet">
              {translate("overview.needs.openInbox")}
            </AppLink>
          </span>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
          {items.length === 0
            ? (
              <p className="py-2 text-sm text-muted-foreground">
                {translate("overview.needs.empty")}
              </p>
            )
            : (
              <ul className="m-0 list-none p-0">
                {items.map((item) => (
                  <li
                    key={`${item.kind}-${item.id}`}
                    className="border-b border-border/60 last:border-b-0"
                  >
                    <a
                      href={item.kind === "task"
                        ? `/tasks/${item.id}`
                        : `/machines/${item.id}`}
                      className="flex min-h-13 items-center gap-3 rounded-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <Dot tone="needs" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {item.title}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {item.at === null
                            ? needsLine(item, translate)
                            : `${needsLine(item, translate)} · ${ago(item.at)}`}
                        </span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </div>
    </section>
  );
}

function Week({ days }: { readonly days: readonly WeekDay[] }) {
  const { translate, locale } = useI18n();
  const peak = Math.max(
    1,
    ...days.map((day) => Math.max(day.started, day.released ?? 0)),
  );
  const totalStarted = days.reduce((sum, day) => sum + day.started, 0);
  const totalMerged = days.some((day) => day.released === null)
    ? null
    : days.reduce((sum, day) => sum + (day.released ?? 0), 0);
  const dayName = (at: string) =>
    formatDate(new Date(at), locale, { weekday: "short", timeZone: "UTC" });
  return (
    <section
      aria-labelledby="overview-week-title"
      data-testid="overview-week"
      className="flex items-stretch gap-x-5 gap-y-3 rounded-xl border border-border bg-card/80 p-3 backdrop-blur-sm max-md:flex-col"
    >
      <div className="flex shrink-0 flex-col justify-center gap-1 md:w-68">
        <h2 id="overview-week-title" className="text-sm font-medium">
          {translate("overview.week.title")}
        </h2>
        <p className="text-xs text-muted-foreground">
          {translate("overview.week.description")}
        </p>
        <div className="mt-1 flex gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-xs bg-foreground/60"
            />
            {translate("overview.week.startedTotal", { count: totalStarted })}
          </span>
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-xs bg-foreground/25"
            />
            {totalMerged === null
              ? translate("overview.week.mergedUnknown")
              : translate("overview.week.mergedTotal", { count: totalMerged })}
          </span>
        </div>
      </div>
      <ol
        aria-label={translate("overview.week.chart")}
        className="m-0 flex min-w-0 flex-1 list-none items-end gap-1.5 p-0 md:gap-3"
      >
        {days.map((day) => {
          const name = dayName(day.at);
          const summary = day.released === null
            ? translate("overview.week.dayUnknown", {
              day: name,
              started: day.started,
            })
            : translate("overview.week.day", {
              day: name,
              started: day.started,
              released: day.released,
            });
          return (
            <li
              key={day.at}
              title={summary}
              aria-label={summary}
              className="flex min-w-0 flex-1 flex-col items-center gap-1.5"
            >
              <div
                aria-hidden="true"
                className="flex h-12 w-full items-end justify-center gap-1 border-b border-border"
              >
                <span
                  className="w-2 rounded-t-sm bg-foreground/60"
                  style={{ height: `${(day.started / peak) * 100}%` }}
                />
                <span
                  className="w-2 rounded-t-sm bg-foreground/25"
                  style={{ height: `${((day.released ?? 0) / peak) * 100}%` }}
                />
              </div>
              <span
                aria-hidden="true"
                className="text-xs whitespace-nowrap text-muted-foreground"
              >
                {name}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function OverviewEmpty() {
  const { translate } = useI18n();
  return (
    <Empty
      data-state="empty"
      data-testid="overview-empty"
      className="gap-4 p-8"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ServerIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{translate("overview.empty.title")}</EmptyTitle>
        <EmptyDescription>
          {translate("overview.empty.description")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        <AppLink href="/machines/new" variant="primaryButton">
          {translate("overview.empty.addMachine")}
        </AppLink>
        <AppLink href="/tasks/new" variant="button">
          {translate("overview.empty.newTask")}
        </AppLink>
      </EmptyContent>
    </Empty>
  );
}

export function OverviewPage() {
  const phone = useIsMobile();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  useRestoreOrganizationScope();
  const now = useNow(60_000);
  const ago = useAgo();
  const week = weekWindow(now);
  const organization = useQuery(organizationQueryOptions(api, scope));
  const working = useQuery(
    tasksListQueryOptions(api, scope, { view: "working", limit: 100 }),
  );
  const needs = useQuery(
    tasksListQueryOptions(api, scope, { view: "needs_you", limit: 100 }),
  );
  const workers = useQuery(workersListQueryOptions(api, scope, { limit: 100 }));
  const recent = useQuery(
    tasksCreatedSinceQueryOptions(api, scope, week.from),
  );
  const merged = useQuery(
    metricSeriesQueryOptions(api, scope, {
      metric: "prs.merged",
      from: week.from,
      to: week.to,
      resolution: "day",
    }),
  );
  const machines = workers.data?.items ?? [];
  const busy = machines.filter((machine) => machine.activeAttemptCount > 0);
  const work = useQueries({
    queries: busy.map((machine) =>
      machineCurrentWorkQueryOptions(api, scope, machine.id)
    ),
  });
  const attempts = Object.fromEntries(
    busy.map((machine, index) => [machine.id, work[index]?.data?.items ?? []]),
  );
  const loading = working.isPending || needs.isPending || workers.isPending;
  const failed = working.error ?? needs.error ?? workers.error;
  const retry = () => {
    void working.refetch();
    void needs.refetch();
    void workers.refetch();
  };
  const header = <ShellActiveNavigation id="overview" />;
  if (
    failed !== null && (working.data === undefined ||
      needs.data === undefined || workers.data === undefined)
  ) {
    const busyRetry = working.isFetching || needs.isFetching ||
      workers.isFetching;
    return (
      <>
        {header}
        <div className="p-4" data-testid="overview-page">
          <LoadFailedState
            scene={asyncKindForError(failed) === "offline"
              ? "offline"
              : "server-error"}
            state={busyRetry ? "retrying" : "default"}
            variant="page"
            title={translate("overview.error.title")}
            description={translate("overview.error.description")}
            action={
              <LoadFailedAction
                busy={busyRetry}
                onClick={busyRetry ? undefined : retry}
              >
                {translate("overview.error.retry")}
              </LoadFailedAction>
            }
          />
        </div>
      </>
    );
  }
  const tasks = working.data?.items ?? [];
  const nodes = machineNodes(machines, attempts);
  const taskList = taskNodes(tasks, nodes);
  const numbers = readouts(tasks, machines, nodes);
  const needsList = needsYouItems(needs.data?.items ?? [], machines);
  const days = weekDays(now, recent.data ?? [], merged.data ?? null);
  const released = merged.isSuccess ? releasedThisWeek(days) : null;
  const offline = longestOffline(nodes);
  const empty = !loading && machines.length === 0 && tasks.length === 0 &&
    needsList.length === 0 && (recent.data?.length ?? 0) === 0;
  const count = (value: number) => formatNumber(value, locale);
  const name = organization.data?.name;
  return (
    <>
      {header}
      <div
        data-canvas-column
        data-testid="overview-page"
        aria-busy={loading || undefined}
        className="flex min-w-0 flex-col gap-4 p-4"
      >
        <header className="pt-1">
          <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
            {name === undefined
              ? translate("overview.eyebrowNoName")
              : translate("overview.eyebrow", { organization: name })}
          </p>
          <h1 className="mt-2 text-2xl font-medium tracking-tight">
            {loading
              ? translate("overview.loading")
              : translate("overview.title", {
                tasks: numbers.runningTasks,
                machines: numbers.busyMachines,
              })}
          </h1>
          {loading || empty ? null : (
            <>
              <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 sm:flex sm:gap-x-10">
                <Readout
                  value={count(numbers.slotsInUse)}
                  unit={translate("overview.readout.slotsOf", {
                    total: count(numbers.slotsOnline),
                  })}
                  label={translate("overview.readout.slots")}
                />
                <Readout
                  value={count(numbers.waiting)}
                  label={translate("overview.readout.waiting")}
                />
                <Readout
                  value={count(numbers.machinesOnline)}
                  unit={translate("overview.readout.machinesOf", {
                    total: count(numbers.machinesListed),
                  })}
                  label={translate("overview.readout.machinesOnline")}
                />
                {merged.isError ? null : (
                  <Readout
                    value={released === null
                      ? translate("overview.readout.releasedUnknown")
                      : count(released)}
                    label={translate("overview.readout.released")}
                  />
                )}
              </div>
              <p className="mt-4 flex items-center gap-2.5 text-sm text-muted-foreground">
                <Dot tone={offline === null ? "ok" : "needs"} />
                {offline === null
                  ? translate("overview.note.allOnline")
                  : offline.lastHeartbeatAt === null
                  ? translate("overview.note.offlineNever", {
                    machine: offline.name,
                  })
                  : translate("overview.note.offline", {
                    machine: offline.name,
                    when: ago(offline.lastHeartbeatAt),
                  })}
              </p>
            </>
          )}
        </header>
        {empty ? <OverviewEmpty /> : (
          <>
            <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_23rem] xl:items-start">
              {phone === true && !loading
                ? (
                  <div className="max-xl:order-2">
                    <StackedGraph tasks={taskList} machines={nodes} />
                  </div>
                )
                : (
                  loading
                    ? (
                      <CanvasFrame
                        variant="fill"
                        loading
                        aria-label={translate("overview.graph.label")}
                        className="max-xl:order-2"
                      />
                    )
                    : (
                      <div className="min-w-0 max-xl:order-2">
                        <Graph tasks={taskList} machines={nodes} />
                      </div>
                    )
                )}
              <div className="min-w-0 max-xl:order-1">
                {loading ? null : <NeedsYou items={needsList} />}
              </div>
            </div>
            {loading ? null : <Week days={days} />}
          </>
        )}
      </div>
    </>
  );
}
