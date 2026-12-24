import {
  type DiagnosticCollector,
  pointerOf,
  type PointerSegment,
  type WorkflowCompilerDiagnosticCode,
} from "../diagnostics.ts";
import { documentOutputSlot } from "../document-slots.ts";
import { rememberAuthoredOrder } from "./authored-order.ts";
import { isWorkflowCounterKey } from "../counters.ts";
import { WORKFLOW_CHILD_RUN_ACTION, type WorkflowCallNode } from "../call.ts";
import { parseReferenceText } from "../reference.ts";
import { HUMAN_APPROVAL_EVENT as HUMAN_APPROVAL_COMPILER_EVENT } from "../../human-approval.ts";
import {
  parseDuration,
  routeVisits,
  WORKFLOW_COMPILER_LIMITS,
} from "../limits.ts";
import {
  KNOWN_CAPABILITIES,
  REGISTERED_ACTION_NAMES,
  registeredActionMetadata,
} from "../registry.ts";
import { WORKFLOW_ACTION_REGISTRY_VERSION } from "../../workflow-action-registry.ts";
import { freeformToolsRenderMocks } from "../../freeform-tools.ts";
import {
  SWITCH_DECISION_STEP,
  SWITCH_DEFAULT_ARM,
  switchDecisionReason,
  WORKFLOW_DECISION_ACTION,
} from "../../workflow-steps.ts";
import {
  OUTPUT_SLOT_KIND,
  WORKFLOW_MCP_TOOL_NAME,
  WORKFLOW_STEP_TOOL_REFERENCE,
  WORKFLOW_STRUCTURED_INPUT_TYPES,
  WORKFLOW_TOOL_ENTRY_NAME,
} from "../schema.ts";
import { WorkspaceDeclarationSchema } from "../../workspace-contract.ts";
import {
  DEFAULT_STEP_FILES,
  isBoundConnectionId,
  MAX_STEP_BOUND_CONNECTIONS,
  OMITTED_STEP_FILES_WRITE,
  SEALED_STEP_FILES,
  sealedByDefault,
  WORKFLOW_FILE_READ_AREAS,
  WORKFLOW_FILE_WRITE_AREAS,
  type WorkflowStepFiles,
  WorkflowStepSealedSchema,
} from "../step-files.ts";
import type {
  WorkflowActionNode,
  WorkflowBranchNode,
  WorkflowExpressionNode,
  WorkflowForEachNode,
  WorkflowInputSlot,
  WorkflowLane,
  WorkflowNode,
  WorkflowOutputSlot,
  WorkflowParallelNode,
  WorkflowRepeatNode,
  WorkflowRepeatSeed,
  WorkflowRouteCounterLimit,
  WorkflowRouteGate,
  WorkflowRouteNode,
  WorkflowRouteSeat,
  WorkflowSemanticDocument,
  WorkflowSequenceNode,
  WorkflowValueNode,
  WorkflowWaitNode,
} from "../schema.ts";
import { isSecretName } from "../secrets.ts";
import {
  compileWorkflowCondition,
  compileWorkflowEffectKey,
  compileWorkflowValue,
  isPlainObject,
} from "../values.ts";

/** Authored location of every node, lane and sequence seed, by object identity. */
export type NodeLocations = WeakMap<object, readonly PointerSegment[]>;

export type ShapeResult = {
  readonly document: WorkflowSemanticDocument | undefined;
  readonly locations: NodeLocations;
};

type Raw = Record<string, unknown>;
type Path = readonly PointerSegment[];

const ROOT_PRESENTATION: ReadonlySet<string> = new Set([
  "name",
  "description",
  "layout",
  "ui",
]);
const NODE_PRESENTATION: ReadonlySet<string> = new Set([
  "name",
  "description",
  "label",
  "layout",
  "ui",
  "position",
]);
const ROOT_KEYS: ReadonlySet<string> = new Set([
  "apiVersion",
  "kind",
  "inputs",
  "limits",
  "agents",
  "fallbackAgents",
  "cancel",
  "outputs",
  "tools",
  "steps",
]);
const NODE_BASE_KEYS = ["id", "needs", "if", "agentVersionId"] as const;
const ACTION_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "uses",
  "with",
  "fallbackAgentVersionId",
  "skills",
  "role",
  "tools",
  "inputs",
  "outputs",
  "files",
  "workspace",
  "sealed",
  "requires",
  "checks",
  "limits",
  "timeout",
  "retry",
  "effectKey",
]);
const KIND_KEYS = [
  "uses",
  "steps",
  "branch",
  "repeat",
  "wait",
  "parallel",
  "forEach",
  "call",
  "route",
  "switch",
] as const;
const ACTION_LIMIT_KEYS: ReadonlySet<string> = new Set([
  "maxDuration",
  "maxCostUsd",
  "maxFindings",
]);
const RETRY_KEYS: ReadonlySet<string> = new Set([
  "maxAttempts",
  "backoff",
  "on",
]);
const SEQUENCE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "steps",
]);
const BRANCH_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "branch",
]);
const BRANCH_BODY_KEYS: ReadonlySet<string> = new Set([
  "when",
  "then",
  "else",
  "outputs",
]);
const REPEAT_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "repeat",
]);
const REPEAT_BODY_KEYS: ReadonlySet<string> = new Set([
  "max",
  "min",
  "allow",
  "seed",
  "until",
  "steps",
  "outputs",
]);
const WAIT_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "wait",
]);
const PARALLEL_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "parallel",
]);
const PARALLEL_BODY_KEYS: ReadonlySet<string> = new Set([
  "maxConcurrency",
  "join",
  "failurePolicy",
  "branches",
  "outputs",
]);
const FOR_EACH_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "forEach",
]);
const FOR_EACH_BODY_KEYS: ReadonlySet<string> = new Set([
  "items",
  "max",
  "maxConcurrency",
  "as",
  "steps",
  "collect",
]);
const FOR_EACH_AS = /^[a-z][A-Za-z0-9]{0,63}$/;
const ROUTE_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "route",
]);
const ROUTE_BODY_KEYS: ReadonlySet<string> = new Set([
  "entry",
  "escalation",
  "maxHops",
  "maxPingPong",
  "gates",
  "maxActiveItems",
  "maxSessions",
  "counterLimits",
  "exits",
  "seats",
]);
const ROUTE_GATE_KEYS: ReadonlySet<string> = new Set(["to", "after"]);
const ROUTE_COUNTER_LIMIT_KEYS: ReadonlySet<string> = new Set([
  "counter",
  "max",
  "seats",
]);
const ROUTE_SEAT_OMITTED: ReadonlySet<string> = new Set([
  "needs",
  "if",
  "role",
  "sealed",
]);
const ROUTE_SEAT_KEYS: ReadonlySet<string> = new Set([
  ...[...ACTION_KEYS].filter((key) => !ROUTE_SEAT_OMITTED.has(key)),
  "handsTo",
  "capacity",
  "call",
]);
export const ROUTE_RESERVED_IDS: ReadonlySet<string> = new Set([
  "escalate",
  "blocked",
]);
const ROUTE_ID = /^[a-z][a-z0-9_]{1,63}$/;
const CALL_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "call",
]);
const CALL_BODY_KEYS: ReadonlySet<string> = new Set(["workflow", "with"]);
const WORKFLOW_LIMIT_KEYS: ReadonlySet<string> = new Set([
  "wallClock",
  "maxCostUsd",
  "maxAttempts",
  "maxRepairCycles",
]);
const BRANCH_ARM_KEYS: ReadonlySet<string> = new Set(["then", "else"]);
const INPUT_KEYS: ReadonlySet<string> = new Set(["type", "required", "enum"]);
const WAIT_BODY_KEYS: ReadonlySet<string> = new Set([
  "duration",
  "event",
  "timeout",
  "until",
]);
const SWITCH_NODE_KEYS: ReadonlySet<string> = new Set([
  ...NODE_BASE_KEYS,
  "switch",
]);
const SWITCH_BODY_KEYS: ReadonlySet<string> = new Set(["cases", "default"]);
const SWITCH_CASE_KEYS: ReadonlySet<string> = new Set(["id", "when", "steps"]);
const SWITCH_MAX_CASES = 8;
const SWITCH_CASE_ID = /^[a-z][a-z0-9_]{0,63}$/;
const WAIT_UNTIL =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
export const LANE_ID = /^[a-z][a-z0-9_]{1,63}$/;
export const INPUT_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
export const OUTPUT_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
const LANE_WORKSPACE = /^[a-z][a-z0-9_-]{0,63}$/;
const EVENT_NAME = /^[a-z][A-Za-z0-9_.]{0,63}$/;
const AGENT_VERSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INPUT_TYPES: ReadonlySet<string> = new Set([
  "uuid",
  "string",
  "integer",
  "number",
  "boolean",
  ...WORKFLOW_STRUCTURED_INPUT_TYPES,
]);
const MAX_NEEDS = 64;
const MAX_SET_ITEMS = 32;

type Context = {
  readonly collector: DiagnosticCollector;
  readonly locations: NodeLocations;
  /** Each step's tools references, checked against the tools section at the end. */
  readonly toolReferences?: Array<{ path: Path; references: string[] }>;
};

function report(
  context: Context,
  path: Path,
  code: WorkflowCompilerDiagnosticCode,
): void {
  context.collector.add(pointerOf(path), code);
}

function checkKeys(
  context: Context,
  raw: Raw,
  path: Path,
  allowed: ReadonlySet<string>,
  presentation?: ReadonlySet<string>,
): void {
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    if (presentation?.has(key)) continue;
    report(context, path, "field_unknown");
    return;
  }
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= min && value <= max;
}

function isFiniteBetween(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isFinite(value) &&
    value >= min && value <= max;
}

/**
 * Parses a duration to integer milliseconds within an inclusive range.
 * Malformed values and values below the minimum are `duration_invalid`;
 * values above the maximum are `timeout_exceeds_ceiling`.
 */
function readDuration(
  context: Context,
  raw: unknown,
  path: Path,
  minMs: number,
  maxMs: number,
): number | undefined {
  const parsed = parseDuration(raw);
  if (parsed === null || parsed < minMs) {
    report(context, path, "duration_invalid");
    return undefined;
  }
  if (parsed > maxMs) {
    report(context, path, "timeout_exceeds_ceiling");
    return undefined;
  }
  return parsed;
}

function readDurationField(
  context: Context,
  raw: Raw,
  key: string,
  path: Path,
  minMs: number,
  maxMs: number,
): number | undefined {
  return readDuration(context, raw[key], [...path, key], minMs, maxMs);
}

/** Reads a sorted, duplicate-free string set. Returns undefined on failure. */
/** A step role is a declared name, never a grant and never a path. */
const STEP_ROLE = /^[a-z][a-z0-9_]{1,63}$/;
/** A slot name is what a step sees as a file name, so it stays a plain segment. */
const SLOT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The keys each slot reader actually builds. Input slots bind a value node and
 * output slots name an artifact kind, so a key belonging to the other reader is
 * refused rather than accepted and dropped.
 */
const INPUT_SLOT_KEYS: ReadonlySet<string> = new Set(["name", "from"]);
const OUTPUT_SLOT_KEYS: ReadonlySet<string> = new Set(["name", "kind"]);
const UUID_TEXT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads a declared set of immutable identifiers. Absent means "none declared",
 * which is not an error; a present but malformed set is. The result is sorted
 * and duplicate-free because the identifier set is digest-bearing data.
 */
