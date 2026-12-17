import type { DataTableColumn } from "@/components/task-data-table";
import { Panel, StatusDot, type Tone } from "@/components/ui/panel";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type CommitCandidate,
  committed,
  type HandoffState,
  type LaneStatus,
  type PlanLane,
} from "./model.ts";

const TONES: Record<LaneStatus, Tone> = {
  planned: "neutral",
  ready: "neutral",
  waiting: "neutral",
  running: "info",
  completed: "success",
  stale: "warning",
  failed: "danger",
  stopped: "neutral",
  canceled: "neutral",
};

function LaneStatusBadge({ status }: Readonly<{ status: LaneStatus }>) {
  const { translate: t } = useI18n();
  return (
    <span className="text-sm text-foreground" data-lane-status-badge={status}>
      <StatusDot tone={TONES[status]}>
        {t(`tasks.coordination.lane.status.${status}`)}
      </StatusDot>
    </span>
  );
}

function ChildTaskLink(
  { childTaskId, title }: Readonly<{
    childTaskId: string;
    title: string | undefined;
  }>,
) {
  const { translate: t } = useI18n();
  return (
    <RouterLink
      to="/tasks/$taskId"
      params={{ taskId: childTaskId }}
      aria-label={title
        ? t("tasks.coordination.lane.openTitled", { title })
        : t("tasks.coordination.lane.openTask")}
    >
      {title ?? t("tasks.coordination.lane.openTask")}
    </RouterLink>
  );
}

export type LaneColumnsOptions = Readonly<{
  titles: ReadonlyMap<string, string>;
  artifacts: (lane: PlanLane) => readonly CommitCandidate[] | undefined;
  childTitle: (childTaskId: string) => string | undefined;
  handoff: (input: PlanLane["inputs"][number]) => HandoffState;
}>;

