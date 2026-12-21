/**
 * The steps of the workflow being edited, and every move a person can make on
 * them (#67, slice 1): add, remove, move, undo, redo. It is a pure reducer so
 * the editor's rules are testable without a browser — the page only renders
 * what this decides, and the publish dialog sends its `steps`.
 */

import { canvasGraph } from "./canvas-graph.ts";
import type { Tree } from "./workflow-tree.ts";
import { fillSeat, type SeatFill, seatsHolderOf } from "./seat-call.ts";
import type { WorkflowStart } from "@bakery/contracts/workflow-starts";
import {
  type ApprovalFields,
  approvalInput,
  approvalOfNode,
  sameApproval,
} from "./approval-step.ts";
import {
  type NotifyFields,
  notifyInput,
  notifyOfNode,
  sameNotify,
} from "./notify-step.ts";
import {
  sameTask,
  type TaskFields,
  taskInput,
  taskOfNode,
} from "./task-step.ts";
import {
  sameStartWorkflow,
  type StartWorkflowFields,
  startWorkflowInput,
  startWorkflowOfNode,
} from "./start-workflow-step.ts";
import {
  type ActionFields,
  actionInput,
  actionOfNode,
  sameAction,
} from "./action-step.ts";

/** One step as the editor holds it: what it runs, and the agent bound to it. */
export type EditorStep = {
  readonly id: string;
  readonly uses: string;
  readonly agentVersionId: string | null;
  /** The skill versions the step names, in order (#431); none for most steps. */
  readonly skills: readonly string[];
  readonly approval?: ApprovalFields;
  readonly notify?: NotifyFields;
  readonly task?: TaskFields;
  readonly startWorkflow?: StartWorkflowFields;
  readonly action?: ActionFields;
  readonly list?: string;
};

export type LoopEdit = {
  readonly path: readonly (string | number)[];
  readonly min: number | null;
  readonly max: number;
  readonly allow: number | null;
};

export type SeatEdit = {
  readonly path: readonly (string | number)[];
  readonly seat: string;
  readonly fill: SeatFill;
};

export type DefinitionEdit = LoopEdit | SeatEdit;

export function isSeatEdit(edit: DefinitionEdit): edit is SeatEdit {
  return "fill" in edit;
}

export function loopEditsOf(
  edits: readonly DefinitionEdit[],
): readonly LoopEdit[] {
  return edits.filter((edit): edit is LoopEdit => !isSeatEdit(edit));
}

export type EditorSnapshot = {
  readonly steps: readonly EditorStep[];
  readonly edits: readonly DefinitionEdit[];
  readonly starts: readonly WorkflowStart[];
};

export type EditorState = EditorSnapshot & {
  /** Earlier states, oldest first; the last one undo returns to. */
  readonly past: readonly EditorSnapshot[];
  /** States undone and not yet redone, newest first. */
  readonly future: readonly EditorSnapshot[];
  readonly typing?: string;
};

export type EditorAction =
  | { readonly kind: "add"; readonly step: EditorStep }
  | { readonly kind: "remove"; readonly id: string }
  /** Move the step to `index` in the list it ends up in; clamped, never lost. */
  | { readonly kind: "move"; readonly id: string; readonly index: number }
  /** Set the skill versions a step names: attach and remove both are this. */
  | {
    readonly kind: "skills";
    readonly id: string;
    readonly skills: readonly string[];
  }
  /** Start again from these steps: a different version is being edited. */
  | {
    readonly kind: "loop";
    readonly path: readonly (string | number)[];
    readonly min: number | null;
    readonly max: number;
    readonly allow: number | null;
  }
  | {
    readonly kind: "seat";
    readonly path: readonly (string | number)[];
    readonly seat: string;
    readonly fill: SeatFill;
  }
  | {
    readonly kind: "approval";
    readonly id: string;
    readonly approval: ApprovalFields;
    readonly typing?: string;
  }
  | {
    readonly kind: "notify";
    readonly id: string;
    readonly notify: NotifyFields;
    readonly typing?: string;
  }
  | {
    readonly kind: "task";
    readonly id: string;
    readonly task: TaskFields;
    readonly typing?: string;
  }
  | {
    readonly kind: "startWorkflow";
    readonly id: string;
    readonly startWorkflow: StartWorkflowFields;
    readonly typing?: string;
  }
  | {
    readonly kind: "action";
    readonly id: string;
    readonly action: ActionFields;
    readonly typing?: string;
  }
  | {
    readonly kind: "starts";
    readonly starts: readonly WorkflowStart[];
    readonly typing?: string;
  }
  | {
    readonly kind: "reset";
    readonly steps: readonly EditorStep[];
    readonly starts?: readonly WorkflowStart[];
  }
  | { readonly kind: "undo" }
  | { readonly kind: "redo" };

