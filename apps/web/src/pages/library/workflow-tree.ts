import {
  isWorkflowCounterKey,
  type WorkflowCounterKey,
} from "@bakery/contracts/workflow-compiler/counters";
import { WORKFLOW_COMPILER_LIMITS } from "@bakery/contracts/workflow-compiler/limits";
import { APPROVAL_ACTION, approvalOfNode } from "./approval-step.ts";
import { NOTIFY_ACTION, notifyOfNode } from "./notify-step.ts";
import { TASK_ACTION, taskOfNode } from "./task-step.ts";
import {
  START_WORKFLOW_ACTION,
  startWorkflowOfNode,
} from "./start-workflow-step.ts";
import { actionOfNode, isActionStep } from "./action-step.ts";
import { ACTION_TITLES, PICKER_STEPS } from "./workflow-state.ts";

/**
 * A step the editor could not read or does not know. The owner's spec says a
 * node is never dropped (section 8), so it is drawn as a card that needs setup
 * rather than left out: dropping it would hide a step a run would still take.
 */
export type StepProblem = "unknown" | "unreadable";

/** One card in the drawing: a step type, and the step it came from. */
export type TreeStep = {
  readonly kind: "step";
  /** The step's id in the definition, which is how a problem points at it. */
  readonly id: string;
  /** The action it runs, e.g. `task.brief`; empty when the step is unreadable. */
  readonly uses: string;
  readonly agentVersionId: string | null;
  /** Why the card needs setup, when the step could not be drawn as an action. */
  readonly problem?: StepProblem;
  /** What the definition states in code, shown on the card (`Written in code as`). */
  readonly code?: string;
  /**
   * Bakery knows the step but slice 1 can only change it in code: a type the
   * "Add a step" list does not offer, or a setting the panel cannot show.
   */
  readonly codeOnly?: boolean;
  readonly name?: string;
  readonly description?: string;
  readonly role?: string;
  readonly end?: true;
};

export type TreeLoop = {
  readonly min: number | null;
  readonly max: number;
  readonly allow: number | null;
  readonly fix: boolean;
  readonly path: readonly (string | number)[];
};

/** A group the editor draws but does not let anyone change in slice 1. */
export type TreeGroup = {
  readonly kind: "group";
  /** A stable id for the group, so selecting it opens its panel. */
  readonly id: string;
  readonly label: GroupLabel;
  readonly max?: number;
  readonly loop?: TreeLoop;
  readonly named?: string;
  readonly perPhase?: true;
  /** The nodes inside it, drawn under the label. */
  readonly children: readonly TreeNode[];
  readonly lanes?: readonly (readonly TreeNode[])[];
  readonly route?: TreeRoute;
  /** How the definition states it, so the page can say it is code-only. */
  readonly editedInCode: true;
};

export type GroupLabel =
  | "yes"
  | "otherwise"
  | "together"
  | "repeat"
  | "fix"
  | "each"
  | "call"
  | "wait"
  | "team";

export type TreeSeat = {
  readonly id: string;
  readonly step: TreeStep;
  readonly handsTo: readonly string[];
  readonly capacity?: number;
  readonly workflow?: string;
  readonly call?: Readonly<Record<string, unknown>>;
};

export type TreeGate = {
  readonly to: string;
  readonly after: readonly string[];
};

export type TreeCounterLimit = {
  readonly counter: WorkflowCounterKey;
  readonly max: number;
  readonly seats: readonly string[];
};

export type TreeRoute = {
  readonly path: readonly (string | number)[];
  readonly name: string | null;
  readonly entry: string;
  readonly escalation: string | null;
  readonly maxHops: number | null;
  readonly maxPingPong: number | null;
  readonly maxActiveItems: number | null;
  readonly maxSessions: number | null;
  readonly counterLimits: readonly TreeCounterLimit[];
  readonly gates: readonly TreeGate[];
  readonly exits: readonly string[];
  readonly seats: readonly TreeSeat[];
};

export type TreeNode = TreeStep | TreeGroup;

