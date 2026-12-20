import {
  documentOutputSlot,
  parseStepKey,
  type WorkflowNode,
  type WorkflowOutputSlot,
  type WorkflowSemanticDocument,
  WorkflowSemanticDocumentSchema,
} from "@bakery/contracts/workflow-compiler";
import {
  INTERPRETER_REVISIONS,
  type InterpreterRevision,
  type JsonValue,
  type NextStep,
  readWorkflowRuntimePin,
  resolveWorkflowRuntime,
  routeStuckCause,
  type StepRecord,
  type WorkflowRuntimePin,
} from "@bakery/contracts/workflow-interpreter";

/**
 * The part of running a compiled plan that is neither the interpreter nor the
 * database: what a run snapshot freezes, how stored step rows become the
 * interpreter's records, and one call that asks the run's own interpreter
 * revision what to do next. It touches no database and adds no decisions of its
 * own; the engine supplies the rows and acts on the answer.
 */

/** Every refusal of this module. The text is fixed and never carries a value. */
export const PLAN_STATE_ERRORS = {
  plan_snapshot_invalid:
    "The run snapshot's runtime section does not have the shape of a pinned plan.",
  plan_row_invalid:
    "A stored step row cannot be read as a record of a compiled plan.",
  plan_phases_missing:
    "A step whose document the plan builds phase by phase listed no phases.",
} as const;

export type PlanStateErrorCode = keyof typeof PLAN_STATE_ERRORS;

export class PlanStateError extends Error {
  readonly code: PlanStateErrorCode;

  constructor(code: PlanStateErrorCode) {
    super(PLAN_STATE_ERRORS[code]);
    this.name = "PlanStateError";
    this.code = code;
  }
}

