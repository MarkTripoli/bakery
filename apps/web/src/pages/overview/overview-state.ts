import type {
  MetricSeries,
  TaskResponse,
  WorkerAttemptResponse,
  WorkerResponse,
} from "../../api/client.ts";
import {
  codingAgents,
  machineBadge,
  signedOutAgents,
} from "../machine-state.ts";

export type OverviewTask = Pick<
  TaskResponse,
  "id" | "title" | "status" | "createdAt" | "updatedAt"
>;

export type OverviewMachine =
  & Pick<
    WorkerResponse,
    | "id"
    | "name"
    | "slots"
    | "status"
    | "desiredMode"
    | "connectivity"
    | "readiness"
    | "readinessReason"
    | "failedCheckIds"
    | "checks"
    | "activeAttemptCount"
    | "lastHeartbeatAt"
  >
  & Partial<Pick<WorkerResponse, "capabilities" | "signedOutAgentKeys">>;

export type OverviewAttempt = Pick<WorkerAttemptResponse, "taskId">;

export type MachineNodeState = "online" | "draining" | "offline" | "revoked";

export type MachineNode = {
  readonly id: string;
  readonly name: string;
  readonly state: MachineNodeState;
  readonly needsYou: boolean;
  readonly lastHeartbeatAt: string | null;
  readonly runningTaskIds: readonly string[];
};

export type TaskNode = {
  readonly id: string;
  readonly title: string;
  readonly state: "running" | "waiting";
  readonly since: string;
  readonly machineId: string | null;
};

export type NeedsYouItem =
  | {
    readonly kind: "task";
    readonly id: string;
    readonly title: string;
    readonly status: TaskResponse["status"];
    readonly at: string;
  }
  | {
    readonly kind: "machine";
    readonly id: string;
    readonly title: string;
    readonly badge:
      | "offline"
      | "notResponding"
      | "signedOut"
      | "needsAttention";
    readonly at: string | null;
  };

export type Readouts = {
  readonly slotsInUse: number;
  readonly slotsOnline: number;
  readonly waiting: number;
  readonly machinesOnline: number;
  readonly machinesListed: number;
  readonly runningTasks: number;
  readonly busyMachines: number;
};