export type Tree = {
  /** The nodes after "How it starts". */
  readonly nodes: readonly TreeNode[];
  /** How many steps the drawing holds, at any depth. */
  readonly stepCount: number;
  /** Whether the definition is a straight line slice 1 can edit end to end. */
  readonly straightLine: boolean;
  /**
   * The definition's `steps` is missing or is not a list. There is nowhere to
   * put a card, so the page shows a notice in place of the diagram.
   */
  readonly unreadable: boolean;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const text = (value: unknown): string => typeof value === "string" ? value : "";

export function withKind(
  node: Record<string, unknown>,
): Record<string, unknown> {
  if (text(node.kind) !== "" || typeof node.uses === "string") return node;
  if (node.branch !== undefined) {
    const branch = record(node.branch);
    return {
      ...node,
      kind: "branch",
      when: branch.when,
      then: branch.then,
      else: branch.else,
    };
  }
  if (node.repeat !== undefined) {
    const repeat = record(node.repeat);
    return {
      ...node,
      kind: "repeat",
      min: repeat.min,
      max: repeat.max,
      allow: repeat.allow,
      seed: repeat.seed,
      steps: repeat.steps,
    };
  }
  if (node.parallel !== undefined) {
    const parallel = record(node.parallel);
    return {
      ...node,
      kind: "parallel",
      lanes: parallel.branches ?? parallel.lanes,
    };
  }
  if (node.forEach !== undefined) {
    const each = record(node.forEach);
    return {
      ...node,
      kind: "forEach",
      max: each.max,
      items: each.items,
      as: each.as,
      steps: each.steps,
    };
  }
  if (node.route !== undefined) {
    const route = record(node.route);
    return {
      ...node,
      kind: "route",
      entry: route.entry,
      escalation: route.escalation,
      maxHops: route.maxHops,
      maxPingPong: route.maxPingPong,
      maxActiveItems: route.maxActiveItems,
      maxSessions: route.maxSessions,
      counterLimits: route.counterLimits,
      gates: route.gates,
      exits: route.exits,
      seats: route.seats,
    };
  }
  if (node.call !== undefined) return { ...node, kind: "call" };
  if (node.wait !== undefined) return { ...node, kind: "wait" };
  if (Array.isArray(node.steps)) return { ...node, kind: "sequence" };
  return node;
}

function presentation(
  node: Record<string, unknown>,
): Pick<TreeStep, "name" | "description" | "role"> {
  const name = text(node.name);
  const description = text(node.description);
  const role = text(node.role);
  return {
    ...(name === "" ? {} : { name }),
    ...(description === "" ? {} : { description }),
    ...(role === "" ? {} : { role }),
  };
}

const PLAN_GATE = '$input.gates == "plan"';
const SINGLE_STOP_CHECKS: readonly RegExp[] = [
  /^\$step\.[a-z_]+\.outcome != "completed"$/,
  /^\$step\.[a-z_]+\.fix\.currentCandidate\.decision != "proceed"$/,
  /^\$step\.[a-z_]+\.outputs\.[a-z_]+\.facts\.phaseCount > 1$/,
  /^\$input\.gates == "none" && \$step\.[a-z_]+\.outputs\.review\.facts\.status == "changes"$/,
  /^\$step\.verification_fix\.currentCandidate\.status == "changes"$/,
];

const PHASE_COUNT_OFFER =
  /^\$step\.[a-z_]+\.outputs\.[a-z_]+\.facts\.phaseCount > 1$/;

function singleCheckStop(
  node: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const when = typeof node.when === "string" ? node.when.trim() : "";
  if (!SINGLE_STOP_CHECKS.some((check) => check.test(when))) return undefined;
  const only = onlyThenStep(node) ?? stopAfterKeepingTheWork(node);
  if (only?.uses === "workflow.stop") return only;
  return only?.uses === "human.approval" && PHASE_COUNT_OFFER.test(when)
    ? only
    : undefined;
}

function stopAfterKeepingTheWork(
  node: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const then = Array.isArray(node.then) ? node.then : [];
  const other = Array.isArray(node.else) ? node.else : [];
  if (then.length !== 2 || other.length !== 0) return undefined;
  return record(then[0]).uses === "delivery.push_run_branch"
    ? record(then[1])
    : undefined;
}

function onlyThenStep(
  node: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const then = Array.isArray(node.then) ? node.then : [];
  const other = Array.isArray(node.else) ? node.else : [];
  return then.length === 1 && other.length === 0 ? record(then[0]) : undefined;
}

function planGateApproval(
  node: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (typeof node.when !== "string" || node.when.trim() !== PLAN_GATE) {
    return undefined;
  }
  const only = onlyThenStep(node);
  return only?.uses === "human.approval" ? only : undefined;
}

function revisablePlanGate(
  node: Record<string, unknown>,
): readonly unknown[] | undefined {
  if (typeof node.when !== "string" || node.when.trim() !== PLAN_GATE) {
    return undefined;
  }
  const then = Array.isArray(node.then) ? node.then : [];
  const other = Array.isArray(node.else) ? node.else : [];
  return then.length > 1 && other.length === 0 &&
      record(then[0]).uses === "human.approval"
    ? then
    : undefined;
}

/** Every action the shared registry knows, by the name a step runs it under. */
const KNOWN_ACTIONS: ReadonlySet<string> = new Set(Object.keys(ACTION_TITLES));

/** The types the "Add a step" list offers, which slice 1 can add and change. */
const ADDABLE_ACTIONS: ReadonlySet<string> = new Set(PICKER_STEPS);

/** The retry policy a step has when nobody authored one. */
const DEFAULT_RETRY = { maxAttempts: 1, backoffMs: 0, on: [] as unknown[] };

/**
 * Whether slice 1 can change this step in the panel: the "Add a step" list
 * offers its type, and it carries no setting the panel has nowhere to show.
 */
function isCodeOnly(node: Record<string, unknown>, uses: string): boolean {
  if (!KNOWN_ACTIONS.has(uses)) return false;
  if (!ADDABLE_ACTIONS.has(uses)) return true;
  if (uses === APPROVAL_ACTION && approvalOfNode(node) === null) return true;
  if (uses === NOTIFY_ACTION && notifyOfNode(node) === null) return true;
  if (uses === TASK_ACTION && taskOfNode(node) === null) return true;
  if (uses === START_WORKFLOW_ACTION && startWorkflowOfNode(node) === null) {
    return true;
  }
  if (isActionStep(uses) && actionOfNode(uses, node) === null) return true;
  if (node.if !== undefined) return true;
  if (node.retry !== undefined) {
    const retry = record(node.retry);
    const attempts = retry.maxAttempts ?? DEFAULT_RETRY.maxAttempts;
    const backoff = retry.backoffMs ?? DEFAULT_RETRY.backoffMs;
    const on = Array.isArray(retry.on) ? retry.on : [];
    if (
      attempts !== DEFAULT_RETRY.maxAttempts || backoff !== 0 || on.length > 0
    ) {
      return true;
    }
  }
  if (node.limits !== undefined) return true;
  // A step that says what it may read and write (#448) is changed in code: the
  // panel cannot show it, so a visual edit must never drop the key.
  if (node.sealed !== undefined || node.files !== undefined) return true;
  if (node.effectKey !== undefined) return true;
  if (Array.isArray(node.checks) && node.checks.length > 0) return true;
  return Array.isArray(node.needs) && node.needs.length > 0;
}

/** The actions a repeat must run to be named "Fix until it passes" (#62). */
const FIX_ACTION = "harness.repair";
const REVIEW_ACTION = "review.independent";
const PROJECTION_ACTION = "delivery.candidate_evidence";
const REVIEWER_ROLE = "reviewer";

export type BlockKind =
  | "approval"
  | "if"
  | "fix"
  | "repeat"
  | "together"
  | "each"
  | "call"
  | "wait"
  | "team"
  | "sequence";

export function planGateOf(
  raw: unknown,
): Record<string, unknown> | undefined {
  const node = withKind(record(raw));
  return text(node.kind) === "branch" ? planGateApproval(node) : undefined;
}

export function blockKindOf(raw: unknown): BlockKind | null {
  const node = withKind(record(raw));
  const kind = text(node.kind);
  if (kind === "branch") {
    return planGateApproval(node) === undefined ? "if" : "approval";
  }
  if (kind === "repeat") {
    return fixLimitOf(node) === undefined ? "repeat" : "fix";
  }
  if (kind === "parallel") return "together";
  if (kind === "forEach") return "each";
  if (kind === "route") return "team";
  if (kind === "call" || kind === "wait" || kind === "sequence") return kind;
  return null;
}

/**
 * The most tries of a repeat that fixes and then reviews, or undefined for any
 * other repeat (#62). Its own steps must include a repair and end with an
 * independent review; a repeat with no readable limit keeps the word "Repeat",
 * because the block would otherwise name a limit it cannot state.
 */
function fixLimitOf(node: Record<string, unknown>): number | undefined {
  const body = Array.isArray(node.steps) ? node.steps : [];
  const uses = body.map((step) => text(record(step).uses));
  if (!uses.includes(FIX_ACTION)) return undefined;
  const review = uses.lastIndexOf(REVIEW_ACTION);
  if (review < 0) return undefined;
  const trailing = body.slice(review + 1).some((step) =>
    !followsReview(record(step))
  );
  return trailing ? undefined : maxOf(node);
}

function followsReview(step: Record<string, unknown>): boolean {
  return text(step.uses) === PROJECTION_ACTION ||
    text(step.role) === REVIEWER_ROLE;
}

function maxOf(node: Record<string, unknown>): number | undefined {
  const max = node.max;
  return typeof max === "number" && Number.isInteger(max) && max >= 1
    ? max
    : undefined;
}

function wholeOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : null;
}

