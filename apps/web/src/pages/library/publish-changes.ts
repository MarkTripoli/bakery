import {
  formatList,
  type MessageKey,
  type SupportedLocale,
} from "@bakery/i18n";
import {
  isWorkflowCounterKey,
  WORKFLOW_COUNTER_KEYS,
  type WorkflowCounterKey,
} from "@bakery/contracts/workflow-compiler/counters";
import { WORKFLOW_COMPILER_LIMITS } from "@bakery/contracts/workflow-compiler/limits";
import { canonicalJson } from "../projects/repository-state.ts";
import { ACTION_TITLES } from "./workflow-state.ts";
import { COUNTER_MESSAGES } from "./team-limits.ts";
import { type BlockKind, blockKindOf, planGateOf } from "./workflow-tree.ts";

export type LimitChange = {
  readonly name: string;
  readonly unit: "tries" | "items";
  readonly max: number;
  readonly was: number;
};

export type PublishChanges = {
  readonly teams: readonly string[];
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly limits: readonly LimitChange[];
  readonly reordered: boolean;
  readonly grouped: boolean;
  readonly settings: boolean;
  readonly other: boolean;
  readonly differs: boolean;
};

type Held = Record<string, unknown>;

const BLOCK_WORDS: Readonly<
  Record<Exclude<BlockKind, "approval" | "sequence">, MessageKey>
> = {
  if: "library.editor.group.if",
  fix: "library.editor.group.fixUntilPasses",
  repeat: "library.editor.group.repeat",
  together: "library.editor.group.together",
  each: "library.editor.group.each",
  call: "library.editor.group.call",
  wait: "library.editor.group.wait",
  team: "library.editor.group.team",
};

const NODE_MARKS = [
  "uses",
  "steps",
  "kind",
  "repeat",
  "parallel",
  "forEach",
  "branch",
  "wait",
  "call",
  "when",
  "then",
  "route",
];

const STOP = "workflow.stop";

