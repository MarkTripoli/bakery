import type { DataTableColumn } from "@/components/task-data-table";
import { Badge } from "@/components/ui/badge";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type CommitCandidate,
  committed,
  type HandoffState,
  type LaneStatus,
  type PlanLane,
} from "./model.ts";

type LaneBadgeVariant = "default" | "secondary" | "destructive" | "outline";

const TONES: Record<LaneStatus, LaneBadgeVariant> = {
  planned: "outline",
  ready: "secondary",
  waiting: "outline",
  running: "default",
  completed: "secondary",
  stale: "outline",
  failed: "destructive",
  stopped: "outline",
  canceled: "outline",
};

function LaneStatusBadge({ status }: Readonly<{ status: LaneStatus }>) {
  const { translate: t } = useI18n();
  return (
    <Badge variant={TONES[status]} data-lane-status-badge={status}>
      {t(`tasks.coordination.lane.status.${status}`)}
    </Badge>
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
                ? "text-xs text-emerald-700 dark:text-emerald-400"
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