function loopOf(
  node: Record<string, unknown>,
  path: readonly (string | number)[],
  fix: boolean,
): TreeLoop | undefined {
  const max = maxOf(node);
  if (max === undefined) return undefined;
  const min = wholeOrNull(node.min);
  const allow = wholeOrNull(node.allow);
  return { min, max, allow, fix, path };
}

/**
 * The nodes of a definition's `steps`, turned into what the drawing shows. A
 * `steps` that is missing or is not a list is the one case with nothing to
 * draw, and it says so instead of looking like a new workflow.
 */
export function treeOf(definition: unknown): Tree {
  const spec = record(definition);
  if (!Array.isArray(spec.steps)) {
    return Object.freeze({
      nodes: [],
      stepCount: 0,
      straightLine: false,
      unreadable: true,
    });
  }
  const counter = { next: 0 };
  const flat = drawNodes(spec.steps, counter, ["steps"]);
  const last = flat[flat.length - 1];
  const drawn = last !== undefined && last.kind === "step" &&
      last.uses === "workflow.stop" && last.problem === undefined
    ? [...flat.slice(0, -1), { ...last, end: true as const }]
    : flat;
  return Object.freeze({
    nodes: drawn,
    stepCount: drawn.reduce((all, node) => all + countSteps(node), 0),
    straightLine: drawn.every((node) => node.kind === "step"),
    unreadable: false,
  });
}