/** A run executed from a compiled plan: its frozen document, pin and interpreter. */
export type PlanRuntime = Readonly<{
  pin: WorkflowRuntimePin;
  document: WorkflowSemanticDocument;
  interpreter: InterpreterRevision;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function planRuntimeFromSnapshot(
  snapshot: unknown,
  available: Readonly<Record<string, InterpreterRevision>> =
    INTERPRETER_REVISIONS,
): Promise<PlanRuntime> {
  if (!isRecord(snapshot) || !Object.hasOwn(snapshot, "runtime")) {
    throw new PlanStateError("plan_snapshot_invalid");
  }
  const section = snapshot["runtime"];
  if (
    !isRecord(section) || Object.keys(section).length !== 2 ||
    !Object.hasOwn(section, "pin") || !Object.hasOwn(section, "document")
  ) {
    throw new PlanStateError("plan_snapshot_invalid");
  }
  const pin = readWorkflowRuntimePin(section["pin"]);
  const parsed = WorkflowSemanticDocumentSchema.safeParse(section["document"]);
  if (!parsed.success) throw new PlanStateError("plan_snapshot_invalid");
  const interpreter = await resolveWorkflowRuntime(
    pin,
    parsed.data,
    available,
  );
  return { pin, document: parsed.data, interpreter };
}

/** The run's frozen inputs, which `$input` references read. */
export function planInputsFromSnapshot(
  snapshot: unknown,
): Readonly<Record<string, JsonValue>> {
  if (!isRecord(snapshot) || !isRecord(snapshot["inputs"])) {
    throw new PlanStateError("plan_snapshot_invalid");
  }
  return snapshot["inputs"] as Readonly<Record<string, JsonValue>>;
}

/**
 * The run's frozen `$task`: what the plan may read about the task it runs
 * for. Admission writes it into the snapshot beside the runtime section, so a
 * later edit of the task cannot change what an old run's references resolve to.
 */
export function planTaskFromSnapshot(snapshot: unknown): JsonValue {
  if (!isRecord(snapshot) || !isRecord(snapshot["task"])) {
    throw new PlanStateError("plan_snapshot_invalid");
  }
  return snapshot["task"] as JsonValue;
}

const ACTION_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const AGENT_VERSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The agent each action falls back to when a step names none: the workflow's
 * own `agents` binding, else the repository profile's, frozen by admission so a
 * later edit of either cannot change an old run. A run that froze none has an
 * empty map. Every id is a lower-case agent version id; the agent itself is
 * read from `planAgents` under that id.
 */
export function planActionAgentsFromSnapshot(
  snapshot: unknown,
): Readonly<Record<string, string>> {
  if (!isRecord(snapshot)) throw new PlanStateError("plan_snapshot_invalid");
  const value = snapshot["planActionAgents"];
  if (value === undefined) return {};
  if (!isRecord(value) || Object.keys(value).length > 100) {
    throw new PlanStateError("plan_snapshot_invalid");
  }
  for (const [action, agentVersionId] of Object.entries(value)) {
    if (
      !ACTION_NAME.test(action) || typeof agentVersionId !== "string" ||
      !AGENT_VERSION_ID.test(agentVersionId)
    ) throw new PlanStateError("plan_snapshot_invalid");
  }
  return value as Readonly<Record<string, string>>;
}

/** A stored step row, as much of it as the interpreter reads. */
export type PlanStepRow = Readonly<{
  stepKey: string;
  iteration: number;
  status: string;
  output: unknown;
  errorCode?: string | null;
  documentPhases?: unknown;
  documentVerdict?: unknown;
  verificationGaps?: unknown;
}>;

export function rulingVerdict(
  verdict: unknown,
  verificationGaps: unknown,
): unknown {
  return verdict === "approve" && Array.isArray(verificationGaps) &&
      verificationGaps.length > 0
    ? "changes"
    : verdict;
}

export function overruledVerificationReason(
  gaps: readonly string[],
): string {
  const named = gaps.map((gap) => gap.replace(/\.$/, "")).join("; ");
  return `Verification approved, but Bakery's evidence doesn't support it: ${named}.`;
}

export function documentSlotsOf(
  document: WorkflowSemanticDocument,
): ReadonlyMap<string, string> {
  return new Map(
    [...documentOutputSlotsOf(document)].map((
      [id, declared],
    ) => [id, declared.slot.name]),
  );
}

export type DeclaredDocumentSlot = Readonly<
  { action: string; slot: WorkflowOutputSlot }
>;

export type DeclaredDocumentOutput = Readonly<{ name: string; kind: string }>;

export function declaredDocumentOutputOf(
  document: WorkflowSemanticDocument,
  stepKey: string,
): DeclaredDocumentOutput | undefined {
  let qualifiedId: string;
  try {
    qualifiedId = parseStepKey(stepKey).qualifiedId;
  } catch {
    return undefined;
  }
  const slot = documentOutputSlotsOf(document).get(qualifiedId)?.slot;
  return slot === undefined
    ? undefined
    : { name: slot.name, kind: slot.kind ?? slot.name };
}

export function documentOutputSlotsOf(
  document: WorkflowSemanticDocument,
): ReadonlyMap<string, DeclaredDocumentSlot> {
  const slots = new Map<string, DeclaredDocumentSlot>();
  const visit = (nodes: readonly WorkflowNode[], prefix: readonly string[]) => {
    for (const node of nodes) {
      const qualified = [...prefix, node.id];
      switch (node.kind) {
        case "action": {
          if (documentOutputSlot(node.action, node.outputs) !== undefined) {
            slots.set(qualified.join("."), {
              action: node.action,
              slot: node.outputs![0]!,
            });
          }
          break;
        }
        case "sequence":
        case "forEach":
          visit(node.steps, qualified);
          break;
        case "branch":
          visit(node.then, qualified);
          visit(node.else, qualified);
          break;
        case "repeat":
          if (node.seed.form === "sequence") visit(node.seed.steps, qualified);
          visit(node.steps, qualified);
          break;
        case "parallel":
          for (const lane of node.lanes) {
            visit(lane.steps, [...qualified, lane.id]);
          }
          break;
        case "route":
          visit(node.seats.map((seat) => seat.step), qualified);
          break;
        default:
          break;
      }
    }
  };
  visit(document.steps, []);
  return slots;
}

const MAX_DOCUMENT_HOPS = 8;

const fieldsOf = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};