function Handoffs(
  { lane, name, handoff }: {
    lane: PlanLane;
    name: (key: string) => string;
    handoff: LaneColumnsOptions["handoff"];
  },
) {
  const { translate: t } = useI18n();
  if (lane.inputs.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1"
      role="list"
      aria-label={t("tasks.coordination.lane.inputs")}
      data-ui-region="lane-handoffs"
    >
      {lane.inputs.map((input) => {
        const state = handoff(input);
        return (
          <div
            className="flex flex-wrap items-center gap-2"
            key={`${input.fromLane}/${input.outputKey}`}
            role="listitem"
            data-handoff-state={state}
          >
            <span className="text-xs text-foreground/70">
              {t("tasks.coordination.lane.handoff", {
                lane: name(input.fromLane),
                outputKey: input.outputKey,
              })}
            </span>
            <span
              className={state === "committed"
                ? "text-xs text-success"
                : "text-xs text-foreground/70"}
            >
              {state === "committed"
                ? t("tasks.coordination.lane.handoffCommitted")
                : t("tasks.coordination.lane.handoffWaiting")}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function useLaneColumns(
  { titles, artifacts, childTitle, handoff }: LaneColumnsOptions,
): DataTableColumn<PlanLane>[] {
  const { translate: t } = useI18n();
  const name = (key: string) => titles.get(key) ?? key;
  return [
    {
      id: "lane",
      header: t("tasks.coordination.lanes"),
      className: "w-[220px]",
      cell: (lane) => (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-foreground">
            {lane.repository ?? t("tasks.coordination.lane.repositoryUnknown")}
          </span>
          {lane.alias && (
            <span className="font-mono text-xs text-foreground/70 tabular-nums">
              {t("tasks.coordination.lane.alias", { alias: lane.alias })}
            </span>
          )}
          {lane.title !== lane.key && lane.title !== lane.alias && (
            <span className="text-xs text-foreground/70">{lane.title}</span>
          )}
        </div>
      ),
    },
    {
      id: "status",
      header: t("tasks.coordination.status.column"),
      className: "w-[112px]",
      cell: (lane) => <LaneStatusBadge status={lane.status} />,
    },
    {
      id: "prerequisites",
      header: t("tasks.coordination.prerequisites.column"),
      className: "w-[200px]",
      cell: (lane) => (
        <div className="flex flex-col gap-1">
          <p
            className={lane.prerequisites.length === 0
              ? "m-0 text-xs text-foreground/70"
              : "m-0 text-xs text-foreground"}
          >
            {lane.prerequisites.length === 0
              ? t("tasks.coordination.lane.noPrerequisites")
              : t("tasks.coordination.lane.prerequisites", {
                lanes: lane.prerequisites.map(name).join(", "),
              })}
          </p>
          {lane.status === "waiting" && (
            <span className="text-xs text-foreground/70">
              {t("tasks.coordination.lane.waitingHint")}
            </span>
          )}
          {lane.status === "stopped" && (
            <span className="text-xs text-foreground/70">
              {t("tasks.coordination.lane.stoppedHint")}
            </span>
          )}
          {lane.status === "stale" && (
            <span className="text-xs text-foreground/70">
              {t("tasks.coordination.lane.staleHint")}
            </span>
          )}
          <Handoffs lane={lane} name={name} handoff={handoff} />
        </div>
      ),
    },
    {
      id: "outputs",
      header: t("tasks.coordination.lane.outputs"),
      cell: (lane) => (
        <div
          className="flex flex-col gap-1"
          role="list"
          aria-label={t("tasks.coordination.lane.outputs")}
        >
          {lane.outputs.map((output) => {
            const done = committed(output, artifacts(lane));
            return (
              <div
                className="flex flex-wrap items-center gap-2"
                key={output.key}
                role="listitem"
              >
                <code className="font-mono text-xs">{output.key}</code>
                <span
                  className={done
                    ? "text-xs text-emerald-700 dark:text-emerald-400"
                    : "text-xs text-foreground/70"}
                >
                  {done
                    ? t("tasks.coordination.lane.committed")
                    : t("tasks.coordination.lane.declared")}
                </span>
              </div>
            );
          })}
        </div>
      ),
    },
    {
      id: "child",
      header: t("tasks.coordination.child.column"),
      className: "w-[120px]",
      align: "end",
      cell: (lane) =>
        lane.childTaskId
          ? (
            <ChildTaskLink
              childTaskId={lane.childTaskId}
              title={childTitle(lane.childTaskId)}
            />
          )
          : (
            <p className="text-xs text-foreground/70">
              {t("tasks.coordination.lane.noTask")}
            </p>
          ),
    },
  ];
}

export function LaneCards(
  { lanes, titles, artifacts, childTitle, handoff }: LaneColumnsOptions & {
    lanes: readonly PlanLane[];
  },
) {
  const { translate: t } = useI18n();
  const name = (key: string) => titles.get(key) ?? key;
  return (
    <div
      className="flex flex-col"
      role="list"
      aria-label={t("tasks.coordination.lanes")}
    >
      {lanes.map((lane) => {
        const done = lane.outputs.filter((output) =>
          committed(output, artifacts(lane))
        );
        return (
          <div
            key={lane.key}
            role="listitem"
            data-lane-key={lane.key}
            data-lane-status={lane.status}
          >
            <div className="flex flex-col gap-1 border-b border-border px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">
                  {lane.repository ??
                    t("tasks.coordination.lane.repositoryUnknown")}
                </span>
                <LaneStatusBadge status={lane.status} />
              </div>
              {done.length > 0 && (
                <span className="font-mono text-xs text-foreground/70 tabular-nums">
                  {[
                    lane.alias
                      ? t("tasks.coordination.lane.alias", {
                        alias: lane.alias,
                      })
                      : null,
                    ...done.map((output) =>
                      `${output.key} ${
                        t("tasks.coordination.lane.committed").toLowerCase()
                      }`
                    ),
                  ].filter((part) => part !== null).join(" · ")}
                </span>
              )}
              {lane.title !== lane.key && lane.title !== lane.alias && (
                <span className="text-xs text-foreground/70">
                  {lane.title}
                </span>
              )}
              {(lane.prerequisites.length > 0 || done.length === 0) && (
                <p
                  className={lane.prerequisites.length === 0
                    ? "text-xs text-foreground/70"
                    : "text-xs text-foreground"}
                >
                  {lane.prerequisites.length === 0
                    ? t("tasks.coordination.lane.noPrerequisites")
                    : t("tasks.coordination.lane.prerequisites", {
                      lanes: lane.prerequisites.map(name).join(", "),
                    })}
                </p>
              )}
              {lane.status === "waiting" && (
                <span className="text-xs text-foreground/70">
                  {t("tasks.coordination.lane.waitingHint")}
                </span>
              )}
              {lane.status === "stopped" && (
                <span className="text-xs text-foreground/70">
                  {t("tasks.coordination.lane.stoppedHint")}
                </span>
              )}
              {lane.status === "stale" && (
                <span className="text-xs text-foreground/70">
                  {t("tasks.coordination.lane.staleHint")}
                </span>
              )}
              <Handoffs lane={lane} name={name} handoff={handoff} />
              {lane.childTaskId && (
                <ChildTaskLink
                  childTaskId={lane.childTaskId}
                  title={childTitle(lane.childTaskId)}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function laneStages(lanes: readonly PlanLane[]): PlanLane[][] {
  const known = new Map(lanes.map((lane) => [lane.key, lane]));
  const depth = new Map<string, number>();
  const depthOf = (lane: PlanLane, trail: ReadonlySet<string>): number => {
    const cached = depth.get(lane.key);
    if (cached !== undefined) return cached;
    const before = lane.prerequisites
      .map((key) => known.get(key))
      .filter((each): each is PlanLane =>
        each !== undefined && !trail.has(each.key)
      )
      .map((each) => depthOf(each, new Set([...trail, lane.key])) + 1);
    const value = Math.max(0, ...before);
    depth.set(lane.key, value);
    return value;
  };
  const stages: PlanLane[][] = [];
  for (const lane of lanes) {
    const level = depthOf(lane, new Set());
    (stages[level] ??= []).push(lane);
  }
  return stages.filter((stage) => stage.length > 0);
}

function stageKey(index: number, count: number) {
  return index === 0 ? "first" : index === count - 1 ? "last" : "then";
}

export function LaneMap(
  { lanes, titles, artifacts, childTitle, handoff }: LaneColumnsOptions & {
    lanes: readonly PlanLane[];
  },
) {
  const { translate: t } = useI18n();
  const columns = useLaneColumns({ titles, artifacts, childTitle, handoff });
  const cell = (id: string, lane: PlanLane) =>
    columns.find((column) => column.id === id)?.cell(lane);
  const stages = laneStages(lanes);
  return (
    <div
      aria-label={t("tasks.coordination.lanes")}
      className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none"
      data-slot="lane-map"
      role="list"
    >
      {stages.map((stage, index) => {
        const name = t(
          `tasks.coordination.stage.${stageKey(index, stages.length)}`,
        );
        return (
          <div
            className="flex min-w-0 flex-col gap-3"
            key={stage[0]!.key}
            role="listitem"
          >
            <div className="flex items-center gap-3 ps-1">
              <h2
                className="text-sm font-normal text-subtle"
                id={`lane-stage-${stage[0]!.key}`}
              >
                {stage.length > 1
                  ? t("tasks.coordination.stage.parallel", { stage: name })
                  : name}
              </h2>
              <span aria-hidden="true" className="h-px flex-1 bg-line" />
              {index < stages.length - 1
                ? (
                  <span
                    aria-hidden="true"
                    className="text-faint rtl:-scale-x-100"
                  >
                    →
                  </span>
                )
                : null}
            </div>
            <div
              aria-labelledby={`lane-stage-${stage[0]!.key}`}
              className="flex min-w-0 flex-col gap-3"
              role="list"
            >
              {stage.map((lane) => (
                <div
                  className="min-w-0"
                  data-lane-key={lane.key}
                  data-lane-status={lane.status}
                  key={lane.key}
                  role="listitem"
                >
                  <Panel>
                    <div className="flex flex-col gap-3 px-5 py-4 wrap-anywhere">
                      <LaneStatusBadge status={lane.status} />
                      {cell("lane", lane)}
                      <div className="text-sm">
                        {cell("prerequisites", lane)}
                      </div>
                      {lane.outputs.length > 0
                        ? (
                          <div className="flex flex-col gap-1">
                            <span className="text-xs text-faint">
                              {t("tasks.coordination.lane.outputs")}
                            </span>
                            {cell("outputs", lane)}
                          </div>
                        )
                        : null}
                      <div className="flex items-center gap-2 border-t border-line pt-3 text-xs text-subtle">
                        {cell("child", lane)}
                      </div>
                    </div>
                  </Panel>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