/** The nodes of a definition's `sequence`, as nodes a group can hold. */
function drawNodes(
  nodes: readonly unknown[],
  counter: { next: number },
  path: readonly (string | number)[],
): readonly TreeNode[] {
  return nodes.flatMap((node, index) =>
    drawNode(node, counter, [...path, index])
  );
}

/** The id a node the editor cannot name still needs, so it can be drawn. */
function anonymousId(counter: { next: number }, held: string): string {
  counter.next += 1;
  return `${held}-${counter.next}`;
}

/**
 * One definition node as one drawing node. A node the editor cannot read is
 * still drawn — never dropped — as a card that needs setup (design ruling on
 * G2, #67): a step a run would take must not disappear from the page.
 */
function drawNode(
  raw: unknown,
  counter: { next: number },
  path: readonly (string | number)[],
): readonly TreeNode[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [{
      kind: "step",
      id: anonymousId(counter, "unreadable"),
      uses: "",
      agentVersionId: null,
      problem: "unreadable",
      code: JSON.stringify(raw).slice(0, 120),
    }];
  }
  const node = withKind(record(raw));
  const kind = text(node.kind);
  if (kind === "action" || kind === "") {
    const id = text(node.id);
    const uses = text(node.uses);
    // A step with no id and no type has no name, but it still holds a place in
    // the workflow, so it is drawn as a step that cannot be read.
    if (id === "" && uses === "") {
      return [{
        kind: "step",
        id: anonymousId(counter, "unreadable"),
        uses: "",
        agentVersionId: null,
        problem: "unreadable",
        code: JSON.stringify(raw).slice(0, 120),
      }];
    }
    const agentVersionId = text(node.agentVersionId);
    return [{
      kind: "step",
      id: id === "" ? uses : id,
      uses,
      agentVersionId: agentVersionId === "" ? null : agentVersionId,
      codeOnly: isCodeOnly(node, uses),
      ...presentation(node),
    }];
  }
  if (kind === "sequence") {
    return drawNodes(
      Array.isArray(node.steps) ? node.steps : [],
      counter,
      [...path, "steps"],
    );
  }
  if (kind === "branch") {
    const revisable = revisablePlanGate(node);
    if (revisable !== undefined) {
      return drawNodes(revisable, counter, [...path, "then"]);
    }
    const only = planGateApproval(node) ?? singleCheckStop(node);
    if (only !== undefined) {
      const id = text(node.id);
      return [{
        kind: "step",
        id: id === "" ? anonymousId(counter, "card") : id,
        uses: text(only.uses),
        agentVersionId: null,
        ...presentation(only),
      }];
    }
    // Both arms are always drawn, even the one with no steps in it: a person
    // who cannot see an empty arm cannot tell it apart from a missing one.
    return [{
      kind: "group",
      id: anonymousId(counter, "group"),
      label: "yes",
      children: drawNodes(Array.isArray(node.then) ? node.then : [], counter, [
        ...path,
        "then",
      ]),
      editedInCode: true,
    }, {
      kind: "group",
      id: anonymousId(counter, "group"),
      label: "otherwise",
      children: drawNodes(Array.isArray(node.else) ? node.else : [], counter, [
        ...path,
        "else",
      ]),
      editedInCode: true,
    }];
  }
  if (kind === "parallel") {
    const lanes = Array.isArray(node.lanes) ? node.lanes : [];
    const drawn = lanes.map((lane, index) => {
      const held = record(lane).steps;
      return drawNodes(
        Array.isArray(held) ? held : [],
        counter,
        [...path, "lanes", index, "steps"],
      );
    });
    return [{
      kind: "group",
      id: anonymousId(counter, "group"),
      label: "together",
      children: drawn.flat(),
      ...(drawn.length > 1 ? { lanes: drawn } : {}),
      editedInCode: true,
    }];
  }
  if (kind === "repeat") {
    const seed = record(node.seed);
    const seedNodes = seed.form === "sequence"
      ? drawNodes(
        Array.isArray(seed.steps) ? seed.steps : [],
        counter,
        [...path, "seed", "steps"],
      )
      : [];
    const body = drawNodes(
      Array.isArray(node.steps) ? node.steps : [],
      counter,
      [...path, "steps"],
    );
    const fix = fixLimitOf(node);
    const loop = loopOf(node, path, fix !== undefined);
    return [{
      kind: "group",
      id: anonymousId(counter, "group"),
      label: fix === undefined ? "repeat" : "fix",
      ...(fix === undefined ? {} : { max: fix }),
      ...(loop === undefined ? {} : { loop }),
      children: [...seedNodes, ...body],
      editedInCode: true,
    }];
  }
  if (kind === "forEach") {
    const max = maxOf(node);
    const perPhase = loopsOverPhases(node);
    const id = anonymousId(counter, "group");
    const children = drawNodes(
      Array.isArray(node.steps) ? node.steps : [],
      counter,
      [...path, "steps"],
    );
    return [{
      kind: "group",
      id,
      label: "each",
      ...(max === undefined ? {} : { max }),
      ...(perPhase ? { perPhase, ...nameOf(node) } : {}),
      children: perPhase ? children.map(fixOfEachPhase) : children,
      editedInCode: true,
    }];
  }
  if (kind === "route") {
    const route = routeOf(node, path);
    return [{
      kind: "group",
      id: anonymousId(counter, "group"),
      label: "team",
      route,
      children: route.seats.map((seat) => seat.step),
      editedInCode: true,
    }];
  }
  if (kind === "call" || kind === "wait") {
    return [{
      kind: "group",
      id: anonymousId(counter, "group"),
      label: kind,
      children: [],
      editedInCode: true,
    }];
  }
  // A kind the editor does not know is drawn as an unknown step, in place.
  const id = text(node.id);
  const uses = text(node.uses);
  return [{
    kind: "step",
    id: id === "" ? anonymousId(counter, "unknown") : id,
    uses,
    agentVersionId: text(node.agentVersionId) === ""
      ? null
      : text(node.agentVersionId),
    problem: "unknown",
    code: kind === "" ? JSON.stringify(raw).slice(0, 120) : kind,
  }];
}