function nodeAt(
  steps: unknown,
  path: readonly string[],
): Record<string, unknown> | undefined {
  let level: readonly unknown[] = Array.isArray(steps) ? steps : [];
  let found: Record<string, unknown> | undefined;
  for (const id of path) {
    found = level.find((node) => isRecord(node) && node.id === id) as
      | Record<string, unknown>
      | undefined;
    if (found === undefined) return undefined;
    level = [found.steps, found.then, found.else].flatMap((held) =>
      Array.isArray(held) ? held : []
    );
  }
  return found;
}

function documentWriters(
  steps: unknown,
  path: readonly unknown[],
  hops = 0,
): readonly string[] {
  if (hops > MAX_DOCUMENT_HOPS) return [];
  if (!path.every((segment) => typeof segment === "string")) return [];
  const at = path as readonly string[];
  const follow = (refs: readonly unknown[]) =>
    refs.flatMap((ref) =>
      isRecord(ref) && Array.isArray(ref.path)
        ? documentWriters(steps, ref.path, hops + 1)
        : []
    );
  if (at.length >= 2 && at[at.length - 2] === "outputs") {
    return [at.slice(0, -2).join(".")];
  }
  if (at.length >= 3 && at[at.length - 2] === "currentCandidate") {
    const loop = nodeAt(steps, at.slice(0, -2));
    const field = at[at.length - 1]!;
    return follow([
      fieldsOf(fieldsOf(fieldsOf(loop?.seed).currentCandidate).fields)[field],
      fieldsOf(fieldsOf(loop?.currentCandidate).fields)[field],
    ]);
  }
  if (at.length >= 2) {
    const exported = fieldsOf(
      fieldsOf(nodeAt(steps, at.slice(0, -1))?.outputs)[at[at.length - 1]!],
    );
    return follow([exported.then, exported.else]);
  }
  return [];
}

