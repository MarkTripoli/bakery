import { COUNTER_MESSAGES } from "./team-limits.ts";
import {
  AGENT_SEAT_ACTION,
  PERSON_SEAT_ACTION,
  readSeatCall,
  type SeatCall,
} from "./seat-call.ts";
import type {
  TreeCounterLimit,
  TreeGate,
  TreeRoute,
  TreeSeat,
} from "./workflow-tree.ts";
import { ACTION_TITLES, stepName } from "./workflow-state.ts";
import { formatList, type SupportedLocale } from "@bakery/i18n";

export type Say = (
  key: never,
  values?: Record<string, string | number>,
) => string;

export type AgentName = (agentVersionId: string) => string | undefined;

export type WorkflowOf = (
  versionId: string,
) => { readonly name: string; readonly revision: number } | undefined;

export type SeatSeed = {
  readonly kind: "agent" | "person" | "workflow";
  readonly agentVersionId: string | null;
  readonly role: string;
  readonly call: SeatCall | null;
};

export type TeamSeatRow = {
  readonly id: string;
  readonly seed: SeatSeed;
  readonly seat: string;
  readonly filledBy: string;
  readonly handsTo: string;
  readonly onlyAfter: string;
  readonly capacity: string | undefined;
  readonly waits: string | undefined;
  readonly entry: boolean;
};