export type WeekDay = {
  readonly at: string;
  readonly started: number;
  readonly released: number | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_DAYS = 7;

export function machineNodeState(machine: OverviewMachine): MachineNodeState {
  const badge = machineBadge(machine);
  if (badge === "retired") return "revoked";
  if (badge === "offline" || badge === "notResponding") return "offline";
  if (badge === "finishing" || badge === "paused") return "draining";
  return "online";
}

export function machineNeedsYou(machine: OverviewMachine): boolean {
  const badge = machineBadge(machine);
  return badge === "offline" || badge === "notResponding" ||
    badge === "signedOut" || badge === "needsAttention";
}

function signedOutOfEveryAgent(machine: OverviewMachine): boolean {
  const signedOut = signedOutAgents(machine);
  return signedOut.length > 0 &&
    codingAgents(machine.capabilities ?? []).every((agent) =>
      signedOut.includes(agent)
    );
}

const STATE_ORDER: Readonly<Record<MachineNodeState, number>> = {
  online: 0,
  draining: 1,
  offline: 2,
  revoked: 3,
};

export function machineNodes(
  machines: readonly OverviewMachine[],
  attempts: Readonly<Record<string, readonly OverviewAttempt[]>>,
): MachineNode[] {
  return machines
    .map((machine) => ({
      id: machine.id,
      name: machine.name,
      state: machineNodeState(machine),
      needsYou: machineNeedsYou(machine),
      lastHeartbeatAt: machine.lastHeartbeatAt,
      runningTaskIds: [
        ...new Set(
          (attempts[machine.id] ?? []).flatMap((attempt) =>
            attempt.taskId === null ? [] : [attempt.taskId]
          ),
        ),
      ],
    }))
    .sort((left, right) =>
      STATE_ORDER[left.state] - STATE_ORDER[right.state] ||
      right.runningTaskIds.length - left.runningTaskIds.length ||
      left.name.localeCompare(right.name)
    );
}

export function taskNodes(
  tasks: readonly OverviewTask[],
  machines: readonly MachineNode[],
): TaskNode[] {
  const placed = new Map<string, string>();
  for (const machine of machines) {
    for (const taskId of machine.runningTaskIds) {
      if (!placed.has(taskId)) placed.set(taskId, machine.id);
    }
  }
  const running = tasks
    .filter((task) => task.status === "active")
    .map((task): TaskNode => ({
      id: task.id,
      title: task.title,
      state: "running",
      since: task.updatedAt,
      machineId: placed.get(task.id) ?? null,
    }));
  const waiting = tasks
    .filter((task) => task.status === "queued")
    .map((task): TaskNode => ({
      id: task.id,
      title: task.title,
      state: "waiting",
      since: task.createdAt,
      machineId: null,
    }));
  return [...running, ...waiting];
}

export function readouts(
  tasks: readonly OverviewTask[],
  machines: readonly OverviewMachine[],
  nodes: readonly MachineNode[],
): Readouts {
  const listed = machines.filter((machine) =>
    machineNodeState(machine) !== "revoked"
  );
  const online = listed.filter((machine) =>
    machine.connectivity === undefined
      ? machine.status === "online"
      : machine.connectivity === "online"
  );
  return {
    slotsInUse: listed.reduce(
      (sum, machine) => sum + machine.activeAttemptCount,
      0,
    ),
    slotsOnline: online.filter((machine) => !signedOutOfEveryAgent(machine))
      .reduce((sum, machine) => sum + machine.slots, 0),
    waiting: tasks.filter((task) => task.status === "queued").length,
    machinesOnline: online.length,
    machinesListed: listed.length,
    runningTasks: tasks.filter((task) => task.status === "active").length,
    busyMachines:
      nodes.filter((node) =>
        node.state !== "revoked" && node.runningTaskIds.length > 0
      ).length,
  };
}

export function needsYouItems(
  tasks: readonly OverviewTask[],
  machines: readonly OverviewMachine[],
): NeedsYouItem[] {
  const fromTasks = tasks
    .filter((task) =>
      task.status === "waiting_input" || task.status === "blocked" ||
      task.status === "failed"
    )
    .map((task): NeedsYouItem => ({
      kind: "task",
      id: task.id,
      title: task.title,
      status: task.status,
      at: task.updatedAt,
    }));
  const fromMachines = machines.flatMap((machine): NeedsYouItem[] => {
    const badge = machineBadge(machine);
    return badge === "offline" || badge === "notResponding" ||
        badge === "signedOut" || badge === "needsAttention"
      ? [{
        kind: "machine",
        id: machine.id,
        title: machine.name,
        badge,
        at: machine.lastHeartbeatAt,
      }]
      : [];
  });
  return [...fromTasks, ...fromMachines];
}

export function longestOffline(
  machines: readonly MachineNode[],
): MachineNode | null {
  const offline = machines.filter((machine) => machine.state === "offline");
  if (offline.length === 0) return null;
  return [...offline].sort((left, right) =>
    (left.lastHeartbeatAt ?? "").localeCompare(right.lastHeartbeatAt ?? "")
  )[0];
}

export function utcDayStart(time: number): number {
  return Math.floor(time / DAY_MS) * DAY_MS;
}

export function weekWindow(now: number): { from: string; to: string } {
  const end = utcDayStart(now) + DAY_MS;
  return {
    from: new Date(end - WEEK_DAYS * DAY_MS).toISOString(),
    to: new Date(end).toISOString(),
  };
}

export function weekDays(
  now: number,
  created: readonly Pick<OverviewTask, "createdAt">[],
  merged: Pick<MetricSeries, "points"> | null,
): WeekDay[] {
  const end = utcDayStart(now) + DAY_MS;
  const starts = Array.from(
    { length: WEEK_DAYS },
    (_, index) => end - (WEEK_DAYS - index) * DAY_MS,
  );
  const released = new Map<number, number | null>();
  for (const point of merged?.points ?? []) {
    const day = utcDayStart(Date.parse(point.at));
    const value = point.value ??
      (point.unknownReason === "no_records" ? 0 : null);
    const before = released.get(day);
    released.set(
      day,
      before === undefined
        ? value
        : before === null || value === null
        ? null
        : before + value,
    );
  }
  return starts.map((start) => ({
    at: new Date(start).toISOString(),
    started: created.filter((task) => {
      const at = Date.parse(task.createdAt);
      return at >= start && at < start + DAY_MS;
    }).length,
    released: merged === null
      ? null
      : released.has(start)
      ? released.get(start) ?? null
      : 0,
  }));
}

export function releasedThisWeek(days: readonly WeekDay[]): number | null {
  let total = 0;
  for (const day of days) {
    if (day.released === null) return null;
    total += day.released;
  }
  return total;
}

export function startedThisWeek(days: readonly WeekDay[]): number {
  return days.reduce((sum, day) => sum + day.started, 0);
}