function isActionEntry(node: unknown): boolean {
  if (typeof node !== "object" || node === null || Array.isArray(node)) {
    return false;
  }
  const record = node as Record<string, unknown>;
  const kind = typeof record.kind === "string" ? record.kind : "";
  return (kind === "" || kind === "action") &&
    typeof record.id === "string" && record.steps === undefined &&
    AUTHORED_WRAPPERS.every((wrapper) => record[wrapper] === undefined);
}

export function straightLineOf(held: readonly unknown[]): boolean {
  return held.every(isActionEntry);
}

const GROUP_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "needs",
  "kind",
  "steps",
]);

export type PlainGroup = Record<string, unknown> & {
  readonly id: string;
  readonly steps: readonly Record<string, unknown>[];
};

export function isPlainGroup(node: unknown): node is PlainGroup {
  const held = objectOf(node);
  return held !== null && typeof held.id === "string" &&
    (held.kind === undefined || held.kind === "sequence") &&
    Object.keys(held).every((key) => GROUP_KEYS.has(key)) &&
    Array.isArray(held.steps) && held.steps.length > 0 &&
    straightLineOf(held.steps);
}

export function nodeIds(value: unknown): ReadonlySet<string> {
  const found = new Set<string>();
  const walk = (held: unknown) => {
    if (Array.isArray(held)) {
      held.forEach(walk);
      return;
    }
    const node = objectOf(held);
    if (node === null) return;
    if (typeof node.id === "string") found.add(node.id);
    Object.values(node).forEach(walk);
  };
  walk(value);
  return found;
}

/**
 * The definition the editor saves: the version's own definition with its
 * `steps` replaced by the editor's list. A step the editor did not change is
 * the authored node itself, every key kept (`if`, `retry`, `limits`, …),
 * so an edit of one step never rewrites another. A changed step keeps the keys
 * the editor does not hold; a new step has only what the editor knows.
 */
export function definitionOf(
  spec: Readonly<Record<string, unknown>> | null,
  steps: readonly EditorStep[],
  edits: readonly DefinitionEdit[] = [],
): Record<string, unknown> {
  const authored = applyEdits(spec, edits);
  const held = Array.isArray(authored?.steps) ? authored.steps : [];
  if (straightLineOf(held)) {
    return { ...(authored ?? {}), steps: stepNodes(held, steps) };
  }
  if (!held.some(isPlainGroup)) return authored ?? {};
  return {
    ...(authored ?? {}),
    steps: held.map((node) => {
      if (!isPlainGroup(node)) return node;
      const inside = steps.filter((step) => step.list === node.id);
      return inside.length === 0
        ? node
        : { ...node, steps: stepNodes(node.steps, inside) };
    }),
  };
}

function stepNodes(
  held: readonly unknown[],
  steps: readonly EditorStep[],
): readonly Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of held) {
    const node = objectOf(raw);
    if (node !== null && typeof node.id === "string") byId.set(node.id, node);
  }
  return steps.map((step) => {
    const node = byId.get(step.id);
    const agent = typeof node?.agentVersionId === "string"
      ? node.agentVersionId
      : null;
    const skills = skillsOfNode(node);
    const sameAction = node !== undefined &&
      (node.uses === step.uses ||
        (typeof node.uses !== "string" && step.uses === ""));
    if (
      node !== undefined && sameAction &&
      agent === step.agentVersionId && sameList(skills, step.skills) &&
      keepsApproval(node, step) && keepsNotify(node, step) &&
      keepsTask(node, step) && keepsStartWorkflow(node, step) &&
      keepsAction(node, step)
    ) {
      return node;
    }
    const { agentVersionId: _dropped, skills: _skills, ...rest } = node ?? {};
    const edited = step.notify !== undefined
      ? notifyInput(step.notify)
      : step.approval !== undefined
      ? approvalInput(step.approval)
      : step.task !== undefined
      ? taskInput(step.task)
      : step.startWorkflow !== undefined
      ? startWorkflowInput(step.startWorkflow)
      : step.action !== undefined
      ? actionInput(step.uses, step.action)
      : undefined;
    if (edited !== undefined) delete rest.with;
    const input = edited ?? null;
    return {
      ...rest,
      ...(input === null ? {} : { with: input }),
      id: step.id,
      uses: step.uses,
      ...(step.agentVersionId === null
        ? {}
        : { agentVersionId: step.agentVersionId }),
      ...(step.skills.length === 0 ? {} : { skills: [...step.skills] }),
    };
  });
}