export type TeamExitRow = {
  readonly exit: string;
  readonly reachedFrom: string;
  readonly onlyAfter: string;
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

function gateOf(route: TreeRoute, target: string): TreeGate | undefined {
  return route.gates.find((gate) => gate.to === target);
}

export function seatNames(
  route: TreeRoute,
  seats: readonly string[],
  translate: Say,
  locale: SupportedLocale,
): string {
  return formatList(
    seats.map((seat) => targetName(route, seat, translate)),
    locale,
    { type: "conjunction" },
  );
}

function gateSeats(
  route: TreeRoute,
  gate: TreeGate,
  translate: Say,
  locale: SupportedLocale,
): string {
  return seatNames(route, gate.after, translate, locale);
}

export function onlyAfter(
  route: TreeRoute,
  target: string,
  translate: Say,
  locale: SupportedLocale,
): string | undefined {
  const gate = gateOf(route, target);
  return gate === undefined ? undefined : say(
    translate,
    "library.editor.team.onlyAfter",
    { seats: gateSeats(route, gate, translate, locale) },
  );
}

export function capacityLine(
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  return seat.capacity === undefined ? undefined : say(
    translate,
    "library.editor.team.capacityLine",
    { max: seat.capacity },
  );
}

export function capacityInline(
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  return seat.capacity === undefined ? undefined : say(
    translate,
    "library.editor.team.capacityInline",
    { max: seat.capacity },
  );
}

export function counterAmount(
  counter: TreeCounterLimit["counter"],
  max: number,
  translate: Say,
): string {
  return say(translate, COUNTER_MESSAGES[counter].amount, { max });
}

function seatWaits(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
  key: "library.editor.team.waitsLine" | "library.editor.team.waitsInline",
): readonly string[] {
  return route.counterLimits.filter((limit) => limit.seats.includes(seat.id))
    .map((limit) =>
      say(translate, key, {
        amount: counterAmount(limit.counter, limit.max, translate),
      })
    );
}

export function seatLimitInline(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  const capacity = capacityInline(seat, translate);
  const parts = [
    ...(capacity === undefined ? [] : [capacity]),
    ...seatWaits(route, seat, translate, "library.editor.team.waitsInline"),
  ];
  return parts.length === 0 ? undefined : parts.join(" · ");
}

function seatWaitsAfterCapacity(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  const waits = seatWaits(
    route,
    seat,
    translate,
    "library.editor.team.waitsInline",
  );
  return waits.length === 0 ? undefined : waits.join(" · ");
}

export function seatWaitsLine(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  const [first] = seatWaits(
    route,
    seat,
    translate,
    "library.editor.team.waitsLine",
  );
  const [, ...rest] = seatWaits(
    route,
    seat,
    translate,
    "library.editor.team.waitsInline",
  );
  return first === undefined ? undefined : [first, ...rest].join(" · ");
}

export function seatLimitLine(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  const capacity = capacityLine(seat, translate);
  if (capacity === undefined) return seatWaitsLine(route, seat, translate);
  return [
    capacity,
    ...seatWaits(route, seat, translate, "library.editor.team.waitsInline"),
  ].join(" · ");
}

export function seatGateLine(
  route: TreeRoute,
  seat: TreeSeat,
  translate: Say,
  locale: SupportedLocale,
): string | undefined {
  const gate = gateOf(route, seat.id);
  const limits = seatLimitLine(route, seat, translate);
  if (limits === undefined) {
    return gate === undefined ? undefined : say(
      translate,
      "library.editor.team.seatGated",
      { seats: gateSeats(route, gate, translate, locale) },
    );
  }
  const after = onlyAfter(route, seat.id, translate, locale);
  return after === undefined ? limits : `${limits} · ${after}`;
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

const RUNNABLE_SEATS: ReadonlySet<string> = new Set([
  AGENT_SEAT_ACTION,
  PERSON_SEAT_ACTION,
]);

export function holdsSeatRunsCannotStart(route: TreeRoute): boolean {
  return route.seats.some((seat) =>
    seat.workflow === undefined && !RUNNABLE_SEATS.has(seat.step.uses)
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
  workflowOf?: WorkflowOf,
): string {
  const step = seat.step;
  if (seat.workflow !== undefined) {
    const found = workflowOf?.(seat.workflow);
    return found === undefined
      ? say(translate, "library.editor.team.filled.workflow", {
        name: seat.workflow,
      })
      : say(translate, "library.editor.team.filled.workflowVersion", {
        name: found.name,
        number: found.revision,
      });
  }
  if (step.uses === PERSON_SEAT_ACTION) {
    return say(translate, "library.editor.team.filled.person", {
      name: step.role ?? seatName(seat, translate),
    });
  }
  if (step.uses !== AGENT_SEAT_ACTION) {
    const action = ACTION_TITLES[step.uses];
    return say(translate, "library.editor.team.filled.step", {
      name: action === undefined ? step.uses : say(translate, action),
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

export function cannotRunLine(
  seat: TreeSeat,
  translate: Say,
): string | undefined {
  return seat.workflow === undefined &&
      seat.step.uses !== PERSON_SEAT_ACTION &&
      seat.step.uses !== AGENT_SEAT_ACTION
    ? say(translate, "library.editor.team.filled.stepCannotRun")
    : undefined;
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
  locale: SupportedLocale,
): string | undefined {
  return route.exits.length === 0
    ? undefined
    : say(translate, "library.editor.team.exits", {
      exits: route.exits.map((exit) => {
        const after = onlyAfter(route, exit, translate, locale);
        return after === undefined ? exit : `${exit} (${after})`;
      }).join(", "),
    });
}

function seedOf(seat: TreeSeat): SeatSeed {
  return {
    kind: seat.workflow !== undefined
      ? "workflow"
      : seat.step.uses === PERSON_SEAT_ACTION
      ? "person"
      : "agent",
    agentVersionId: seat.step.agentVersionId,
    role: seat.step.role ?? "",
    call: seat.call === undefined ? null : readSeatCall(seat.call),
  };
}

export function teamSeatRows(
  route: TreeRoute,
  translate: Say,
  locale: SupportedLocale,
  agentName?: AgentName,
  workflowOf?: WorkflowOf,
): readonly TeamSeatRow[] {
  return route.seats.map((seat) => ({
    id: seat.id,
    seed: seedOf(seat),
    seat: seatName(seat, translate),
    filledBy: filledBy(seat, translate, agentName, workflowOf),
    handsTo: seat.handsTo.length === 0
      ? say(translate, "library.editor.team.handsToNone")
      : seat.handsTo.map((target) => targetName(route, target, translate))
        .join(", "),
    onlyAfter: gateCell(route, seat.id, translate, locale),
    capacity: capacityLine(seat, translate),
    waits: seat.capacity === undefined
      ? seatWaitsLine(route, seat, translate)
      : seatWaitsAfterCapacity(route, seat, translate),
    entry: seat.id === route.entry,
  }));
}

function gateCell(
  route: TreeRoute,
  target: string,
  translate: Say,
  locale: SupportedLocale,
): string {
  const gate = gateOf(route, target);
  return gate === undefined
    ? say(translate, "library.editor.team.panel.noGate")
    : gateSeats(route, gate, translate, locale);
}

export function teamExitRows(
  route: TreeRoute,
  translate: Say,
  locale: SupportedLocale,
): readonly TeamExitRow[] {
  return route.exits.map((exit) => {
    const from = route.seats.filter((seat) => seat.handsTo.includes(exit));
    return {
      exit,
      reachedFrom: from.length === 0
        ? say(translate, "library.editor.team.panel.noSeat")
        : from.map((seat) => seatName(seat, translate)).join(", "),
      onlyAfter: gateCell(route, exit, translate, locale),
    };
  });
}

export function teamLimitLines(
  route: TreeRoute,
  translate: Say,
  locale: SupportedLocale,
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
    ...(route.maxActiveItems === null ? [] : [
      say(translate, "library.editor.team.panel.runs", {
        max: route.maxActiveItems,
      }),
    ]),
    ...(route.maxSessions === null ? [] : [
      say(translate, "library.editor.team.panel.sessions", {
        max: route.maxSessions,
      }),
    ]),
    ...route.counterLimits.map((limit) =>
      say(translate, COUNTER_MESSAGES[limit.counter].panel, {
        seats: seatNames(route, limit.seats, translate, locale),
        places: formatList(
          limit.seats.map((seat) => targetName(route, seat, translate)),
          locale,
          { type: "disjunction" },
        ),
        count: limit.seats.length,
        max: limit.max,
      })
    ),
    ...(route.gates.length === 0 ? [] : [
      say(translate, "library.editor.team.panel.gateNote"),
    ]),
  ];
}