function readUUIDSet(
  context: Context,
  raw: unknown,
  path: Path,
  code: WorkflowCompilerDiagnosticCode,
): string[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_SET_ITEMS) {
    report(context, path, code);
    return null;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || !UUID_TEXT.test(item)) {
      report(context, path, code);
      return null;
    }
    const normalized = item.toLowerCase();
    // A repeated identifier is an authoring error, not a harmless duplicate:
    // the set is digest-bearing, so silently collapsing it would let two
    // different authored documents share one digest.
    if (seen.has(normalized)) {
      report(context, path, code);
      return null;
    }
    seen.add(normalized);
  }
  return [...seen].sort();
}

/**
 * Reads named input slots. Order is authored and is never sorted: a step reads
 * its own slots in the order it declared them, and a slot bound to a value the
 * compiler cannot build is refused rather than dropped.
 */
function readInputSlots(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowInputSlot[] | undefined | null {
  return readSlots(
    context,
    raw,
    path,
    INPUT_SLOT_KEYS,
    (entry, entryPath) => {
      const from = compileWorkflowValue(
        entry["from"],
        [...entryPath, "from"],
        context.collector,
      );
      return from ? { name: entry["name"] as string, from } : null;
    },
  );
}

/** Reads named output slots; `kind` is optional but never invented. */
const FILES_KEYS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "connections",
]);

/**
 * Reads one axis of a files section: a list of known areas, each once. The
 * list comes back in canonical order, so two documents naming the same areas
 * share a digest; a repeat or an unknown area is refused, never collapsed.
 * A read area named under write is the one widening a definition might try
 * (/shared, the project tree), and it gets its own refusal: that needs a
 * person's grant.
 */
function readFileAreas<T extends string>(
  context: Context,
  raw: unknown,
  path: Path,
  known: readonly T[],
  widening: ReadonlySet<string>,
): T[] | null {
  if (!Array.isArray(raw) || raw.length > known.length) {
    report(context, path, "action_files_invalid");
    return null;
  }
  const seen = new Set<string>();
  for (const [index, item] of raw.entries()) {
    if (typeof item !== "string" || seen.has(item)) {
      report(context, [...path, index], "action_files_invalid");
      return null;
    }
    if (!(known as readonly string[]).includes(item)) {
      report(
        context,
        [...path, index],
        widening.has(item)
          ? "action_files_write_needs_grant"
          : "action_files_invalid",
      );
      return null;
    }
    seen.add(item);
  }
  return known.filter((area) => seen.has(area));
}

/**
 * Reads a step's `sealed` sugar (O53). True expands into the sealed files
 * section, so it and the explicit section normalize to the same node and
 * digest; a files section naming anything else is a conflict, never resolved
 * silently. False leaves the step's own files section alone. Absent, an
 * evaluation step with no files section is sealed by default, and any other
 * step keeps its own section or the defaults.
 */
function readSealed(
  context: Context,
  raw: Record<string, unknown>,
  files: WorkflowStepFiles | undefined | null,
  path: Path,
  action: string,
): WorkflowStepFiles | undefined | null {
  if (!Object.hasOwn(raw, "sealed")) {
    if (files !== undefined || !sealedByDefault(action)) return undefined;
    return {
      read: [...SEALED_STEP_FILES.read],
      write: [...SEALED_STEP_FILES.write],
    };
  }
  const parsed = WorkflowStepSealedSchema.safeParse(raw["sealed"]);
  if (!parsed.success) {
    report(context, [...path, "sealed"], "action_sealed_invalid");
    return null;
  }
  if (!parsed.data) return undefined;
  const sealed: WorkflowStepFiles = {
    read: [...SEALED_STEP_FILES.read],
    write: [...SEALED_STEP_FILES.write],
  };
  if (files === null) return null;
  if (
    files !== undefined &&
    (!sameAreas(files.read, sealed.read) ||
      !sameAreas(files.write, sealed.write))
  ) {
    report(context, [...path, "files"], "action_sealed_conflicts_files");
    return null;
  }
  return sealed;
}

function sameAreas(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((area, index) => area === b[index]);
}

function readStepWorkspace(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowActionNode["workspace"] | null {
  if (raw === undefined) return undefined;
  const parsed = WorkspaceDeclarationSchema.safeParse(raw);
  if (!parsed.success) {
    report(context, path, "action_workspace_invalid");
    return null;
  }
  return parsed.data;
}

/**
 * Reads a step's files section (section 17.6). Absent means the O44 and O45
 * defaults and is left absent, so a document without one keeps its digest. An
 * axis left out takes its default; the normalized section always has both.
 */
function readStepFiles(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowStepFiles | undefined | null {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    report(context, path, "action_files_invalid");
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!FILES_KEYS.has(key)) {
      report(context, [...path, key], "action_files_invalid");
      return null;
    }
  }
  const read = Object.hasOwn(raw, "read")
    ? readFileAreas(
      context,
      raw["read"],
      [...path, "read"],
      WORKFLOW_FILE_READ_AREAS,
      new Set(),
    )
    : [...DEFAULT_STEP_FILES.read];
  const write = Object.hasOwn(raw, "write")
    ? readFileAreas(
      context,
      raw["write"],
      [...path, "write"],
      WORKFLOW_FILE_WRITE_AREAS,
      new Set(WORKFLOW_FILE_READ_AREAS),
    )
    : [...OMITTED_STEP_FILES_WRITE];
  if (read === null || write === null) return null;
  if (!Object.hasOwn(raw, "connections")) return { read, write };
  const connections = readBoundConnections(
    context,
    raw["connections"],
    [...path, "connections"],
  );
  if (connections === null) return null;
  if (!read.includes("connections")) {
    report(context, [...path, "connections"], "action_files_invalid");
    return null;
  }
  return { read, write, connections };
}

function readBoundConnections(
  context: Context,
  raw: unknown,
  path: Path,
): string[] | null {
  if (
    !Array.isArray(raw) || raw.length === 0 ||
    raw.length > MAX_STEP_BOUND_CONNECTIONS
  ) {
    report(context, path, "action_files_invalid");
    return null;
  }
  const seen = new Set<string>();
  for (const [index, item] of raw.entries()) {
    const id = typeof item === "string" ? item.toLowerCase() : undefined;
    if (!isBoundConnectionId(id) || seen.has(id)) {
      report(context, [...path, index], "action_files_invalid");
      return null;
    }
    seen.add(id);
  }
  return [...seen].sort();
}

function readOutputSlots(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowOutputSlot[] | undefined | null {
  return readSlots(
    context,
    raw,
    path,
    OUTPUT_SLOT_KEYS,
    (entry, entryPath) => {
      if (!Object.hasOwn(entry, "kind")) {
        return { name: entry["name"] as string };
      }
      const kind = entry["kind"];
      if (typeof kind !== "string" || !OUTPUT_SLOT_KIND.test(kind)) {
        report(context, [...entryPath, "kind"], "action_slots_invalid");
        return null;
      }
      return { name: entry["name"] as string, kind };
    },
  );
}

function readSlots<T>(
  context: Context,
  raw: unknown,
  path: Path,
  allowedKeys: ReadonlySet<string>,
  build: (entry: Record<string, unknown>, entryPath: Path) => T | null,
): T[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_SET_ITEMS) {
    report(context, path, "action_slots_invalid");
    return null;
  }
  const slots: T[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const entryPath = [...path, index];
    if (!isPlainObject(entry)) {
      report(context, entryPath, "action_slots_invalid");
      return null;
    }
    for (const key of Object.keys(entry)) {
      // Each reader states the keys it actually builds. A key the reader would
      // drop is refused here rather than silently discarded, so an input slot
      // carrying `kind` is an error, not a field that quietly disappears.
      if (!allowedKeys.has(key)) {
        report(context, [...entryPath, key], "action_slots_invalid");
        return null;
      }
    }
    const name = entry["name"];
    if (typeof name !== "string" || !SLOT_NAME.test(name)) {
      report(context, [...entryPath, "name"], "action_slots_invalid");
      return null;
    }
    if (seen.has(name)) {
      report(context, [...entryPath, "name"], "action_slots_invalid");
      return null;
    }
    seen.add(name);
    const built = build(entry, entryPath);
    if (built === null) return null;
    slots.push(built);
  }
  return slots;
}

function readStringSet(
  context: Context,
  raw: unknown,
  path: Path,
  max: number,
  duplicateCode: WorkflowCompilerDiagnosticCode,
  invalidCode: WorkflowCompilerDiagnosticCode,
  accept: (item: string) => boolean = () => true,
): string[] | undefined {
  if (!Array.isArray(raw) || raw.length > max) {
    report(context, path, invalidCode);
    return undefined;
  }
  const seen = new Set<string>();
  let failed = false;
  for (const item of raw) {
    if (typeof item !== "string" || !accept(item)) {
      report(context, path, invalidCode);
      failed = true;
    } else if (seen.has(item)) {
      report(context, path, duplicateCode);
      failed = true;
    } else {
      seen.add(item);
    }
  }
  if (failed) return undefined;
  const sorted = [...seen].sort();
  rememberAuthoredOrder(sorted, [...seen]);
  return sorted;
}

function readNeeds(
  context: Context,
  raw: Raw,
  path: Path,
): string[] | undefined {
  if (!Object.hasOwn(raw, "needs")) return [];
  return readStringSet(
    context,
    raw["needs"],
    [...path, "needs"],
    MAX_NEEDS,
    "needs_invalid",
    "needs_invalid",
  );
}

function readOptionalCondition(
  context: Context,
  raw: Raw,
  path: Path,
): { ok: boolean; node?: WorkflowExpressionNode } {
  if (!Object.hasOwn(raw, "if")) return { ok: true };
  const node = compileWorkflowCondition(
    raw["if"],
    [...path, "if"],
    context.collector,
  );
  return node ? { ok: true, node } : { ok: false };
}

function requireCondition(
  context: Context,
  raw: Raw,
  key: string,
  path: Path,
): WorkflowExpressionNode | undefined {
  if (!Object.hasOwn(raw, key)) {
    report(context, [...path, key], "field_missing");
    return undefined;
  }
  return compileWorkflowCondition(raw[key], [...path, key], context.collector);
}

function readId(context: Context, raw: Raw, path: Path): string | undefined {
  if (!Object.hasOwn(raw, "id")) {
    report(context, [...path, "id"], "field_missing");
    return undefined;
  }
  const id = raw["id"];
  if (typeof id !== "string") {
    report(context, [...path, "id"], "node_id_invalid");
    return undefined;
  }
  return id;
}