export function applyEdits(
  spec: Readonly<Record<string, unknown>> | null,
  edits: readonly DefinitionEdit[],
): Readonly<Record<string, unknown>> | null {
  if (spec === null || edits.length === 0) return spec;
  const copy = structuredClone(spec) as Record<string, unknown>;
  for (const edit of edits) {
    if (isSeatEdit(edit)) applySeatEdit(copy, edit);
    else applyLoopEdit(copy, edit);
  }
  return copy;
}

function applySeatEdit(copy: Record<string, unknown>, edit: SeatEdit): void {
  const node = nodeAt(copy, edit.path);
  if (node === null) return;
  const holder = seatsHolderOf(node);
  if (!Array.isArray(holder.seats)) return;
  holder.seats = holder.seats.map((raw: unknown) => {
    const seat = objectOf(raw);
    if (seat === null) return raw;
    const body = seat.step === undefined ? seat : objectOf(seat.step);
    return body?.id === edit.seat ? fillSeat(seat, edit.fill) : raw;
  });
}

function applyLoopEdit(copy: Record<string, unknown>, loop: LoopEdit): void {
  const node = nodeAt(copy, loop.path);
  if (node === null) return;
  const held = loopBodyOf(node);
  if (held !== node) {
    delete node.min;
    delete node.max;
    delete node.allow;
  }
  if (loop.min === null) delete held.min;
  else held.min = loop.min;
  held.max = loop.max;
  if (loop.allow === null) delete held.allow;
  else held.allow = loop.allow;
}

const AUTHORED_WRAPPERS = [
  "repeat",
  "branch",
  "parallel",
  "forEach",
] as const;

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function loopBodyOf(node: Record<string, unknown>): Record<string, unknown> {
  return objectOf(node.repeat) ?? node;
}

function childOf(node: Record<string, unknown>, key: string): unknown {
  if (node[key] !== undefined) return node[key];
  for (const wrapper of AUTHORED_WRAPPERS) {
    const held = objectOf(node[wrapper]);
    const inner = held?.[key] ?? (key === "lanes" ? held?.branches : undefined);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

function nodeAt(
  root: Record<string, unknown>,
  path: readonly (string | number)[],
): Record<string, unknown> | null {
  let held: unknown = root;
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Array.isArray(held)) return null;
      held = held[segment];
    } else {
      const holder = objectOf(held);
      if (holder === null) return null;
      held = childOf(holder, segment);
    }
  }
  return objectOf(held);
}

/** The skill version ids an authored step names; anything else is no skills. */
export function skillsOfNode(
  node: Readonly<Record<string, unknown>> | undefined,
): readonly string[] {
  return Array.isArray(node?.skills)
    ? node.skills.filter((item): item is string => typeof item === "string")
    : [];
}

function keepsApproval(
  node: Readonly<Record<string, unknown>>,
  step: EditorStep,
): boolean {
  if (step.approval === undefined) return true;
  const held = approvalOfNode(node);
  return held !== null && sameApproval(held, step.approval);
}