function phaseSources(
  document: WorkflowSemanticDocument,
): ReadonlySet<string> {
  const sources = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isRecord(value)) return;
    const { kind, items } = value;
    if (kind === "forEach" && isRecord(items) && Array.isArray(items.path)) {
      const [facts, phases] = items.path.slice(-2);
      if (facts === "facts" && phases === "phases") {
        for (
          const writer of documentWriters(
            document.steps,
            items.path.slice(0, -2),
          )
        ) sources.add(writer);
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(document.steps);
  return sources;
}

function requireListedPhases(
  document: WorkflowSemanticDocument,
  rows: readonly PlanStepRow[],
): void {
  const sources = phaseSources(document);
  const unlisted = rows.some((row) =>
    row.status === "completed" &&
    sources.has(parseStepKey(row.stepKey).qualifiedId) &&
    !Array.isArray(row.documentPhases)
  );
  if (unlisted) throw new PlanStateError("plan_phases_missing");
}

function withDocumentSlot(
  row: PlanStepRow,
  slots: ReadonlyMap<string, string>,
): JsonValue {
  const { stepKey } = row;
  const output = (row.output ?? null) as JsonValue;
  if (slots.size === 0 || !isRecord(output)) return output;
  let qualifiedId: string;
  try {
    qualifiedId = parseStepKey(stepKey).qualifiedId;
  } catch {
    return output;
  }
  const slot = slots.get(qualifiedId);
  const artifacts = output["artifacts"];
  const published = output["document"] ??
    (Array.isArray(artifacts) ? artifacts[0] : undefined);
  if (slot === undefined || !isRecord(published)) return output;
  const { facts: _claimed, ...reference } = published;
  const facts = {
    ...(Array.isArray(row.documentPhases)
      ? {
        phaseCount: row.documentPhases.length,
        phases: row.documentPhases,
      }
      : {}),
    ...(typeof row.documentVerdict === "string"
      ? { status: rulingVerdict(row.documentVerdict, row.verificationGaps) }
      : {}),
  };
  const document = Object.keys(facts).length === 0
    ? reference
    : { ...reference, facts };
  return { ...output, outputs: { [slot]: document } } as JsonValue;
}

/**
 * Step rows become the interpreter's records, keyed by the full step key
 * (`repair@2.repair_test`), which a plan run stores whole in `step_key` with
 * iteration 0. A row that is still pending, running or waiting has no result
 * yet and is simply not a record, so the interpreter dispatches that key again
 * and the engine's own idempotent admission picks the work back up.
 *
 * A row this cannot read (an iteration other than 0, a repeated key, a status
 * it does not know) is refused: a plan's state must not be guessed at.
 */
export function recordsFromRows(
  rows: readonly PlanStepRow[],
  slots: ReadonlyMap<string, string> = new Map(),
): ReadonlyMap<string, StepRecord> {
  const records = new Map<string, StepRecord>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.iteration !== 0 || seen.has(row.stepKey)) {
      throw new PlanStateError("plan_row_invalid");
    }
    seen.add(row.stepKey);
    switch (row.status) {
      case "completed":
        records.set(row.stepKey, {
          status: "completed",
          output: withDocumentSlot(row, slots),
        });
        break;
      case "failed": {
        const stuck = routeStuckCause(row.errorCode);
        records.set(row.stepKey, {
          status: "failed",
          ...(stuck === undefined ? {} : { stuck }),
        });
        break;
      }
      case "canceled":
      case "needs_human":
        records.set(row.stepKey, { status: row.status });
        break;
      case "pending":
      case "running":
      case "waiting":
        break;
      default:
        throw new PlanStateError("plan_row_invalid");
    }
  }
  return records;
}

/**
 * The keys of rows that are dispatched and have no result yet (pending,
 * running, waiting). Interpreter revision 2 reads them to know which lanes of
 * a parallel group are running; revision 1 ignores them.
 */
export function inFlightKeys(
  rows: readonly PlanStepRow[],
): ReadonlySet<string> {
  return new Set(
    rows
      .filter((row) =>
        row.status === "pending" || row.status === "running" ||
        row.status === "waiting"
      )
      .map((row) => row.stepKey),
  );
}

/** What the engine knows about a run apart from its step rows. */
export type PlanStateInput = Readonly<{
  inputs: Readonly<Record<string, JsonValue>>;
  /** `$task`, frozen by the engine when the run is claimed. */
  task: JsonValue;
  delivery?: JsonValue;
  run?: JsonValue;
  workspaces?: Readonly<Record<string, Readonly<{ revision: string }>>>;
  /** Tries the host allowed beyond a repeat's `max`, by the repeat's step key. */
  repeatExtra?: Readonly<Record<string, number>>;
  rows: readonly PlanStepRow[];
  cancelRequested?: boolean;
}>;

/** Asks the run's own interpreter revision what to do next. */
export function nextPlanStep(
  runtime: PlanRuntime,
  input: PlanStateInput,
): NextStep {
  requireListedPhases(runtime.document, input.rows);
  return runtime.interpreter(runtime.document, {
    inputs: input.inputs,
    task: input.task,
    ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    ...(input.run === undefined ? {} : { run: input.run }),
    ...(input.workspaces === undefined ? {} : { workspaces: input.workspaces }),
    ...(input.repeatExtra === undefined
      ? {}
      : { repeatExtra: input.repeatExtra }),
    steps: recordsFromRows(input.rows, documentSlotsOf(runtime.document)),
    inFlight: inFlightKeys(input.rows),
    ...(input.cancelRequested === true ? { cancelRequested: true } : {}),
  });
}