function isObject(value: unknown): value is Held {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is Held & { id: string } {
  return isObject(value) && typeof value.id === "string" &&
    NODE_MARKS.some((mark) => value[mark] !== undefined);
}

function isWrapper(node: Held): boolean {
  return node.uses === undefined && planGateOf(node) === undefined &&
    blockKindOf(node) === "sequence";
}

type Card = {
  readonly path: string;
  readonly drawnPath: string;
  readonly parent: string;
  readonly node: Held;
  own: unknown;
  readonly end: boolean;
};

type Read = {
  readonly cards: Card[];
  readonly wrappers: string[];
  readonly rest: string;
  readonly whole: string;
};

function read(definition: unknown): Read {
  const spec = isObject(definition) ? definition : {};
  const { steps, ...rest } = spec;
  const top = Array.isArray(steps) ? steps : [];
  const cards: Card[] = [];
  const wrappers: string[] = [];
  const seen = new Map<string, number>();
  const unique = (path: string) => {
    const count = seen.get(path) ?? 0;
    seen.set(path, count + 1);
    return count === 0 ? path : `${path}#${count}`;
  };
  const walk = (value: unknown, path: string, drawn: string): unknown => {
    if (Array.isArray(value)) {
      return value.map((item) => walk(item, path, drawn));
    }
    if (!isObject(value)) return value;
    if (!isNode(value)) {
      return Object.fromEntries(
        Object.entries(value).map((
          [key, held],
        ) => [key, walk(held, path, drawn)]),
      );
    }
    const full = unique(`${path}/${value.id}`);
    const inside = (parent: string) =>
      Object.fromEntries(
        Object.entries(value).map((
          [key, held],
        ) => [key, key === "id" ? held : walk(held, full, parent)]),
      );
    if (isWrapper(value)) {
      const { steps: held, ...own } = value;
      wrappers.push(canonicalJson([full, own]));
      walk(held, full, drawn);
      return { ref: value.id };
    }
    if (value.route !== undefined) {
      cards.push({
        path: full,
        drawnPath: `${drawn}/${value.id}`,
        parent: drawn,
        node: value,
        own: value,
        end: false,
      });
      return { ref: value.id };
    }
    const card: Card = {
      path: full,
      drawnPath: `${drawn}/${value.id}`,
      parent: drawn,
      node: value,
      own: undefined,
      end: value.uses === STOP && value === top.at(-1),
    };
    cards.push(card);
    card.own = planGateOf(value) === undefined ? inside(card.drawnPath) : value;
    return { ref: value.id };
  };
  walk(top, "", "");
  return {
    cards,
    wrappers,
    rest: canonicalJson(rest),
    whole: canonicalJson(spec),
  };
}

function pair(before: readonly Card[], after: readonly Card[]) {
  const matched = new Map<Card, Card>();
  const free = new Set(before);
  for (const key of ["path", "drawnPath"] as const) {
    for (const card of after) {
      if (matched.has(card)) continue;
      const earlier = [...free].find((one) => one[key] === card[key]);
      if (earlier === undefined) continue;
      matched.set(card, earlier);
      free.delete(earlier);
    }
  }
  return { matched, removed: [...free] };
}

function limitOf(card: Card): number | null {
  for (const block of ["repeat", "forEach"] as const) {
    const held = card.node[block];
    if (isObject(held) && typeof held.max === "number") return held.max;
  }
  return typeof card.node.max === "number" ? card.node.max : null;
}

function withoutLimit(card: Card): string {
  const strip = (held: unknown): unknown =>
    isObject(held)
      ? Object.fromEntries(
        Object.entries(held).filter(([key]) => key !== "max"),
      )
      : held;
  const own = card.own as Held;
  return canonicalJson(strip({
    ...own,
    ...(own.repeat === undefined ? {} : { repeat: strip(own.repeat) }),
    ...(own.forEach === undefined ? {} : { forEach: strip(own.forEach) }),
  }));
}

export function blockLabelOf(node: unknown): MessageKey | undefined {
  const block = blockKindOf(node);
  if (block === null) return undefined;
  if (block === "sequence") return "library.editor.group.steps";
  if (block === "approval") return "library.workflow.action.humanApproval";
  return BLOCK_WORDS[block];
}

type CounterWait = {
  readonly max: number;
  readonly seats: readonly string[];
};

type Route = {
  readonly maxHops: unknown;
  readonly maxPingPong: unknown;
  readonly maxActiveItems: number | undefined;
  readonly maxSessions: number | undefined;
  readonly counters: ReadonlyMap<WorkflowCounterKey, CounterWait>;
  readonly gates: ReadonlyMap<string, readonly string[]>;
  readonly capacities: ReadonlyMap<string, number>;
  readonly exits: readonly string[];
  readonly entry: string;
  readonly escalation: string;
  readonly seats: readonly Held[];
  readonly rest: string;
};

function routeOf(node: Held): Route {
  const route = isObject(node.route) ? node.route : {};
  const entry = typeof route.entry === "string" ? route.entry : "";
  const {
    maxHops,
    maxPingPong = WORKFLOW_COMPILER_LIMITS.routePingPong,
    exits,
    entry: _entry,
    escalation,
    gates,
    maxActiveItems,
    maxSessions,
    counterLimits,
    ...rest
  } = route;
  const { route: _route, ...outside } = node;
  const seats = Array.isArray(route.seats) ? route.seats.filter(isObject) : [];
  return {
    maxHops,
    maxPingPong,
    maxActiveItems: typeof maxActiveItems === "number"
      ? maxActiveItems
      : undefined,
    maxSessions: typeof maxSessions === "number" ? maxSessions : undefined,
    counters: countersOf(counterLimits),
    capacities: new Map(
      seats.flatMap((seat) =>
        typeof seat.id === "string" && typeof seat.capacity === "number"
          ? [[seat.id, seat.capacity] as const]
          : []
      ),
    ),
    gates: new Map(
      (Array.isArray(gates) ? gates : []).filter(isObject).flatMap((gate) =>
        typeof gate.to === "string" && Array.isArray(gate.after)
          ? [
            [
              gate.to,
              gate.after.filter((one): one is string =>
                typeof one === "string"
              ),
            ] as const,
          ]
          : []
      ),
    ),
    exits: Array.isArray(exits)
      ? exits.filter((one) => typeof one === "string")
      : [],
    entry,
    escalation: typeof escalation === "string" ? escalation : entry,
    seats,
    rest: canonicalJson([
      {
        ...rest,
        seats: seats.map(({ capacity: _capacity, ...seat }) => seat),
      },
      outside,
    ]),
  };
}

function countersOf(
  held: unknown,
): ReadonlyMap<WorkflowCounterKey, CounterWait> {
  return new Map(
    (Array.isArray(held) ? held : []).filter(isObject).flatMap((limit) =>
      typeof limit.counter === "string" &&
        isWorkflowCounterKey(limit.counter) &&
        typeof limit.max === "number" && Array.isArray(limit.seats)
        ? [
          [
            limit.counter,
            {
              max: limit.max,
              seats: limit.seats.filter((one): one is string =>
                typeof one === "string"
              ),
            },
          ] as const,
        ]
        : []
    ),
  );
}

type Translate = (
  key: MessageKey,
  values?: Record<string, string | number>,
) => string;

const TEAM_LIMITS = [
  {
    field: "maxActiveItems",
    set: "library.editor.publish.teamRuns",
    removed: "library.editor.publish.teamNoRuns",
  },
  {
    field: "maxSessions",
    set: "library.editor.publish.teamSessions",
    removed: "library.editor.publish.teamNoSessions",
  },
] as const;

function teamLimitChanges(
  team: string,
  now: Route,
  was: Route,
  translate: Translate,
): readonly string[] {
  return TEAM_LIMITS.flatMap(({ field, set, removed }) => {
    const max = now[field];
    const before = was[field];
    if (max === before) return [];
    const held = before === undefined
      ? translate("library.editor.team.noLimit")
      : translate("library.editor.team.atMost", { max: before });
    return [
      max === undefined
        ? translate(removed, { name: team, was: held })
        : translate(set, { name: team, max, was: held }),
    ];
  });
}

function counterChanges(
  team: string,
  now: Route,
  was: Route,
  translate: Translate,
  locale: SupportedLocale,
): readonly string[] {
  return WORKFLOW_COUNTER_KEYS.flatMap((counter) => {
    const next = now.counters.get(counter);
    const held = was.counters.get(counter);
    if (canonicalJson(next ?? null) === canonicalJson(held ?? null)) return [];
    const messages = COUNTER_MESSAGES[counter];
    const names = (route: Route, wait: CounterWait) =>
      formatList(
        wait.seats.map((seat) => seatNameOf(route, seat)),
        locale,
        { type: "conjunction" },
      );
    const amount = (wait: CounterWait) =>
      translate(messages.amount, { max: wait.max });
    const before = (): string => {
      if (held === undefined) return translate("library.editor.team.noWait");
      return next !== undefined && next.seats.join() === held.seats.join()
        ? translate("library.editor.team.waitAt", { amount: amount(held) })
        : translate("library.editor.team.seatsWaitAt", {
          seats: names(was, held),
          count: held.seats.length,
          amount: amount(held),
        });
    };
    return [
      next === undefined
        ? translate("library.editor.publish.teamNoCounter", {
          name: team,
          counter: translate(messages.name),
          was: before(),
        })
        : translate("library.editor.publish.teamCounter", {
          name: team,
          seats: names(now, next),
          count: next.seats.length,
          amount: amount(next),
          was: before(),
        }),
    ];
  });
}

function gatedTargets(now: Route, was: Route): readonly string[] {
  return [...new Set([...now.gates.keys(), ...was.gates.keys()])].filter(
    (target) =>
      (now.gates.get(target) ?? []).join() !==
        (was.gates.get(target) ?? []).join(),
  );
}

function capacityChangedSeats(now: Route, was: Route): readonly string[] {
  return [...new Set([...now.capacities.keys(), ...was.capacities.keys()])]
    .filter((id) => now.capacities.get(id) !== was.capacities.get(id));
}

function seatNameOf(route: Route, id: string): string {
  const seat = route.seats.find((one) => one.id === id);
  return seat !== undefined && typeof seat.name === "string" &&
      seat.name !== ""
    ? seat.name
    : id;
}

export function publishChanges(
  before: unknown,
  after: unknown,
  translate: (
    key: MessageKey,
    values?: Record<string, string | number>,
  ) => string,
  locale: SupportedLocale,
): PublishChanges {
  const held = read(before);
  const next = read(after);
  const actionName = (uses: string): string => {
    const key = ACTION_TITLES[uses];
    return key === undefined ? uses : translate(key);
  };
  const name = (card: Card): string => {
    const node = planGateOf(card.node) ?? card.node;
    if (typeof node.name === "string" && node.name !== "") return node.name;
    if (card.end) return translate("library.editor.pathEnd");
    if (typeof node.uses === "string") return actionName(node.uses);
    const label = blockLabelOf(card.node);
    return label === undefined ? String(card.node.id) : translate(label);
  };
  const { matched, removed } = pair(held.cards, next.cards);
  const changed: string[] = [];
  const limits: LimitChange[] = [];
  const teams: string[] = [];
  const anyOf = (exits: readonly string[]) =>
    formatList(exits, locale, { type: "disjunction" });
  for (const [card, earlier] of matched) {
    if (canonicalJson(card.own) === canonicalJson(earlier.own)) continue;
    if (card.node.route !== undefined && earlier.node.route !== undefined) {
      const now = routeOf(card.node);
      const was = routeOf(earlier.node);
      const team = name(card);
      if (typeof now.maxHops === "number" && now.maxHops !== was.maxHops) {
        teams.push(translate("library.editor.publish.teamHops", {
          name: team,
          max: now.maxHops,
          was: String(was.maxHops ?? ""),
        }));
      }
      if (
        typeof now.maxPingPong === "number" &&
        now.maxPingPong !== was.maxPingPong
      ) {
        teams.push(translate("library.editor.publish.teamPingPong", {
          name: team,
          max: now.maxPingPong,
          was: String(was.maxPingPong),
        }));
      }
      if (now.exits.join() !== was.exits.join()) {
        teams.push(translate("library.editor.publish.teamExits", {
          name: team,
          exits: anyOf(now.exits),
          was: anyOf(was.exits),
        }));
      }
      for (const target of gatedTargets(now, was)) {
        const seat = now.seats.some((one) => one.id === target) ||
          was.seats.some((one) => one.id === target);
        const phrase = (route: Route) => {
          const after = route.gates.get(target);
          return after === undefined
            ? translate("library.editor.team.anyTime")
            : translate("library.editor.team.onlyAfter", {
              seats: formatList(
                after.map((one) => seatNameOf(route, one)),
                locale,
                { type: "conjunction" },
              ),
            });
        };
        teams.push(translate(
          seat
            ? "library.editor.publish.teamSeatGate"
            : "library.editor.publish.teamExitGate",
          {
            name: team,
            to: seat
              ? seatNameOf(
                now.seats.some((one) => one.id === target) ? now : was,
                target,
              )
              : target,
            now: phrase(now),
            was: phrase(was),
          },
        ));
      }
      for (const id of capacityChangedSeats(now, was)) {
        const max = now.capacities.get(id);
        const before = was.capacities.get(id);
        const phrase = (value: number | undefined) =>
          value === undefined
            ? translate("library.editor.team.noLimit")
            : translate("library.editor.team.capacityInline", { max: value });
        const present = now.seats.some((one) => one.id === id) ? now : was;
        teams.push(
          max === undefined
            ? translate("library.editor.publish.teamSeatNoCapacity", {
              name: team,
              seat: seatNameOf(present, id),
              was: phrase(before),
            })
            : translate("library.editor.publish.teamSeatCapacity", {
              name: team,
              seat: seatNameOf(present, id),
              max,
              was: phrase(before),
            }),
        );
      }
      teams.push(
        ...teamLimitChanges(team, now, was, translate),
        ...counterChanges(team, now, was, translate, locale),
      );
      if (now.entry !== was.entry) {
        teams.push(translate("library.editor.publish.teamEntry", {
          name: team,
          seat: seatNameOf(now, now.entry),
          was: seatNameOf(was, was.entry),
        }));
      }
      if (now.escalation !== was.escalation) {
        teams.push(translate("library.editor.publish.teamEscalation", {
          name: team,
          seat: seatNameOf(now, now.escalation),
          was: seatNameOf(was, was.escalation),
        }));
      }
      if (now.rest !== was.rest) changed.push(team);
      continue;
    }
    const max = limitOf(card);
    const was = limitOf(earlier);
    if (max !== null && was !== null && max !== was) {
      limits.push({
        name: name(card),
        unit: blockKindOf(card.node) === "each" ? "items" : "tries",
        max,
        was,
      });
      if (withoutLimit(card) === withoutLimit(earlier)) continue;
    }
    changed.push(name(card));
  }
  const kept = next.cards.filter((card) => matched.has(card));
  const reordered = kept.some((card, index) =>
    kept.slice(index + 1).some((later) =>
      later.parent === card.parent &&
      held.cards.indexOf(matched.get(later)!) <
        held.cards.indexOf(matched.get(card)!)
    )
  );
  const added = next.cards.filter((card) => !matched.has(card)).map((card) => {
    if (card.node.route === undefined) return name(card);
    const route = routeOf(card.node);
    return translate("library.editor.publish.teamSeats", {
      name: name(card),
      seats: route.seats.map((seat) =>
        seatNameOf(route, typeof seat.id === "string" ? seat.id : "")
      ).join(", "),
    });
  });
  const grouped = [...held.wrappers].sort().join() !==
    [...next.wrappers].sort().join();
  const first = before === null || before === undefined;
  const settings = !first && held.rest !== next.rest;
  const differs = first || held.whole !== next.whole;
  const listed = added.length + changed.length + removed.length +
          limits.length + teams.length > 0 || reordered || grouped || settings;
  return {
    teams,
    added,
    changed,
    removed: removed.map(name),
    limits,
    reordered,
    grouped: !first && grouped,
    settings,
    other: differs && !first && !listed,
    differs,
  };
}