function editedFields(
  held: EditorStep | undefined,
  action: Extract<
    EditorAction,
    { kind: "approval" | "notify" | "task" | "startWorkflow" | "action" }
  >,
): Partial<EditorStep> | null {
  if (action.kind === "action") {
    return held?.action === undefined ||
        sameAction(held.uses, held.action, action.action)
      ? null
      : { action: action.action };
  }
  if (action.kind === "startWorkflow") {
    return held?.startWorkflow === undefined ||
        sameStartWorkflow(held.startWorkflow, action.startWorkflow)
      ? null
      : { startWorkflow: action.startWorkflow };
  }
  if (action.kind === "task") {
    return held?.task === undefined || sameTask(held.task, action.task)
      ? null
      : { task: action.task };
  }
  if (action.kind === "approval") {
    return held?.approval === undefined ||
        sameApproval(held.approval, action.approval)
      ? null
      : { approval: action.approval };
  }
  return held?.notify === undefined || sameNotify(held.notify, action.notify)
    ? null
    : { notify: action.notify };
}

function keepsNotify(
  node: Readonly<Record<string, unknown>>,
  step: EditorStep,
): boolean {
  if (step.notify === undefined) return true;
  const held = notifyOfNode(node);
  return held !== null && node.with !== undefined &&
    sameNotify(held, step.notify);
}

function keepsTask(
  node: Readonly<Record<string, unknown>>,
  step: EditorStep,
): boolean {
  if (step.task === undefined) return true;
  const held = taskOfNode(node);
  return held !== null && node.with !== undefined && sameTask(held, step.task);
}

function keepsAction(
  node: Readonly<Record<string, unknown>>,
  step: EditorStep,
): boolean {
  if (step.action === undefined) return true;
  const held = actionOfNode(step.uses, node);
  return held !== null && node.with !== undefined &&
    sameAction(step.uses, held, step.action);
}

function keepsStartWorkflow(
  node: Readonly<Record<string, unknown>>,
  step: EditorStep,
): boolean {
  if (step.startWorkflow === undefined) return true;
  const held = startWorkflowOfNode(node);
  return held !== null && node.with !== undefined &&
    sameStartWorkflow(held, step.startWorkflow);
}

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((item, at) => item === right[at]);

/** The editor's state for a version's steps: nothing to undo yet. */
export function editorStateOf(
  steps: readonly EditorStep[],
  starts: readonly WorkflowStart[] = [],
): EditorState {
  return {
    steps: [...steps],
    edits: [],
    starts: [...starts],
    past: [],
    future: [],
  };
}

/** Whether the steps differ from the state the editor started from. */
export function isDirty(state: EditorState): boolean {
  return state.past.length > 0;
}

/** How many steps the editor has, and whether undo and redo are possible. */
export function canUndo(state: EditorState): boolean {
  return state.past.length > 0;
}

export function canRedo(state: EditorState): boolean {
  return state.future.length > 0;
}