function nameOf(node: Record<string, unknown>): Pick<TreeGroup, "named"> {
  const named = text(node.name);
  return named === "" ? {} : { named };
}

function loopsOverPhases(node: Record<string, unknown>): boolean {
  const path = typeof node.items === "string"
    ? node.items.split(".")
    : record(node.items).path;
  return node.as === "phase" && Array.isArray(path) &&
    path.slice(-2).join(".") === "facts.phases";
}

function fixOfEachPhase(node: TreeNode): TreeNode {
  return node.kind === "group" && node.label === "fix"
    ? { ...node, perPhase: true }
    : node;
}

function routeOf(
  node: Record<string, unknown>,
  path: readonly (string | number)[],
): TreeRoute {
  const routeId = text(node.id);
  const names = (value: unknown): readonly string[] =>
    Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];
  const seats = (Array.isArray(node.seats) ? node.seats : []).flatMap(
    (raw): TreeSeat[] => {
      const seat = record(raw);
      const body = seat.step === undefined ? seat : record(seat.step);
      const seatId = text(body.id);
      if (seatId === "") return [];
      const agentVersionId = text(body.agentVersionId);
      const call = record(body.call);
      const workflow = text(call.workflow) || text(call.slug) ||
        text(body.name);
      return [{
        id: seatId,
        step: {
          kind: "step",
          id: routeId === "" ? seatId : `${routeId}.${seatId}`,
          uses: text(body.uses),
          agentVersionId: agentVersionId === "" ? null : agentVersionId,
          codeOnly: true,
          ...presentation(body),
        },
        handsTo: names(seat.handsTo),
        ...(wholeOrNull(seat.capacity) === null
          ? {}
          : { capacity: wholeOrNull(seat.capacity)! }),
        ...(body.call === undefined
          ? {}
          : { workflow, call: record(body.call) }),
      }];
    },
  );
  const entry = text(node.entry);
  const escalation = text(node.escalation);
  const name = text(node.name);
  return {
    path,
    name: name === "" ? null : name,
    entry,
    escalation: escalation !== ""
      ? escalation
      : seats.some((seat) => seat.id === entry)
      ? entry
      : null,
    maxHops: wholeOrNull(node.maxHops),
    maxPingPong: node.maxPingPong === undefined
      ? WORKFLOW_COMPILER_LIMITS.routePingPong
      : wholeOrNull(node.maxPingPong),
    maxActiveItems: wholeOrNull(node.maxActiveItems),
    maxSessions: wholeOrNull(node.maxSessions),
    counterLimits: (Array.isArray(node.counterLimits) ? node.counterLimits : [])
      .flatMap((raw): TreeCounterLimit[] => {
        const limit = record(raw);
        const counter = text(limit.counter);
        const max = wholeOrNull(limit.max);
        const held = names(limit.seats);
        return !isWorkflowCounterKey(counter) || max === null ||
            held.length === 0
          ? []
          : [{ counter, max, seats: held }];
      }),
    gates: (Array.isArray(node.gates) ? node.gates : []).flatMap(
      (raw): TreeGate[] => {
        const gate = record(raw);
        const to = text(gate.to);
        const after = names(gate.after);
        return to === "" || after.length === 0 ? [] : [{ to, after }];
      },
    ),
    exits: names(node.exits),
    seats: [
      ...seats.filter((seat) => seat.id === entry),
      ...seats.filter((seat) => seat.id !== entry),
    ],
  };
}

/** How many steps a node holds, counting the ones inside a group. */
export function countSteps(node: TreeNode): number {
  return node.kind === "step"
    ? (node.end === true ? 0 : 1)
    : node.children.reduce((all, child) => all + countSteps(child), 0);
}

/** Every step in the drawing, in the order it is drawn. */
export function stepsOfTree(tree: Tree): readonly TreeStep[] {
  const out: TreeStep[] = [];
  const walk = (node: TreeNode) => {
    if (node.kind === "step") out.push(node);
    else node.children.forEach(walk);
  };
  tree.nodes.forEach(walk);
  return out;
}

/** Every group in the drawing, in the order it is drawn. */
export function groupsOfTree(tree: Tree): readonly TreeGroup[] {
  const out: TreeGroup[] = [];
  const walk = (node: TreeNode) => {
    if (node.kind === "group") {
      out.push(node);
      node.children.forEach(walk);
    }
  };
  tree.nodes.forEach(walk);
  return out;
}