function shapeNodeList(
  context: Context,
  raw: unknown,
  path: Path,
  allowEmpty: boolean,
): WorkflowNode[] | undefined {
  if (!Array.isArray(raw) || (!allowEmpty && raw.length === 0)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  const nodes: WorkflowNode[] = [];
  let failed = false;
  raw.forEach((entry, index) => {
    const node = shapeNode(context, entry, [...path, index]);
    if (node) nodes.push(node);
    else failed = true;
  });
  return failed ? undefined : nodes;
}

function readLimits(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowActionNode["limits"] | null | undefined {
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return null;
  }
  checkKeys(
    context,
    raw,
    path,
    ACTION_LIMIT_KEYS,
  );
  const limits: NonNullable<WorkflowActionNode["limits"]> = {};
  let failed = false;
  if (Object.hasOwn(raw, "maxDuration")) {
    const ms = readDurationField(
      context,
      raw,
      "maxDuration",
      path,
      WORKFLOW_COMPILER_LIMITS.durationMinMs,
      WORKFLOW_COMPILER_LIMITS.durationMaxMs,
    );
    if (ms === undefined) failed = true;
    else limits.maxDurationMs = ms;
  }
  if (Object.hasOwn(raw, "maxCostUsd")) {
    if (isMicroDollars(raw["maxCostUsd"])) {
      limits.maxCostUsd = raw["maxCostUsd"] as number;
    } else {
      report(context, [...path, "maxCostUsd"], "action_limits_invalid");
      failed = true;
    }
  }
  if (Object.hasOwn(raw, "maxFindings")) {
    if (
      isInteger(raw["maxFindings"], 0, WORKFLOW_COMPILER_LIMITS.maxFindings)
    ) {
      limits.maxFindings = raw["maxFindings"];
    } else {
      report(context, [...path, "maxFindings"], "action_limits_invalid");
      failed = true;
    }
  }
  return failed ? null : limits;
}

function readRetry(
  context: Context,
  raw: unknown,
  path: Path,
  action: string,
): WorkflowActionNode["retry"] | undefined {
  if (raw === undefined) return { maxAttempts: 1, backoffMs: 0, on: [] };
  if (!isPlainObject(raw)) {
    report(context, path, "retry_invalid");
    return undefined;
  }
  checkKeys(context, raw, path, RETRY_KEYS);
  const registry = registeredActionMetadata(action);
  let failed = false;
  let maxAttempts = 1;
  if (Object.hasOwn(raw, "maxAttempts")) {
    if (
      !isInteger(
        raw["maxAttempts"],
        1,
        WORKFLOW_COMPILER_LIMITS.worstCaseAttempts,
      )
    ) {
      report(context, [...path, "maxAttempts"], "retry_invalid");
      failed = true;
    } else if (registry && raw["maxAttempts"] > registry.retry.maxAttempts) {
      report(context, [...path, "maxAttempts"], "retry_exceeds_registry");
      failed = true;
    } else {
      maxAttempts = raw["maxAttempts"];
    }
  }
  let backoffMs = 0;
  if (Object.hasOwn(raw, "backoff")) {
    const parsed = readDurationField(
      context,
      raw,
      "backoff",
      path,
      0,
      WORKFLOW_COMPILER_LIMITS.backoffMaxMs,
    );
    if (parsed === undefined) failed = true;
    else backoffMs = parsed;
  }
  let on: string[] = [];
  if (Object.hasOwn(raw, "on")) {
    const faults = readStringSet(
      context,
      raw["on"],
      [...path, "on"],
      MAX_SET_ITEMS,
      "retry_invalid",
      "retry_invalid",
    );
    if (!faults) {
      failed = true;
    } else {
      const supported: readonly string[] = registry?.retry.faults ?? [];
      for (const fault of faults) {
        if (registry && !supported.includes(fault)) {
          report(context, [...path, "on"], "retry_fault_unsupported");
          failed = true;
        }
      }
      on = faults;
    }
  }
  return failed ? undefined : { maxAttempts, backoffMs, on };
}

function rendersMocksNeed(
  action: string,
  withValue: unknown,
): readonly string[] {
  if (action !== "agent.freeform" || !isPlainObject(withValue)) return [];
  return freeformToolsRenderMocks(withValue["allowedTools"]) ? ["browser"] : [];
}

function shapeAction(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowActionNode | undefined {
  checkKeys(context, raw, path, ACTION_KEYS, NODE_PRESENTATION);
  let failed = false;
  const uses = raw["uses"];
  let action = "";
  if (typeof uses !== "string") {
    report(context, [...path, "uses"], "field_invalid");
    failed = true;
  } else if (!REGISTERED_ACTION_NAMES.has(uses)) {
    report(context, [...path, "uses"], "action_unknown");
    failed = true;
  } else {
    action = uses;
  }

  let withValue: WorkflowValueNode = {
    kind: "literal",
    value: Object.create(null),
  };
  if (Object.hasOwn(raw, "with")) {
    if (!isPlainObject(raw["with"])) {
      report(context, [...path, "with"], "field_invalid");
      failed = true;
    } else {
      const compiled = compileWorkflowValue(
        raw["with"],
        [...path, "with"],
        context.collector,
      );
      if (compiled) withValue = compiled;
      else failed = true;
    }
  }

  let agentVersionId: string | undefined;
  if (Object.hasOwn(raw, "agentVersionId")) {
    const selected = raw["agentVersionId"];
    if (typeof selected === "string" && AGENT_VERSION_ID.test(selected)) {
      agentVersionId = selected.toLowerCase();
    } else {
      report(context, [...path, "agentVersionId"], "agent_binding_invalid");
      failed = true;
    }
  }

  const registry = registeredActionMetadata(action);
  // Capabilities are registry facts, so this needs no catalog: only an action
  // that runs a model has an agent version to select. (An unknown action is
  // already reported above.)
  if (
    agentVersionId !== undefined && registry &&
    !registry.capabilities.includes("model")
  ) {
    report(
      context,
      [...path, "agentVersionId"],
      "step_agent_version_forbidden",
    );
    failed = true;
  }

  let fallbackAgentVersionId: string | undefined;
  if (Object.hasOwn(raw, "fallbackAgentVersionId")) {
    const selected = raw["fallbackAgentVersionId"];
    const where = [...path, "fallbackAgentVersionId"];
    if (typeof selected !== "string" || !AGENT_VERSION_ID.test(selected)) {
      report(context, where, "agent_binding_invalid");
      failed = true;
    } else if (registry && !registry.capabilities.includes("model")) {
      report(context, where, "step_agent_version_forbidden");
      failed = true;
    } else {
      fallbackAgentVersionId = selected.toLowerCase();
    }
  }
  let declared: string[] = [];
  if (Object.hasOwn(raw, "requires")) {
    const parsed = readStringSet(
      context,
      raw["requires"],
      [...path, "requires"],
      MAX_SET_ITEMS,
      "action_requires_invalid",
      "action_requires_invalid",
      (item) => KNOWN_CAPABILITIES.has(item),
    );
    if (parsed) declared = parsed;
    else failed = true;
  }
  const requires = [
    ...new Set([
      ...declared,
      ...(registry?.capabilities ?? []),
      ...rendersMocksNeed(action, raw["with"]),
    ]),
  ].sort();

  let checks: string[] | undefined;
  if (Object.hasOwn(raw, "checks")) {
    checks = readStringSet(
      context,
      raw["checks"],
      [...path, "checks"],
      MAX_SET_ITEMS,
      "action_checks_invalid",
      "field_invalid",
      (item) => item.length >= 1 && item.length <= 64,
    );
    if (!checks) failed = true;
  }

  // Step skills are immutable versions the step adds on top of its agent's, so
  // they are named by identifier, never by a mutable name or a path.
  const skills = readUUIDSet(
    context,
    raw["skills"],
    [...path, "skills"],
    "action_skills_invalid",
  );
  if (skills === null) failed = true;

  let role: string | undefined;
  if (Object.hasOwn(raw, "role")) {
    const declaredRole = raw["role"];
    if (typeof declaredRole === "string" && STEP_ROLE.test(declaredRole)) {
      role = declaredRole;
    } else {
      report(context, [...path, "role"], "action_role_invalid");
      failed = true;
    }
  }

  // The MCP tools the step's session may call, by reference into the workflow
  // tools section; whether each reference resolves is checked once the section
  // is read.
  let tools: string[] | undefined;
  if (Object.hasOwn(raw, "tools")) {
    tools = readStringSet(
      context,
      raw["tools"],
      [...path, "tools"],
      32,
      "action_tools_invalid",
      "action_tools_invalid",
      (item) => WORKFLOW_STEP_TOOL_REFERENCE.test(item),
    );
    if (tools === undefined) failed = true;
    else {
      tools = [...tools].sort();
      context.toolReferences?.push({
        path: [...path, "tools"],
        references: tools,
      });
    }
  }

  const inputSlots = readInputSlots(
    context,
    raw["inputs"],
    [...path, "inputs"],
  );
  if (inputSlots === null) failed = true;
  const outputSlots = readOutputSlots(
    context,
    raw["outputs"],
    [...path, "outputs"],
  );
  if (outputSlots === null) failed = true;
  if (
    outputSlots && outputSlots.length > 0 &&
    documentOutputSlot(action, outputSlots) === undefined
  ) {
    report(context, [...path, "outputs"], "action_outputs_unsaved");
    failed = true;
  }
  const files = readStepFiles(context, raw["files"], [...path, "files"]);
  if (files === null) failed = true;
  const sealedFiles = readSealed(context, raw, files, path, action);
  if (sealedFiles === null) failed = true;
  const workspace = readStepWorkspace(
    context,
    raw["workspace"],
    [...path, "workspace"],
  );
  if (workspace === null) failed = true;
  else if (
    workspace?.access === "write" &&
    (requires.includes("reviewer") || role === "reviewer")
  ) {
    report(
      context,
      [...path, "workspace", "access"],
      "action_workspace_reviewer_write",
    );
    failed = true;
  }

  let limits: WorkflowActionNode["limits"];
  if (Object.hasOwn(raw, "limits")) {
    const parsed = readLimits(context, raw["limits"], [...path, "limits"]);
    if (parsed === null) failed = true;
    else limits = parsed;
  }

  let timeoutMs: number | undefined;
  if (Object.hasOwn(raw, "timeout")) {
    timeoutMs = readDurationField(
      context,
      raw,
      "timeout",
      path,
      WORKFLOW_COMPILER_LIMITS.durationMinMs,
      WORKFLOW_COMPILER_LIMITS.durationMaxMs,
    );
    if (timeoutMs === undefined) failed = true;
  } else {
    timeoutMs = Math.min(
      WORKFLOW_COMPILER_LIMITS.defaultActionTimeoutMs,
      limits?.maxDurationMs ?? WORKFLOW_COMPILER_LIMITS.defaultActionTimeoutMs,
    );
  }

  const retry = readRetry(context, raw["retry"], [...path, "retry"], action);
  if (!retry) failed = true;

  let effectKey: WorkflowActionNode["effectKey"];
  if (Object.hasOwn(raw, "effectKey")) {
    effectKey = compileWorkflowEffectKey(
      raw["effectKey"],
      [...path, "effectKey"],
      context.collector,
    );
    if (!effectKey) failed = true;
  }

  if (failed || timeoutMs === undefined || !retry) return undefined;
  const node: WorkflowActionNode = {
    kind: "action",
    id,
    needs,
    action,
    with: withValue,
    requires,
    timeoutMs,
    retry,
  };
  if (condition) node.if = condition;
  if (agentVersionId) node.agentVersionId = agentVersionId;
  if (fallbackAgentVersionId) {
    node.fallbackAgentVersionId = fallbackAgentVersionId;
  }
  if (skills) node.skills = skills;
  if (role) node.role = role;
  if (tools && tools.length > 0) node.tools = tools;
  if (inputSlots) node.inputs = inputSlots;
  if (outputSlots) node.outputs = outputSlots;
  if (sealedFiles) node.files = sealedFiles;
  else if (files) node.files = files;
  if (workspace) node.workspace = workspace;
  if (checks) node.checks = checks;
  if (effectKey) node.effectKey = effectKey;
  if (limits) node.limits = limits;
  return node;
}

function shapeSequence(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowSequenceNode | undefined {
  checkKeys(
    context,
    raw,
    path,
    SEQUENCE_KEYS,
    NODE_PRESENTATION,
  );
  const steps = shapeNodeList(context, raw["steps"], [...path, "steps"], false);
  if (!steps) return undefined;
  const node: WorkflowSequenceNode = { kind: "sequence", id, needs, steps };
  if (condition) node.if = condition;
  return node;
}

function shapeBranch(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowBranchNode | undefined {
  checkKeys(
    context,
    raw,
    path,
    BRANCH_NODE_KEYS,
    NODE_PRESENTATION,
  );
  const body = raw["branch"];
  const bodyPath = [...path, "branch"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "field_invalid");
    return undefined;
  }
  checkKeys(
    context,
    body,
    bodyPath,
    BRANCH_BODY_KEYS,
  );
  let failed = false;
  const when = requireCondition(context, body, "when", bodyPath);
  if (!when) failed = true;
  let thenSteps: WorkflowNode[] | undefined;
  if (!Object.hasOwn(body, "then")) {
    report(context, [...bodyPath, "then"], "field_missing");
    failed = true;
  } else {
    thenSteps = shapeNodeList(
      context,
      body["then"],
      [...bodyPath, "then"],
      false,
    );
    if (!thenSteps) failed = true;
  }
  let elseSteps: WorkflowNode[] = [];
  if (Object.hasOwn(body, "else")) {
    const parsed = shapeNodeList(
      context,
      body["else"],
      [...bodyPath, "else"],
      true,
    );
    if (parsed) elseSteps = parsed;
    else failed = true;
  }
  const outputs: WorkflowBranchNode["outputs"] = Object.create(null);
  if (Object.hasOwn(body, "outputs")) {
    const outputsPath = [...bodyPath, "outputs"];
    const rawOutputs = body["outputs"];
    if (!isPlainObject(rawOutputs)) {
      report(context, outputsPath, "field_invalid");
      failed = true;
    } else {
      for (const name of Object.keys(rawOutputs)) {
        if (!OUTPUT_NAME.test(name)) {
          report(context, outputsPath, "output_name_invalid");
          failed = true;
          continue;
        }
        const entryPath = [...outputsPath, name];
        const entry = rawOutputs[name];
        if (!isPlainObject(entry)) {
          report(context, entryPath, "field_invalid");
          failed = true;
          continue;
        }
        checkKeys(context, entry, entryPath, BRANCH_ARM_KEYS);
        if (!Object.hasOwn(entry, "then") && !Object.hasOwn(entry, "else")) {
          report(context, entryPath, "branch_outputs_invalid");
          failed = true;
          continue;
        }
        const output: WorkflowBranchNode["outputs"][string] = {};
        for (const arm of ["then", "else"] as const) {
          if (!Object.hasOwn(entry, arm)) continue;
          const value = compileWorkflowValue(
            entry[arm],
            [...entryPath, arm],
            context.collector,
          );
          if (value) output[arm] = value;
          else failed = true;
        }
        outputs[name] = output;
      }
    }
  }
  if (failed || !when || !thenSteps) return undefined;
  const node: WorkflowBranchNode = {
    kind: "branch",
    id,
    needs,
    when,
    then: thenSteps,
    else: elseSteps,
    outputs,
  };
  if (condition) node.if = condition;
  return node;
}

function shapeSeed(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowRepeatSeed | undefined {
  if (!isPlainObject(raw)) {
    report(context, path, "repeat_seed_invalid");
    return undefined;
  }
  const keys = Object.keys(raw);
  if (keys.length === 1 && keys[0] === "currentCandidate") {
    const value = compileWorkflowValue(
      raw["currentCandidate"],
      [...path, "currentCandidate"],
      context.collector,
    );
    return value ? { form: "mapping", currentCandidate: value } : undefined;
  }
  if (
    keys.length === 2 && Object.hasOwn(raw, "steps") &&
    Object.hasOwn(raw, "outputs")
  ) {
    const outputs = raw["outputs"];
    const outputsKeys = isPlainObject(outputs) ? Object.keys(outputs) : [];
    if (
      !Array.isArray(raw["steps"]) || raw["steps"].length === 0 ||
      !isPlainObject(outputs) || outputsKeys.length !== 1 ||
      outputsKeys[0] !== "currentCandidate"
    ) {
      report(context, path, "repeat_seed_invalid");
      return undefined;
    }
    const steps = shapeNodeList(
      context,
      raw["steps"],
      [...path, "steps"],
      false,
    );
    const value = compileWorkflowValue(
      outputs["currentCandidate"],
      [...path, "outputs", "currentCandidate"],
      context.collector,
    );
    return steps && value
      ? { form: "sequence", steps, currentCandidate: value }
      : undefined;
  }
  report(context, path, "repeat_seed_invalid");
  return undefined;
}

function shapeRepeat(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowRepeatNode | undefined {
  checkKeys(
    context,
    raw,
    path,
    REPEAT_NODE_KEYS,
    NODE_PRESENTATION,
  );
  const body = raw["repeat"];
  const bodyPath = [...path, "repeat"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "field_invalid");
    return undefined;
  }
  checkKeys(
    context,
    body,
    bodyPath,
    REPEAT_BODY_KEYS,
  );
  let failed = false;
  let max = 0;
  if (!Object.hasOwn(body, "max")) {
    report(context, [...bodyPath, "max"], "field_missing");
    failed = true;
  } else if (!isInteger(body["max"], 1, WORKFLOW_COMPILER_LIMITS.repeatMax)) {
    report(context, [...bodyPath, "max"], "repeat_max_invalid");
    failed = true;
  } else {
    max = body["max"];
  }
  let min: number | undefined;
  let allow: number | undefined;
  if (Object.hasOwn(body, "min")) {
    if (max > 0 && isInteger(body["min"], 1, max)) {
      min = body["min"];
    } else if (max > 0) {
      report(context, [...bodyPath, "min"], "repeat_min_invalid");
      failed = true;
    }
  }
  if (Object.hasOwn(body, "allow")) {
    if (max > 0 && isInteger(body["allow"], min ?? 1, max)) {
      allow = body["allow"];
    } else if (max > 0) {
      report(context, [...bodyPath, "allow"], "repeat_allow_invalid");
      failed = true;
    }
  }
  let seed: WorkflowRepeatSeed | undefined;
  if (!Object.hasOwn(body, "seed")) {
    report(context, [...bodyPath, "seed"], "field_missing");
    failed = true;
  } else {
    seed = shapeSeed(context, body["seed"], [...bodyPath, "seed"]);
    if (!seed) failed = true;
  }
  const until = requireCondition(context, body, "until", bodyPath);
  if (!until) failed = true;
  let steps: WorkflowNode[] | undefined;
  if (!Object.hasOwn(body, "steps")) {
    report(context, [...bodyPath, "steps"], "field_missing");
    failed = true;
  } else {
    steps = shapeNodeList(
      context,
      body["steps"],
      [...bodyPath, "steps"],
      false,
    );
    if (!steps) failed = true;
  }
  let currentCandidate: WorkflowValueNode | undefined;
  const outputs = body["outputs"];
  const outputsPath = [...bodyPath, "outputs"];
  if (
    !isPlainObject(outputs) || Object.keys(outputs).length !== 1 ||
    !Object.hasOwn(outputs, "currentCandidate")
  ) {
    report(context, outputsPath, "repeat_outputs_invalid");
    failed = true;
  } else {
    currentCandidate = compileWorkflowValue(
      outputs["currentCandidate"],
      [...outputsPath, "currentCandidate"],
      context.collector,
    );
    if (!currentCandidate) failed = true;
  }
  if (failed || !seed || !until || !steps || !currentCandidate) {
    return undefined;
  }
  const node: WorkflowRepeatNode = {
    kind: "repeat",
    id,
    needs,
    max,
    seed,
    until,
    steps,
    currentCandidate,
  };
  if (min !== undefined) node.min = min;
  if (allow !== undefined) node.allow = allow;
  if (condition) node.if = condition;
  return node;
}

function shapeForEach(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowForEachNode | undefined {
  checkKeys(context, raw, path, FOR_EACH_NODE_KEYS, NODE_PRESENTATION);
  const body = raw["forEach"];
  const bodyPath = [...path, "forEach"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "field_invalid");
    return undefined;
  }
  checkKeys(context, body, bodyPath, FOR_EACH_BODY_KEYS);
  let failed = false;
  let items: WorkflowValueNode | undefined;
  if (!Object.hasOwn(body, "items")) {
    report(context, [...bodyPath, "items"], "field_missing");
    failed = true;
  } else {
    items = compileWorkflowValue(
      body["items"],
      [...bodyPath, "items"],
      context.collector,
    );
    if (!items) failed = true;
  }
  let max = 0;
  if (!Object.hasOwn(body, "max")) {
    report(context, [...bodyPath, "max"], "field_missing");
    failed = true;
  } else if (!isInteger(body["max"], 1, WORKFLOW_COMPILER_LIMITS.forEachMax)) {
    report(context, [...bodyPath, "max"], "for_each_max_invalid");
    failed = true;
  } else {
    max = body["max"];
  }
  let maxConcurrency = 1;
  if (Object.hasOwn(body, "maxConcurrency")) {
    if (!isInteger(body["maxConcurrency"], 1, max || 1)) {
      report(
        context,
        [...bodyPath, "maxConcurrency"],
        "parallel_concurrency_invalid",
      );
      failed = true;
    } else {
      maxConcurrency = body["maxConcurrency"];
    }
  }
  let as = "";
  if (!Object.hasOwn(body, "as")) {
    report(context, [...bodyPath, "as"], "field_missing");
    failed = true;
  } else if (typeof body["as"] !== "string" || !FOR_EACH_AS.test(body["as"])) {
    report(context, [...bodyPath, "as"], "for_each_as_invalid");
    failed = true;
  } else {
    as = body["as"];
  }
  let steps: WorkflowNode[] | undefined;
  if (!Object.hasOwn(body, "steps")) {
    report(context, [...bodyPath, "steps"], "field_missing");
    failed = true;
  } else {
    steps = shapeNodeList(
      context,
      body["steps"],
      [...bodyPath, "steps"],
      false,
    );
    if (!steps) failed = true;
  }
  const collect: Record<string, WorkflowValueNode> = Object.create(null);
  if (Object.hasOwn(body, "collect")) {
    const rawCollect = body["collect"];
    const collectPath = [...bodyPath, "collect"];
    if (!isPlainObject(rawCollect)) {
      report(context, collectPath, "field_invalid");
      failed = true;
    } else {
      for (const name of Object.keys(rawCollect)) {
        if (!OUTPUT_NAME.test(name)) {
          report(context, collectPath, "output_name_invalid");
          failed = true;
          continue;
        }
        const value = compileWorkflowValue(
          rawCollect[name],
          [...collectPath, name],
          context.collector,
        );
        if (value) collect[name] = value;
        else failed = true;
      }
    }
  }
  if (failed || !items || !steps) return undefined;
  const node: WorkflowForEachNode = {
    kind: "forEach",
    id,
    needs,
    items,
    max,
    maxConcurrency,
    as,
    steps,
    collect,
  };
  if (condition) node.if = condition;
  return node;
}

function readRouteExits(
  context: Context,
  raw: unknown,
  path: Path,
): string[] | undefined {
  if (
    !Array.isArray(raw) || raw.length === 0 ||
    raw.length > WORKFLOW_COMPILER_LIMITS.routeExits ||
    raw.some((exit) =>
      typeof exit !== "string" || !ROUTE_ID.test(exit) ||
      ROUTE_RESERVED_IDS.has(exit)
    ) ||
    new Set(raw).size !== raw.length
  ) {
    report(context, path, "route_exits_invalid");
    return undefined;
  }
  return [...(raw as string[])].sort();
}

function readRouteGates(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowRouteGate[] | undefined {
  const limit = WORKFLOW_COMPILER_LIMITS.routeSeats +
    WORKFLOW_COMPILER_LIMITS.routeExits;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > limit) {
    report(context, path, "route_gate_invalid");
    return undefined;
  }
  const gates: WorkflowRouteGate[] = [];
  let failed = false;
  raw.forEach((entry, index) => {
    const gatePath = [...path, index];
    if (!isPlainObject(entry)) {
      report(context, gatePath, "route_gate_invalid");
      failed = true;
      return;
    }
    checkKeys(context, entry, gatePath, ROUTE_GATE_KEYS);
    const { to, after } = entry;
    if (
      typeof to !== "string" || !ROUTE_ID.test(to) ||
      !Array.isArray(after) || after.length === 0 ||
      after.length > WORKFLOW_COMPILER_LIMITS.routeSeats ||
      after.some((seat) => typeof seat !== "string" || !ROUTE_ID.test(seat)) ||
      new Set(after).size !== after.length || after.includes(to)
    ) {
      report(context, gatePath, "route_gate_invalid");
      failed = true;
      return;
    }
    gates.push({ to, after: [...(after as string[])] });
  });
  if (failed) return undefined;
  if (new Set(gates.map((gate) => gate.to)).size !== gates.length) {
    report(context, path, "route_gate_invalid");
    return undefined;
  }
  return gates;
}

function readRouteCounterLimits(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowRouteCounterLimit[] | undefined {
  if (
    !Array.isArray(raw) || raw.length === 0 ||
    raw.length > WORKFLOW_COMPILER_LIMITS.routeCounterLimits
  ) {
    report(context, path, "route_limit_invalid");
    return undefined;
  }
  const limits: WorkflowRouteCounterLimit[] = [];
  let failed = false;
  raw.forEach((entry, index) => {
    const limitPath = [...path, index];
    if (!isPlainObject(entry)) {
      report(context, limitPath, "route_limit_invalid");
      failed = true;
      return;
    }
    checkKeys(context, entry, limitPath, ROUTE_COUNTER_LIMIT_KEYS);
    const { counter, max, seats } = entry;
    if (!isWorkflowCounterKey(counter)) {
      report(context, [...limitPath, "counter"], "route_counter_invalid");
      failed = true;
      return;
    }
    if (
      !isInteger(max, 1, WORKFLOW_COMPILER_LIMITS.routeCounterMax) ||
      !Array.isArray(seats) || seats.length === 0 ||
      seats.length > WORKFLOW_COMPILER_LIMITS.routeSeats ||
      seats.some((seat) => typeof seat !== "string" || !ROUTE_ID.test(seat)) ||
      new Set(seats).size !== seats.length
    ) {
      report(context, limitPath, "route_limit_invalid");
      failed = true;
      return;
    }
    limits.push({ counter, max, seats: [...(seats as string[])] });
  });
  if (failed) return undefined;
  if (new Set(limits.map((limit) => limit.counter)).size !== limits.length) {
    report(context, path, "route_counter_invalid");
    return undefined;
  }
  return limits;
}

function checkRouteCounterSeats(
  context: Context,
  bodyPath: Path,
  node: WorkflowRouteNode,
): boolean {
  const seats = new Set(node.seats.map((seat) => seat.step.id));
  let failed = false;
  (node.counterLimits ?? []).forEach((limit, index) => {
    if (limit.seats.some((seat) => !seats.has(seat))) {
      report(
        context,
        [...bodyPath, "counterLimits", index, "seats"],
        "route_limit_invalid",
      );
      failed = true;
    }
  });
  return !failed;
}

function checkRouteGates(
  context: Context,
  bodyPath: Path,
  node: WorkflowRouteNode,
): boolean {
  const gates = node.gates ?? [];
  const seats = new Set(node.seats.map((seat) => seat.step.id));
  const exits = new Set(node.exits);
  let failed = false;
  gates.forEach((gate, index) => {
    const unknown = !seats.has(gate.to) && !exits.has(gate.to) ||
      gate.after.some((seat) => !seats.has(seat));
    if (unknown) {
      report(context, [...bodyPath, "gates", index], "route_gate_invalid");
      failed = true;
    }
  });
  if (failed) return false;
  const needs = new Map(gates.map((gate) => [gate.to, gate.after]));
  const settled = new Set<string>();
  const walking = new Set<string>();
  const loops = (seat: string): boolean => {
    if (walking.has(seat)) return true;
    if (settled.has(seat)) return false;
    walking.add(seat);
    const cyclic = (needs.get(seat) ?? []).some(loops);
    walking.delete(seat);
    settled.add(seat);
    return cyclic;
  };
  gates.forEach((gate, index) => {
    if (loops(gate.to)) {
      report(context, [...bodyPath, "gates", index], "route_gate_cycle");
      failed = true;
    }
  });
  return !failed;
}

function shapeRouteSeat(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowRouteSeat | undefined {
  if (!isPlainObject(raw)) {
    report(context, path, "route_shape_invalid");
    return undefined;
  }
  checkKeys(context, raw, path, ROUTE_SEAT_KEYS, NODE_PRESENTATION);
  let failed = false;
  const id = readId(context, raw, path);
  if (id !== undefined && !ROUTE_ID.test(id)) {
    report(context, [...path, "id"], "node_id_invalid");
    failed = true;
  }
  if (id === undefined) failed = true;
  let handsTo: string[] | undefined;
  if (!Object.hasOwn(raw, "handsTo")) {
    report(context, [...path, "handsTo"], "field_missing");
    failed = true;
  } else {
    const targets = raw["handsTo"];
    if (
      !Array.isArray(targets) || targets.length === 0 ||
      targets.length >
        WORKFLOW_COMPILER_LIMITS.routeSeats +
          WORKFLOW_COMPILER_LIMITS.routeExits ||
      targets.some((target) =>
        typeof target !== "string" || !ROUTE_ID.test(target)
      ) ||
      new Set(targets).size !== targets.length
    ) {
      report(context, [...path, "handsTo"], "route_shape_invalid");
      failed = true;
    } else {
      handsTo = targets as string[];
    }
  }
  let capacity: number | undefined;
  if (Object.hasOwn(raw, "capacity")) {
    const authored = raw["capacity"];
    if (
      typeof authored !== "number" || !Number.isInteger(authored) ||
      authored < 1 || authored > WORKFLOW_COMPILER_LIMITS.routeSeatCapacity
    ) {
      report(context, [...path, "capacity"], "route_shape_invalid");
      failed = true;
    } else {
      capacity = authored;
    }
  }
  const calls = Object.hasOwn(raw, "call");
  if (calls && (Object.hasOwn(raw, "uses") || Object.hasOwn(raw, "with"))) {
    report(context, path, "route_shape_invalid");
    failed = true;
  } else if (!calls && !Object.hasOwn(raw, "uses")) {
    report(context, [...path, "uses"], "field_missing");
    failed = true;
  }
  const childRun = calls && !failed
    ? shapeSeatCall(context, raw["call"], [...path, "call"])
    : undefined;
  if (calls && !childRun) failed = true;
  if (failed || id === undefined || !handsTo) return undefined;
  const action: Raw = Object.create(null);
  for (const key of Object.keys(raw)) {
    if (
      key !== "handsTo" && key !== "capacity" && key !== "call" &&
      !ROUTE_SEAT_OMITTED.has(key)
    ) {
      action[key] = raw[key];
    }
  }
  if (childRun) {
    action["uses"] = WORKFLOW_CHILD_RUN_ACTION;
    action["with"] = childRun;
  }
  action["role"] = id;
  const step = shapeAction(context, action, path, id, [], undefined);
  if (!step) return undefined;
  if (continuesOnRequestChanges(raw)) {
    report(
      context,
      [...path, "with", "onRequestChanges"],
      "route_seat_changes_continue",
    );
    return undefined;
  }
  context.locations.set(step, path);
  return {
    handsTo: [...handsTo].sort(),
    ...(capacity === undefined ? {} : { capacity }),
    step,
  };
}

function shapeSeatCall(
  context: Context,
  body: unknown,
  bodyPath: Path,
): Raw | undefined {
  if (!isPlainObject(body)) {
    report(context, bodyPath, "call_shape_invalid");
    return undefined;
  }
  checkKeys(context, body, bodyPath, CALL_BODY_KEYS);
  let failed = false;
  const version = body["workflow"];
  if (typeof version !== "string" || !UUID_TEXT.test(version)) {
    report(context, [...bodyPath, "workflow"], "call_shape_invalid");
    failed = true;
  }
  const given = Object.hasOwn(body, "with") ? body["with"] : {};
  if (!isPlainObject(given)) {
    report(context, [...bodyPath, "with"], "call_shape_invalid");
    failed = true;
  } else if (Object.keys(given).some((name) => !INPUT_NAME.test(name))) {
    report(context, [...bodyPath, "with"], "call_input_unknown");
    failed = true;
  }
  if (failed) return undefined;
  const fields = given as Raw;
  const handoff = Object.keys(fields).filter((name) =>
    fields[name] === SEAT_HANDOFF_REFERENCE
  );
  const passed: Raw = Object.create(null);
  for (const name of Object.keys(fields)) {
    if (!handoff.includes(name)) passed[name] = fields[name];
  }
  return {
    version: (version as string).toLowerCase(),
    with: passed,
    ...(handoff.length === 0 ? {} : { handoff }),
  };
}

const SEAT_HANDOFF_REFERENCE = "$handoff.summary";

function continuesOnRequestChanges(raw: Raw): boolean {
  const settings = raw["with"];
  return raw["uses"] === "human.approval" && isPlainObject(settings) &&
    settings["onRequestChanges"] === "continue";
}

function checkRouteGraph(
  context: Context,
  bodyPath: Path,
  node: WorkflowRouteNode,
  handsToOrder: ReadonlyMap<WorkflowRouteSeat, readonly string[]>,
  escalationAuthored: boolean,
): boolean {
  let failed = false;
  const seats = new Map(node.seats.map((seat) => [seat.step.id, seat]));
  const exits = new Set(node.exits);
  node.seats.forEach((seat, index) => {
    if (exits.has(seat.step.id)) {
      report(
        context,
        [...bodyPath, "seats", index, "id"],
        "route_name_conflict",
      );
      failed = true;
    }
    const authored = handsToOrder.get(seat) ?? seat.handsTo;
    authored.forEach((target, position) => {
      if (!seats.has(target) && !exits.has(target)) {
        report(
          context,
          [...bodyPath, "seats", index, "handsTo", position],
          "route_target_unknown",
        );
        failed = true;
      }
    });
  });
  for (const key of ["entry", "escalation"] as const) {
    if (key === "escalation" && !escalationAuthored) continue;
    if (!seats.has(node[key])) {
      report(context, [...bodyPath, key], "route_seat_unknown");
      failed = true;
    }
  }
  if (failed) return false;
  const reached = new Set<string>([node.entry]);
  const pending = [node.entry];
  let exitReached = false;
  while (pending.length > 0) {
    const seat = seats.get(pending.pop()!)!;
    for (const target of [...seat.handsTo, node.escalation]) {
      if (exits.has(target)) exitReached = true;
      else if (!reached.has(target)) {
        reached.add(target);
        pending.push(target);
      }
    }
  }
  node.seats.forEach((seat, index) => {
    if (!reached.has(seat.step.id)) {
      report(context, [...bodyPath, "seats", index], "route_seat_unreachable");
      failed = true;
    }
  });
  if (!exitReached) {
    report(context, bodyPath, "route_exit_unreachable");
    failed = true;
  }
  return !failed;
}

function shapeRoute(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowRouteNode | undefined {
  checkKeys(context, raw, path, ROUTE_NODE_KEYS, NODE_PRESENTATION);
  const body = raw["route"];
  const bodyPath = [...path, "route"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "route_shape_invalid");
    return undefined;
  }
  checkKeys(context, body, bodyPath, ROUTE_BODY_KEYS);
  let failed = false;
  let maxHops = 0;
  if (!Object.hasOwn(body, "maxHops")) {
    report(context, [...bodyPath, "maxHops"], "field_missing");
    failed = true;
  } else if (
    !isInteger(body["maxHops"], 1, WORKFLOW_COMPILER_LIMITS.routeMaxHops)
  ) {
    report(context, [...bodyPath, "maxHops"], "route_max_hops_invalid");
    failed = true;
  } else {
    maxHops = body["maxHops"];
  }
  let maxPingPong: number | undefined;
  if (Object.hasOwn(body, "maxPingPong")) {
    if (
      !isInteger(body["maxPingPong"], 1, WORKFLOW_COMPILER_LIMITS.routeMaxHops)
    ) {
      report(context, [...bodyPath, "maxPingPong"], "route_ping_pong_invalid");
      failed = true;
    } else maxPingPong = body["maxPingPong"];
  }
  let gates: WorkflowRouteGate[] | undefined;
  if (Object.hasOwn(body, "gates")) {
    gates = readRouteGates(context, body["gates"], [...bodyPath, "gates"]);
    if (!gates) failed = true;
  }
  let maxActiveItems: number | undefined;
  if (Object.hasOwn(body, "maxActiveItems")) {
    if (
      !isInteger(
        body["maxActiveItems"],
        1,
        WORKFLOW_COMPILER_LIMITS.routeActiveItems,
      )
    ) {
      report(context, [...bodyPath, "maxActiveItems"], "route_limit_invalid");
      failed = true;
    } else maxActiveItems = body["maxActiveItems"];
  }
  let maxSessions: number | undefined;
  if (Object.hasOwn(body, "maxSessions")) {
    if (
      !isInteger(body["maxSessions"], 1, WORKFLOW_COMPILER_LIMITS.routeSessions)
    ) {
      report(context, [...bodyPath, "maxSessions"], "route_limit_invalid");
      failed = true;
    } else maxSessions = body["maxSessions"];
  }
  let counterLimits: WorkflowRouteCounterLimit[] | undefined;
  if (Object.hasOwn(body, "counterLimits")) {
    counterLimits = readRouteCounterLimits(
      context,
      body["counterLimits"],
      [...bodyPath, "counterLimits"],
    );
    if (!counterLimits) failed = true;
  }
  let exits: string[] | undefined;
  if (!Object.hasOwn(body, "exits")) {
    report(context, [...bodyPath, "exits"], "field_missing");
    failed = true;
  } else {
    exits = readRouteExits(context, body["exits"], [...bodyPath, "exits"]);
    if (!exits) failed = true;
  }
  const names: Partial<Record<"entry" | "escalation", string>> = {};
  for (const key of ["entry", "escalation"] as const) {
    if (!Object.hasOwn(body, key)) {
      if (key === "entry") {
        report(context, [...bodyPath, key], "field_missing");
        failed = true;
      }
      continue;
    }
    const value = body[key];
    if (typeof value !== "string") {
      report(context, [...bodyPath, key], "route_shape_invalid");
      failed = true;
    } else names[key] = value;
  }
  const seats: WorkflowRouteSeat[] = [];
  const handsToOrder = new Map<WorkflowRouteSeat, readonly string[]>();
  const rawSeats = body["seats"];
  if (!Object.hasOwn(body, "seats")) {
    report(context, [...bodyPath, "seats"], "field_missing");
    failed = true;
  } else if (!Array.isArray(rawSeats)) {
    report(context, [...bodyPath, "seats"], "route_shape_invalid");
    failed = true;
  } else if (
    rawSeats.length === 0 ||
    rawSeats.length > WORKFLOW_COMPILER_LIMITS.routeSeats
  ) {
    report(context, [...bodyPath, "seats"], "route_seats_invalid");
    failed = true;
  } else {
    rawSeats.forEach((entry, index) => {
      const seatPath = [...bodyPath, "seats", index];
      const seat = shapeRouteSeat(context, entry, seatPath);
      if (!seat) {
        failed = true;
        return;
      }
      seats.push(seat);
      const authored = (entry as Raw)["handsTo"] as string[];
      handsToOrder.set(seat, authored);
    });
  }
  if (
    maxHops > 0 && seats.length > 0 &&
    seats.length * routeVisits(maxHops, seats.length) >
      WORKFLOW_COMPILER_LIMITS.expandedSteps
  ) {
    report(context, [...bodyPath, "maxHops"], "route_expansion_exceeded");
    failed = true;
  }
  if (failed || !exits || names.entry === undefined) return undefined;
  const node: WorkflowRouteNode = {
    kind: "route",
    id,
    needs,
    entry: names.entry,
    escalation: names.escalation ?? names.entry,
    maxHops,
    exits,
    seats,
  };
  if (maxPingPong !== undefined) node.maxPingPong = maxPingPong;
  if (gates !== undefined) node.gates = gates;
  if (maxActiveItems !== undefined) node.maxActiveItems = maxActiveItems;
  if (maxSessions !== undefined) node.maxSessions = maxSessions;
  if (counterLimits !== undefined) node.counterLimits = counterLimits;
  if (
    !checkRouteGraph(
      context,
      bodyPath,
      node,
      handsToOrder,
      names.escalation !== undefined,
    )
  ) return undefined;
  if (!checkRouteGates(context, bodyPath, node)) return undefined;
  if (!checkRouteCounterSeats(context, bodyPath, node)) return undefined;
  if (condition) node.if = condition;
  return node;
}

/**
 * A call to a published workflow version (#418). It is shaped to a call node
 * here and replaced by the child's steps right after, before any other pass
 * sees the document, so nothing downstream knows a call existed.
 */
function shapeCall(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowNode | undefined {
  checkKeys(context, raw, path, CALL_NODE_KEYS, NODE_PRESENTATION);
  const body = raw["call"];
  const bodyPath = [...path, "call"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "call_shape_invalid");
    return undefined;
  }
  checkKeys(context, body, bodyPath, CALL_BODY_KEYS);
  let failed = false;
  const version = body["workflow"];
  if (typeof version !== "string" || !UUID_TEXT.test(version)) {
    report(context, [...bodyPath, "workflow"], "call_shape_invalid");
    failed = true;
  }
  const bindings: Record<string, WorkflowValueNode> = Object.create(null);
  if (Object.hasOwn(body, "with")) {
    const given = body["with"];
    if (!isPlainObject(given)) {
      report(context, [...bodyPath, "with"], "call_shape_invalid");
      failed = true;
    } else {
      for (const name of Object.keys(given)) {
        if (!INPUT_NAME.test(name)) {
          report(context, [...bodyPath, "with"], "call_input_unknown");
          failed = true;
          continue;
        }
        const value = compileWorkflowValue(
          given[name],
          [...bodyPath, "with", name],
          context.collector,
        );
        if (value) bindings[name] = value;
        else failed = true;
      }
    }
  }
  if (failed) return undefined;
  const node: WorkflowCallNode = {
    kind: "call",
    id,
    needs,
    workflow: (version as string).toLowerCase(),
    with: bindings,
  };
  if (condition) node.if = condition;
  // The call node is replaced before the document is validated, so it never
  // reaches the compiled schema; the cast keeps the union closed everywhere else.
  return node as unknown as WorkflowNode;
}

/**
 * A workflow's declared outputs: a name mapped to a `$step` reference. They are
 * what a caller can read from this workflow; the reference itself is checked
 * with the rest of the flow.
 */
function shapeOutputs(
  context: Context,
  raw: unknown,
): WorkflowSemanticDocument["outputs"] | undefined {
  const path: Path = ["outputs"];
  if (!isPlainObject(raw)) {
    report(context, path, "workflow_outputs_invalid");
    return undefined;
  }
  const outputs: NonNullable<WorkflowSemanticDocument["outputs"]> = Object
    .create(null);
  let failed = false;
  for (const name of Object.keys(raw)) {
    const text = raw[name];
    const parsed = typeof text === "string"
      ? parseReferenceText(text)
      : undefined;
    if (
      !OUTPUT_NAME.test(name) || !parsed || !parsed.ok ||
      parsed.root !== "step"
    ) {
      report(context, path, "workflow_outputs_invalid");
      failed = true;
      continue;
    }
    outputs[name] = { kind: "ref", root: "step", path: parsed.path };
  }
  return failed ? undefined : outputs;
}

function shapeWait(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowWaitNode | undefined {
  checkKeys(
    context,
    raw,
    path,
    WAIT_NODE_KEYS,
    NODE_PRESENTATION,
  );
  const body = raw["wait"];
  const bodyPath = [...path, "wait"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "wait_shape_invalid");
    return undefined;
  }
  const hasDuration = Object.hasOwn(body, "duration");
  const hasEvent = Object.hasOwn(body, "event");
  const min = WORKFLOW_COMPILER_LIMITS.durationMinMs;
  const max = WORKFLOW_COMPILER_LIMITS.durationMaxMs;
  let wait: WorkflowWaitNode["wait"] | undefined;
  if (Object.hasOwn(body, "until")) {
    const until = readWaitUntil(body);
    if (until === undefined) {
      report(context, [...bodyPath, "until"], "wait_shape_invalid");
    } else if (Object.keys(body).length !== 1) {
      report(context, bodyPath, "wait_shape_invalid");
    } else {
      wait = { kind: "duration", durationMs: max, until };
    }
  } else if (hasDuration && !hasEvent && Object.keys(body).length === 1) {
    const durationMs = readDurationField(
      context,
      body,
      "duration",
      bodyPath,
      min,
      max,
    );
    if (durationMs !== undefined) wait = { kind: "duration", durationMs };
  } else if (hasEvent && !hasDuration) {
    const keys = Object.keys(body);
    if (body["event"] === HUMAN_APPROVAL_COMPILER_EVENT) {
      report(context, [...bodyPath, "event"], "approval_wait_use_step");
    } else if (keys.some((key) => key !== "event" && key !== "timeout")) {
      report(context, bodyPath, "wait_shape_invalid");
    } else if (
      typeof body["event"] !== "string" || !EVENT_NAME.test(body["event"])
    ) {
      report(context, [...bodyPath, "event"], "wait_shape_invalid");
    } else if (!Object.hasOwn(body, "timeout")) {
      report(context, bodyPath, "wait_timeout_required");
    } else {
      const timeoutMs = readDurationField(
        context,
        body,
        "timeout",
        bodyPath,
        min,
        max,
      );
      if (timeoutMs !== undefined) {
        wait = { kind: "event", event: body["event"], timeoutMs };
      }
    }
  } else {
    report(context, bodyPath, "wait_shape_invalid");
  }
  if (!wait) return undefined;
  const node: WorkflowWaitNode = { kind: "wait", id, needs, wait };
  if (condition) node.if = condition;
  return node;
}

function readWaitUntil(body: Raw): string | undefined {
  const value = body["until"];
  if (typeof value !== "string" || !WAIT_UNTIL.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function switchArm(
  context: Context,
  armPath: Path,
  arm: Readonly<{
    switchId: string;
    armId: string;
    guard: WorkflowExpressionNode;
    reason: string;
    steps: WorkflowNode[];
  }>,
): WorkflowBranchNode | undefined {
  const decision = shapeNode(context, {
    id: SWITCH_DECISION_STEP,
    uses: WORKFLOW_DECISION_ACTION,
    with: {
      step: arm.switchId,
      matched: arm.armId,
      reason: arm.reason,
    },
  }, armPath);
  if (!decision) return undefined;
  const node: WorkflowBranchNode = {
    kind: "branch",
    id: arm.armId,
    needs: [],
    when: arm.guard,
    then: [decision, ...arm.steps],
    else: [],
    outputs: Object.create(null),
  };
  context.locations.set(node, armPath);
  return node;
}

function shapeSwitch(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowSequenceNode | undefined {
  checkKeys(context, raw, path, SWITCH_NODE_KEYS, NODE_PRESENTATION);
  const body = raw["switch"];
  const bodyPath = [...path, "switch"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "switch_shape_invalid");
    return undefined;
  }
  checkKeys(context, body, bodyPath, SWITCH_BODY_KEYS);
  const cases = body["cases"];
  const casesPath = [...bodyPath, "cases"];
  if (
    !Array.isArray(cases) || cases.length === 0 ||
    cases.length > SWITCH_MAX_CASES
  ) {
    report(context, casesPath, "switch_shape_invalid");
    return undefined;
  }
  let failed = false;
  const arms: WorkflowNode[] = [];
  const earlier: WorkflowExpressionNode[] = [];
  const seen = new Set<string>();
  cases.forEach((entry, index) => {
    const casePath = [...casesPath, index];
    if (!isPlainObject(entry)) {
      report(context, casePath, "switch_shape_invalid");
      failed = true;
      return;
    }
    checkKeys(context, entry, casePath, SWITCH_CASE_KEYS);
    const caseId = entry["id"];
    if (
      typeof caseId !== "string" || !SWITCH_CASE_ID.test(caseId) ||
      caseId === SWITCH_DEFAULT_ARM || seen.has(caseId)
    ) {
      report(context, [...casePath, "id"], "switch_case_id_invalid");
      failed = true;
      return;
    }
    seen.add(caseId);
    const when = requireCondition(context, entry, "when", casePath);
    if (!Object.hasOwn(entry, "steps")) {
      report(context, [...casePath, "steps"], "field_missing");
    }
    const steps = Object.hasOwn(entry, "steps")
      ? shapeNodeList(context, entry["steps"], [...casePath, "steps"], false)
      : undefined;
    if (!when || !steps) {
      failed = true;
      return;
    }
    const guard = earlier.reduce<WorkflowExpressionNode>(
      (left, prior) => ({
        kind: "logical",
        op: "and",
        left,
        right: { kind: "not", operand: prior },
      }),
      when,
    );
    earlier.push(when);
    const arm = switchArm(context, casePath, {
      switchId: id,
      armId: caseId,
      guard,
      reason: switchDecisionReason(caseId, entry["when"]),
      steps,
    });
    if (arm) arms.push(arm);
    else failed = true;
  });
  let defaultSteps: WorkflowNode[] = [];
  if (Object.hasOwn(body, "default")) {
    const parsed = shapeNodeList(
      context,
      body["default"],
      [...bodyPath, "default"],
      true,
    );
    if (parsed) defaultSteps = parsed;
    else failed = true;
  }
  if (failed) return undefined;
  const anyCase = earlier.slice(1).reduce<WorkflowExpressionNode>(
    (left, right) => ({ kind: "logical", op: "or", left, right }),
    earlier[0]!,
  );
  const fallback = switchArm(context, bodyPath, {
    switchId: id,
    armId: SWITCH_DEFAULT_ARM,
    guard: { kind: "not", operand: anyCase },
    reason: switchDecisionReason(SWITCH_DEFAULT_ARM, null),
    steps: defaultSteps,
  });
  if (!fallback) return undefined;
  arms.push(fallback);
  const node: WorkflowSequenceNode = {
    kind: "sequence",
    id,
    needs,
    steps: arms,
  };
  if (condition) node.if = condition;
  return node;
}

const LANE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "needs",
  "workspace",
  "steps",
]);

/**
 * Every key the compiler's own vocabulary fixes, derived from the tables
 * above. Only these keys, and keys at declared-name positions, may enter a
 * diagnostic pointer.
 */
export const STRUCTURAL_KEY_NAMES: ReadonlySet<string> = new Set([
  ...ROOT_PRESENTATION,
  ...NODE_PRESENTATION,
  ...ROOT_KEYS,
  ...ACTION_KEYS,
  ...LANE_KEYS,
  ...ACTION_LIMIT_KEYS,
  ...RETRY_KEYS,
  ...SEQUENCE_KEYS,
  ...BRANCH_NODE_KEYS,
  ...BRANCH_BODY_KEYS,
  ...REPEAT_NODE_KEYS,
  ...REPEAT_BODY_KEYS,
  ...WAIT_NODE_KEYS,
  ...WAIT_BODY_KEYS,
  ...SWITCH_NODE_KEYS,
  ...SWITCH_BODY_KEYS,
  ...SWITCH_CASE_KEYS,
  ...PARALLEL_NODE_KEYS,
  ...PARALLEL_BODY_KEYS,
  ...FOR_EACH_NODE_KEYS,
  ...FOR_EACH_BODY_KEYS,
  ...ROUTE_NODE_KEYS,
  ...ROUTE_BODY_KEYS,
  ...ROUTE_SEAT_KEYS,
  ...WORKFLOW_LIMIT_KEYS,
  ...BRANCH_ARM_KEYS,
  ...INPUT_KEYS,
  "currentCandidate",
]);

function shapeLane(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowLane | undefined {
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  checkKeys(context, raw, path, LANE_KEYS, NODE_PRESENTATION);
  let failed = false;
  const id = readId(context, raw, path);
  if (id === undefined) failed = true;
  const needs = readNeeds(context, raw, path);
  if (!needs) failed = true;
  let workspace: string | undefined;
  if (Object.hasOwn(raw, "workspace")) {
    const named = raw["workspace"];
    if (typeof named === "string" && LANE_WORKSPACE.test(named)) {
      workspace = named;
    } else {
      report(context, [...path, "workspace"], "lane_workspace_invalid");
      failed = true;
    }
  }
  const steps = Object.hasOwn(raw, "steps")
    ? shapeNodeList(context, raw["steps"], [...path, "steps"], false)
    : (report(context, [...path, "steps"], "field_missing"), undefined);
  if (!steps) failed = true;
  if (failed || id === undefined || !needs || !steps) return undefined;
  const lane: WorkflowLane = {
    id,
    needs,
    ...(workspace === undefined ? {} : { workspace }),
    steps,
  };
  context.locations.set(lane, path);
  return lane;
}

function shapeParallel(
  context: Context,
  raw: Raw,
  path: Path,
  id: string,
  needs: string[],
  condition: WorkflowExpressionNode | undefined,
): WorkflowParallelNode | undefined {
  checkKeys(
    context,
    raw,
    path,
    PARALLEL_NODE_KEYS,
    NODE_PRESENTATION,
  );
  const body = raw["parallel"];
  const bodyPath = [...path, "parallel"];
  if (!isPlainObject(body)) {
    report(context, bodyPath, "field_invalid");
    return undefined;
  }
  checkKeys(
    context,
    body,
    bodyPath,
    PARALLEL_BODY_KEYS,
  );
  let failed = false;
  let maxConcurrency = 0;
  if (!isInteger(body["maxConcurrency"], 1, WORKFLOW_COMPILER_LIMITS.lanes)) {
    report(
      context,
      [...bodyPath, "maxConcurrency"],
      "parallel_concurrency_invalid",
    );
    failed = true;
  } else {
    maxConcurrency = body["maxConcurrency"];
  }
  if (body["join"] !== "all-required") {
    report(context, [...bodyPath, "join"], "parallel_join_required");
    failed = true;
  }
  if (body["failurePolicy"] !== "stop-dependent") {
    report(
      context,
      [...bodyPath, "failurePolicy"],
      "parallel_failure_policy_required",
    );
    failed = true;
  }
  const lanes: WorkflowLane[] = [];
  const rawLanes = body["branches"];
  const lanesPath = [...bodyPath, "branches"];
  if (
    !Array.isArray(rawLanes) || rawLanes.length === 0 ||
    rawLanes.length > WORKFLOW_COMPILER_LIMITS.lanes
  ) {
    report(context, lanesPath, "parallel_lanes_invalid");
    failed = true;
  } else {
    rawLanes.forEach((entry, index) => {
      const lane = shapeLane(context, entry, [...lanesPath, index]);
      if (lane) lanes.push(lane);
      else failed = true;
    });
  }
  if (
    Array.isArray(rawLanes) && rawLanes.length > 0 &&
    maxConcurrency > rawLanes.length
  ) {
    report(
      context,
      [...bodyPath, "maxConcurrency"],
      "parallel_concurrency_invalid",
    );
    failed = true;
  }
  const outputs: WorkflowParallelNode["outputs"] = Object.create(null);
  if (Object.hasOwn(body, "outputs")) {
    const outputsPath = [...bodyPath, "outputs"];
    const rawOutputs = body["outputs"];
    if (!isPlainObject(rawOutputs)) {
      report(context, outputsPath, "field_invalid");
      failed = true;
    } else {
      for (const laneId of Object.keys(rawOutputs)) {
        if (!LANE_ID.test(laneId)) {
          report(context, outputsPath, "parallel_lanes_invalid");
          failed = true;
          continue;
        }
        const lanePath = [...outputsPath, laneId];
        const entry = rawOutputs[laneId];
        if (!isPlainObject(entry)) {
          report(context, lanePath, "field_invalid");
          failed = true;
          continue;
        }
        const exports: Record<string, WorkflowValueNode> = Object.create(null);
        for (const name of Object.keys(entry)) {
          if (!OUTPUT_NAME.test(name)) {
            report(context, lanePath, "output_name_invalid");
            failed = true;
            continue;
          }
          const value = compileWorkflowValue(
            entry[name],
            [...lanePath, name],
            context.collector,
          );
          if (value) exports[name] = value;
          else failed = true;
        }
        outputs[laneId] = exports;
      }
    }
  }
  if (failed) return undefined;
  const node: WorkflowParallelNode = {
    kind: "parallel",
    id,
    needs,
    maxConcurrency,
    join: "all-required",
    failurePolicy: "stop-dependent",
    lanes,
    outputs,
  };
  if (condition) node.if = condition;
  return node;
}

function shapeNode(
  context: Context,
  raw: unknown,
  path: Path,
): WorkflowNode | undefined {
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  // Only an action node may select an agent version, and only a model action
  // (checked against the registry in the actions pass). Every container, and
  // a wait, is refused here.
  if (Object.hasOwn(raw, "agentVersionId") && !Object.hasOwn(raw, "uses")) {
    report(
      context,
      [...path, "agentVersionId"],
      "step_agent_version_forbidden",
    );
  }
  const kinds = KIND_KEYS.filter((key) => Object.hasOwn(raw, key));
  if (kinds.length !== 1) {
    report(context, path, "node_kind_invalid");
    return undefined;
  }
  let failed = false;
  const id = readId(context, raw, path);
  if (id === undefined) failed = true;
  const needs = readNeeds(context, raw, path);
  if (!needs) failed = true;
  const condition = readOptionalCondition(context, raw, path);
  if (!condition.ok) failed = true;
  const kind = kinds[0]!;
  const shapers = {
    uses: shapeAction,
    steps: shapeSequence,
    branch: shapeBranch,
    repeat: shapeRepeat,
    wait: shapeWait,
    parallel: shapeParallel,
    forEach: shapeForEach,
    call: shapeCall,
    route: shapeRoute,
    switch: shapeSwitch,
  } as const;
  const node = shapers[kind](
    context,
    raw,
    path,
    id ?? "",
    needs ?? [],
    condition.node,
  );
  if (failed || !node) return undefined;
  context.locations.set(node, path);
  return node;
}

/**
 * A cost ceiling in 0..10000 that is exactly a whole number of micro-dollars:
 * the value round-trips through integer micro-units, so rounding never
 * under-counts.
 */
function isMicroDollars(value: unknown): boolean {
  return isFiniteBetween(value, 0, 10_000) &&
    Math.round((value as number) * 1_000_000) / 1_000_000 === value;
}

function shapeInputs(
  context: Context,
  raw: unknown,
): WorkflowSemanticDocument["inputs"] | undefined {
  const path: Path = ["inputs"];
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  const inputs: WorkflowSemanticDocument["inputs"] = Object.create(null);
  let failed = false;
  for (const name of Object.keys(raw)) {
    if (!INPUT_NAME.test(name)) {
      report(context, path, "input_name_invalid");
      failed = true;
      continue;
    }
    if (isSecretName(name)) {
      report(context, path, "input_secret_forbidden");
      failed = true;
      continue;
    }
    const inputPath = [...path, name];
    const entry = raw[name];
    if (!isPlainObject(entry)) {
      report(context, inputPath, "field_invalid");
      failed = true;
      continue;
    }
    checkKeys(context, entry, inputPath, INPUT_KEYS);
    const type = entry["type"];
    if (typeof type !== "string") {
      // Absent is missing; present with the wrong type is invalid.
      report(
        context,
        [...inputPath, "type"],
        Object.hasOwn(entry, "type") ? "field_invalid" : "field_missing",
      );
      failed = true;
      continue;
    }
    if (!INPUT_TYPES.has(type)) {
      report(context, [...inputPath, "type"], "input_type_unsupported");
      failed = true;
      continue;
    }
    if (typeof entry["required"] !== "boolean") {
      report(
        context,
        [...inputPath, "required"],
        Object.hasOwn(entry, "required") ? "field_invalid" : "field_missing",
      );
      failed = true;
      continue;
    }
    const input: WorkflowSemanticDocument["inputs"][string] = {
      type: type as WorkflowSemanticDocument["inputs"][string]["type"],
      required: entry["required"],
    };
    if (Object.hasOwn(entry, "enum")) {
      const values = entry["enum"];
      const enumPath = [...inputPath, "enum"];
      if (type !== "string") {
        report(context, enumPath, "input_type_unsupported");
        failed = true;
        continue;
      }
      if (
        !Array.isArray(values) || values.length === 0 || values.length > 64 ||
        !values.every((item) => typeof item === "string")
      ) {
        report(context, enumPath, "field_invalid");
        failed = true;
        continue;
      }
      if (new Set(values).size !== values.length) {
        report(context, enumPath, "field_invalid");
        failed = true;
        continue;
      }
      input.enum = [...(values as string[])].sort();
    }
    inputs[name] = input;
  }
  return failed ? undefined : inputs;
}

function shapeLimits(
  context: Context,
  raw: unknown,
): WorkflowSemanticDocument["limits"] | undefined {
  const path: Path = ["limits"];
  const limits: WorkflowSemanticDocument["limits"] = {
    wallClockMs: WORKFLOW_COMPILER_LIMITS.durationMaxMs,
    maxAttempts: WORKFLOW_COMPILER_LIMITS.worstCaseAttempts,
  };
  if (raw === undefined) return limits;
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  checkKeys(
    context,
    raw,
    path,
    WORKFLOW_LIMIT_KEYS,
  );
  let failed = false;
  if (Object.hasOwn(raw, "wallClock")) {
    const ms = readDurationField(
      context,
      raw,
      "wallClock",
      path,
      WORKFLOW_COMPILER_LIMITS.durationMinMs,
      WORKFLOW_COMPILER_LIMITS.wallClockMaxMs,
    );
    if (ms === undefined) failed = true;
    else limits.wallClockMs = ms;
  }
  if (Object.hasOwn(raw, "maxCostUsd")) {
    if (isMicroDollars(raw["maxCostUsd"])) {
      limits.maxCostUsd = raw["maxCostUsd"] as number;
    } else {
      report(context, [...path, "maxCostUsd"], "limits_invalid");
      failed = true;
    }
  }
  if (Object.hasOwn(raw, "maxAttempts")) {
    if (
      isInteger(
        raw["maxAttempts"],
        1,
        WORKFLOW_COMPILER_LIMITS.worstCaseAttempts,
      )
    ) {
      limits.maxAttempts = raw["maxAttempts"];
    } else {
      report(context, [...path, "maxAttempts"], "limits_invalid");
      failed = true;
    }
  }
  if (Object.hasOwn(raw, "maxRepairCycles")) {
    if (
      isInteger(raw["maxRepairCycles"], 0, WORKFLOW_COMPILER_LIMITS.repeatMax)
    ) {
      limits.maxRepairCycles = raw["maxRepairCycles"];
    } else {
      report(context, [...path, "maxRepairCycles"], "limits_invalid");
      failed = true;
    }
  }
  return failed ? undefined : limits;
}

function shapeAgents(
  context: Context,
  raw: unknown,
  path: Path = ["agents"],
): WorkflowSemanticDocument["agents"] | undefined {
  const agents: WorkflowSemanticDocument["agents"] = Object.create(null);
  if (raw === undefined) return agents;
  if (!isPlainObject(raw)) {
    report(context, path, "field_invalid");
    return undefined;
  }
  let failed = false;
  for (const action of Object.keys(raw)) {
    if (!REGISTERED_ACTION_NAMES.has(action)) {
      report(context, path, "action_unknown");
      failed = true;
      continue;
    }
    const version = raw[action];
    if (typeof version !== "string" || !AGENT_VERSION_ID.test(version)) {
      report(context, [...path, action], "agent_binding_invalid");
      failed = true;
      continue;
    }
    agents[action] = version.toLowerCase();
  }
  return failed ? undefined : agents;
}

/**
 * Reads the workflow tools section (25-one-engine.md 15.5): named MCP
 * connections, each with the exact tools the workflow may use and the seats that
 * get all of them. Absent is no section. Lists are sorted and must not repeat,
 * because the section is digest-bearing.
 */
function shapeTools(
  context: Context,
  raw: unknown,
): NonNullable<WorkflowSemanticDocument["tools"]> | null {
  const path: Path = ["tools"];
  if (!isPlainObject(raw) || Object.keys(raw).length > 32) {
    report(context, path, "workflow_tools_invalid");
    return null;
  }
  const tools: NonNullable<WorkflowSemanticDocument["tools"]> = Object.create(
    null,
  );
  let failed = false;
  for (const name of Object.keys(raw)) {
    const entry = raw[name];
    if (
      !WORKFLOW_TOOL_ENTRY_NAME.test(name) || !isPlainObject(entry) ||
      Object.keys(entry).some((key) =>
        key !== "connectionId" && key !== "allow" && key !== "seats"
      ) ||
      typeof entry["connectionId"] !== "string" ||
      !UUID_TEXT.test(entry["connectionId"])
    ) {
      report(context, path, "workflow_tools_invalid");
      failed = true;
      continue;
    }
    const entryPath: Path = [...path, name];
    const allow = readStringSet(
      context,
      entry["allow"],
      [...entryPath, "allow"],
      64,
      "workflow_tools_invalid",
      "workflow_tools_invalid",
      (item) => WORKFLOW_MCP_TOOL_NAME.test(item),
    );
    if (allow === undefined || allow.length === 0) {
      if (allow !== undefined) {
        report(context, [...entryPath, "allow"], "workflow_tools_invalid");
      }
      failed = true;
      continue;
    }
    let seats: string[] | undefined;
    if (Object.hasOwn(entry, "seats")) {
      seats = readStringSet(
        context,
        entry["seats"],
        [...entryPath, "seats"],
        32,
        "workflow_tools_invalid",
        "workflow_tools_invalid",
        (item) => STEP_ROLE.test(item),
      );
      if (seats === undefined) {
        failed = true;
        continue;
      }
    }
    tools[name] = {
      connectionId: entry["connectionId"].toLowerCase(),
      allow: [...allow].sort(),
      ...(seats && seats.length > 0 ? { seats: [...seats].sort() } : {}),
    };
  }
  return failed ? null : tools;
}

/** Every step's tools reference must name an entry, and a tool that entry allows. */
function checkToolReferences(
  context: Context,
  tools: WorkflowSemanticDocument["tools"],
): void {
  for (const { path, references } of context.toolReferences ?? []) {
    for (const reference of references) {
      const dot = reference.indexOf(".");
      const name = dot < 0 ? reference : reference.slice(0, dot);
      const entry = tools?.[name];
      const tool = dot < 0 ? null : reference.slice(dot + 1);
      if (
        entry === undefined || (tool !== null && !entry.allow.includes(tool))
      ) {
        report(context, path, "action_tools_invalid");
        break;
      }
    }
  }
}

/**
 * Walks an inert snapshot of an authored definition and builds the normalized
 * semantic document. Presentation keys are stripped only at the workflow
 * root, node objects and lane objects; everywhere else a key such as `name`
 * or `description` is data or `field_unknown`. Every diagnostic carries a
 * pointer built from indexes and compiler-fixed or vetted names only.
 */
export function shapeWorkflow(
  root: unknown,
  collector: DiagnosticCollector,
): ShapeResult {
  const locations: NodeLocations = new WeakMap();
  const context: Context = { collector, locations, toolReferences: [] };
  const before = collector.size;
  if (!isPlainObject(root)) {
    report(context, [], "field_invalid");
    return { document: undefined, locations };
  }
  checkKeys(context, root, [], ROOT_KEYS, ROOT_PRESENTATION);
  if (root["apiVersion"] !== "bakery.dev/v1" || root["kind"] !== "workflow") {
    report(context, [], "workflow_version_unsupported");
  }
  const inputs = Object.hasOwn(root, "inputs")
    ? shapeInputs(context, root["inputs"])
    : Object.create(null) as WorkflowSemanticDocument["inputs"];
  const limits = shapeLimits(context, root["limits"]);
  const agents = shapeAgents(context, root["agents"]);
  const fallbackAgents = shapeAgents(context, root["fallbackAgents"], [
    "fallbackAgents",
  ]);
  let cancel: "stop-started-actions" | undefined;
  if (Object.hasOwn(root, "cancel")) {
    if (root["cancel"] === "stop-started-actions") {
      cancel = "stop-started-actions";
    } else report(context, ["cancel"], "field_invalid");
  }
  const outputs = Object.hasOwn(root, "outputs")
    ? shapeOutputs(context, root["outputs"])
    : undefined;
  const tools = Object.hasOwn(root, "tools")
    ? shapeTools(context, root["tools"])
    : undefined;
  const steps = Object.hasOwn(root, "steps")
    ? shapeNodeList(context, root["steps"], ["steps"], false)
    : (report(context, ["steps"], "field_missing"), undefined);
  if (tools !== null) checkToolReferences(context, tools);
  if (collector.size > before || !inputs || !limits || !agents || !steps) {
    return { document: undefined, locations };
  }
  if (Object.hasOwn(root, "outputs") && !outputs) {
    return { document: undefined, locations };
  }
  const document: WorkflowSemanticDocument = {
    compilerVersion: 2,
    registryVersion: WORKFLOW_ACTION_REGISTRY_VERSION,
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    inputs,
    limits,
    agents,
    steps,
  };
  if (fallbackAgents && Object.keys(fallbackAgents).length > 0) {
    document.fallbackAgents = fallbackAgents;
  }
  if (cancel) document.cancel = cancel;
  if (outputs && Object.keys(outputs).length > 0) document.outputs = outputs;
  if (tools && Object.keys(tools).length > 0) document.tools = tools;
  return { document, locations };
}