/** A step id no step of this state uses, so an added step is addressable. */
export function freeStepId(
  state: EditorState,
  wanted = "step",
  held: ReadonlySet<string> = new Set(),
): string {
  const base = wanted.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  const taken = new Set([...held, ...state.steps.map((step) => step.id)]);
  if (!taken.has(base)) return base;
  for (let n = 2;; n += 1) {
    const candidate = `${base}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const snapshot = (state: EditorState): EditorSnapshot => ({
  steps: state.steps,
  edits: state.edits,
  starts: state.starts,
});

const changed = (
  state: EditorState,
  steps: readonly EditorStep[],
): EditorState => ({
  steps,
  edits: state.edits,
  starts: state.starts,
  past: [...state.past, snapshot(state)],
  future: [],
});

/** The index `index` clamped into a list of `length` items. */
function clamp(index: number, length: number): number {
  if (Number.isNaN(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), Math.max(length, 0));
}

export function editorReducer(
  state: EditorState,
  action: EditorAction,
): EditorState {
  switch (action.kind) {
    case "add":
      return changed(state, [...state.steps, action.step]);
    case "remove": {
      // Removing a step that is not there changes nothing, and leaves no
      // undo step behind: the history records what happened, not what was asked.
      if (!state.steps.some((step) => step.id === action.id)) return state;
      return changed(
        state,
        state.steps.filter((step) => step.id !== action.id),
      );
    }
    case "move": {
      const from = state.steps.findIndex((step) => step.id === action.id);
      if (from === -1) return state;
      const rest = state.steps.filter((step) => step.id !== action.id);
      const to = clamp(action.index, rest.length);
      const steps = [
        ...rest.slice(0, to),
        state.steps[from],
        ...rest.slice(to),
      ];
      if (steps.every((step, at) => step.id === state.steps[at].id)) {
        return state;
      }
      return changed(state, steps);
    }
    case "skills": {
      const at = state.steps.findIndex((step) => step.id === action.id);
      if (at === -1 || sameList(state.steps[at].skills, action.skills)) {
        return state;
      }
      return changed(
        state,
        state.steps.map((step, index) =>
          index === at ? { ...step, skills: [...action.skills] } : step
        ),
      );
    }
    case "approval":
    case "notify":
    case "startWorkflow":
    case "action":
    case "task": {
      const at = state.steps.findIndex((step) => step.id === action.id);
      const patch = editedFields(state.steps[at], action);
      if (patch === null) return state;
      const next = changed(
        state,
        state.steps.map((step, index) =>
          index === at ? { ...step, ...patch } : step
        ),
      );
      if (action.typing === undefined) return next;
      const typing = `${action.id}/${action.typing}`;
      return state.typing === typing
        ? { ...next, past: state.past, typing }
        : { ...next, typing };
    }
    case "loop": {
      const key = action.path.join("/");
      const at = state.edits.findIndex((held) =>
        !isSeatEdit(held) && held.path.join("/") === key
      );
      const next: LoopEdit = {
        path: action.path,
        min: action.min,
        max: action.max,
        allow: action.allow,
      };
      const held = at === -1 ? undefined : state.edits[at] as LoopEdit;
      if (
        held !== undefined && held.min === next.min && held.max === next.max &&
        held.allow === next.allow
      ) {
        return state;
      }
      const edits = at === -1
        ? [...state.edits, next]
        : state.edits.map((one, index) => index === at ? next : one);
      return {
        steps: state.steps,
        edits,
        starts: state.starts,
        past: [...state.past, snapshot(state)],
        future: [],
      };
    }
    case "seat": {
      const key = `${action.path.join("/")}#${action.seat}`;
      const at = state.edits.findIndex((held) =>
        isSeatEdit(held) && `${held.path.join("/")}#${held.seat}` === key
      );
      const next: SeatEdit = {
        path: action.path,
        seat: action.seat,
        fill: action.fill,
      };
      const held = at === -1 ? undefined : state.edits[at] as SeatEdit;
      if (
        held !== undefined &&
        JSON.stringify(held.fill) === JSON.stringify(next.fill)
      ) {
        return state;
      }
      const edits = at === -1
        ? [...state.edits, next]
        : state.edits.map((one, index) => index === at ? next : one);
      return {
        steps: state.steps,
        edits,
        starts: state.starts,
        past: [...state.past, snapshot(state)],
        future: [],
      };
    }
    case "starts": {
      if (JSON.stringify(state.starts) === JSON.stringify(action.starts)) {
        return state;
      }
      const next: EditorState = {
        ...snapshot(state),
        starts: [...action.starts],
        past: [...state.past, snapshot(state)],
        future: [],
      };
      if (action.typing === undefined) return next;
      const typing = `start/${action.typing}`;
      return state.typing === typing
        ? { ...next, past: state.past, typing }
        : { ...next, typing };
    }
    case "reset":
      return editorStateOf(action.steps, action.starts);
    case "undo": {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        ...previous,
        past: state.past.slice(0, -1),
        future: [snapshot(state), ...state.future],
      };
    }
    case "redo": {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      return {
        ...next,
        past: [...state.past, snapshot(state)],
        future: state.future.slice(1),
      };
    }
  }
}

export function groupStartsOf(
  tree: Tree,
  steps: readonly EditorStep[],
): ReadonlyMap<string | null, { list: string; uses: string }> {
  const edges = canvasGraph(tree).edges;
  const listed = new Set(
    steps.filter((step) => step.list !== undefined).map((step) => step.id),
  );
  const starts = new Map<string | null, { list: string; uses: string }>();
  const seen = new Set<string>();
  for (const step of steps) {
    if (step.list === undefined || seen.has(step.list)) continue;
    seen.add(step.list);
    const before = edges.find((edge) => edge.target === step.id)?.source;
    if (before === undefined || listed.has(before)) continue;
    starts.set(before === "start" ? null : before, {
      list: step.list,
      uses: step.uses,
    });
  }
  return starts;
}
