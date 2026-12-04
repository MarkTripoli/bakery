import type { TreeRoute, TreeSeat } from "./workflow-tree.ts";
import { stepName } from "./workflow-state.ts";

export type Say = (
  key: never,
  values?: Record<string, string | number>,
) => string;

export type AgentName = (agentVersionId: string) => string | undefined;

export type TeamSeatRow = {
  readonly id: string;
  readonly seat: string;
  readonly filledBy: string;
  readonly handsTo: string;
  readonly entry: boolean;
};

export type TeamExitRow = {
  readonly exit: string;
  readonly reachedFrom: string;
};

const say = (
  translate: Say,
  key: string,
  values?: Record<string, string | number>,
) => translate(key as never, values);

export function seatName(seat: TreeSeat, translate: Say): string {
  return seat.step.name ??
    (seat.id === "" ? stepName(seat.step, translate as never) : seat.id);
}

function targetName(route: TreeRoute, target: string, translate: Say): string {
  const seat = route.seats.find((one) => one.id === target);
  return seat === undefined ? target : seatName(seat, translate);
}

export function teamTitle(route: TreeRoute, translate: Say): string {
  return route.name === null
    ? say(translate, "library.editor.group.team")
    : say(translate, "library.editor.team.title", { name: route.name });
}

export function escalationName(
  route: TreeRoute,
  translate: Say,
): string | null {
  return route.escalation === null
    ? null
    : targetName(route, route.escalation, translate);
}

export function holdsSeatRunsCannotStart(route: TreeRoute): boolean {
  return route.seats.some((seat) =>
    seat.workflow !== undefined || seat.step.uses !== "agent.freeform"
  );
}

export function teamSubtitle(
  route: TreeRoute,
  translate: Say,
): string | undefined {
  if (route.maxHops === null) return undefined;
  const person = escalationName(route, translate);
  return person === null
    ? say(translate, "library.editor.team.limitOnly", { max: route.maxHops })
    : say(translate, "library.editor.team.limit", {
      max: route.maxHops,
      person,
    });
}

export function filledBy(
  seat: TreeSeat,
  translate: Say,
  agentName?: AgentName,
): string {
  const step = seat.step;
  if (seat.workflow !== undefined) {
    return say(translate, "library.editor.team.filled.workflow", {
      name: seat.workflow,
    });
  }
  if (step.uses === "human.approval") {
    return say(translate, "library.editor.team.filled.person", {
      name: step.role ?? seatName(seat, translate),
    });
  }
  const agent =
    (step.agentVersionId === null
      ? undefined
      : agentName?.(step.agentVersionId)) ??
      step.role ??
      seatName(seat, translate);
  return say(translate, "library.editor.team.filled.agent", { name: agent });
}

export function handsToLine(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
): string {
  return seat.handsTo.length === 0
    ? say(translate, "library.editor.team.handsToNone")
    : say(translate, "library.editor.team.handsTo", {
      seats: seat.handsTo.map((target) => targetName(route, target, translate))
        .join(", "),
    });
}

export function exitsLine(
  route: TreeRoute,
  translate: Say,
): string | undefined {
  return route.exits.length === 0
    ? undefined
    : say(translate, "library.editor.team.exits", {
      exits: route.exits.join(", "),
    });
}

export function teamSeatRows(
  route: TreeRoute,
  translate: Say,
  agentName?: AgentName,
): readonly TeamSeatRow[] {
  return route.seats.map((seat) => ({
    id: seat.id,
    seat: seatName(seat, translate),
    filledBy: filledBy(seat, translate, agentName),
    handsTo: seat.handsTo.length === 0
      ? say(translate, "library.editor.team.handsToNone")
      : seat.handsTo.map((target) => targetName(route, target, translate))
        .join(", "),
    entry: seat.id === route.entry,
  }));
}

export function teamExitRows(
  route: TreeRoute,
  translate: Say,
): readonly TeamExitRow[] {
  return route.exits.map((exit) => {
    const from = route.seats.filter((seat) => seat.handsTo.includes(exit));
    return {
      exit,
      reachedFrom: from.length === 0
        ? say(translate, "library.editor.team.panel.noSeat")
        : from.map((seat) => seatName(seat, translate)).join(", "),
    };
  });
}

export function teamLimitLines(
  route: TreeRoute,
  translate: Say,
): readonly string[] {
  const person = escalationName(route, translate);
  const then = person === null
    ? say(translate, "library.editor.team.panel.thenStop")
    : say(translate, "library.editor.team.panel.thenPerson", { person });
  return [
    ...(route.maxHops === null ? [] : [
      say(translate, "library.editor.team.limitOnly", { max: route.maxHops }),
    ]),
    ...(route.maxPingPong === null ? [] : [
      say(translate, "library.editor.team.panel.pingPong", {
        max: route.maxPingPong,
      }),
    ]),
    then,
  ];
}
