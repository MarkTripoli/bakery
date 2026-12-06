import {
  evaluateValue,
  type JsonValue,
  readFields,
} from "@bakery/contracts/workflow-interpreter";
import type { WorkflowValueNode } from "@bakery/contracts/workflow-compiler";

export const CHILD_RUN_WAIT_EVENT = "workflow.child_run.ended";

export const CHILD_RUN_WAIT_LIMIT_MS = 604_800_000;

export const CHILD_RUN_STOPPED_CODE = "WORKFLOW_CHILD_RUN_STOPPED";

export const CHILD_RUN_UNSTARTED_CODE = "WORKFLOW_CHILD_RUN_NOT_STARTED";

const SUMMARY_LIMIT = 1200;

const HANDOFF_REFERENCE = "$handoff.summary";

export const CHILD_RUN_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "canceled",
  "blocked",
  "needs_human",
]);

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ChildRunSeatInput = Readonly<{
  version: string;
  with: JsonRecord;
  handoff: readonly string[];
  handsTo: readonly string[];
  fromSummary: string | null;
}>;

export function childRunSeatInputOf(input: unknown): ChildRunSeatInput | null {
  if (!isRecord(input) || typeof input["version"] !== "string") return null;
  const given = input["with"] ?? {};
  if (!isRecord(given)) return null;
  const handoff = input["handoff"] ?? [];
  if (
    !Array.isArray(handoff) ||
    handoff.some((name) => typeof name !== "string")
  ) return null;
  const route = isRecord(input["route"]) ? input["route"] : {};
  const handsTo = Array.isArray(route["handsTo"])
    ? route["handsTo"].filter((name): name is string =>
      typeof name === "string"
    )
    : [];
  const fromSummary = typeof route["fromSummary"] === "string"
    ? route["fromSummary"]
    : null;
  return {
    version: input["version"],
    with: given,
    handoff: handoff as string[],
    handsTo,
    fromSummary,
  };
}

export function isHandoffReference(value: unknown): boolean {
  return value === HANDOFF_REFERENCE;
}

export type ChildInputResolution =
  | Readonly<{ ok: true; inputs: Record<string, unknown> }>
  | Readonly<{ ok: false; message: string }>;

function namedFile(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === "file" &&
      typeof value["file"] === "string"
    ? value["file"]
    : null;
}

export function resolveChildRunInputs(
  input: ChildRunSeatInput,
  taskFiles: ReadonlySet<string>,
): ChildInputResolution {
  const inputs: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input.with)) {
    const file = namedFile(value);
    if (file !== null && !taskFiles.has(file)) {
      return {
        ok: false,
        message: `The task has no file named ${file}.`,
      };
    }
    inputs[name] = file ?? value;
  }
  for (const name of input.handoff) {
    inputs[name] = input.fromSummary ?? "";
  }
  return { ok: true, inputs };
}

function clipped(text: string): string {
  return text.length > SUMMARY_LIMIT ? text.slice(0, SUMMARY_LIMIT) : text;
}

export function childRunHandoff(
  outputs: JsonRecord,
  handsTo: readonly string[],
): { to: string; summary: string } {
  const named = outputs["to"];
  const to = typeof named === "string" && handsTo.includes(named)
    ? named
    : handsTo[0]!;
  const written = outputs["summary"];
  const summary = typeof written === "string" && written.trim() !== ""
    ? clipped(written)
    : clipped(JSON.stringify(outputs));
  return { to, summary };
}

export function firstSentence(text: string): string {
  const trimmed = text.trim();
  const end = /[.!?](\s|$)/.exec(trimmed);
  const sentence = end === null ? trimmed : trimmed.slice(0, end.index + 1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

export function childRunStopSentence(
  workflowName: string,
  status: string,
  reason: string | null,
): string {
  const why = reason !== null && reason.trim() !== ""
    ? firstSentence(reason)
    : status === "canceled"
    ? "Its run was canceled."
    : "Its run did not finish.";
  return `${workflowName} stopped: ${why}`;
}

export type ChildStepRecord = Readonly<{
  stepKey: string;
  status: string;
  output: unknown;
}>;

export function childRunOutputs(
  declared: Readonly<Record<string, WorkflowValueNode>> | undefined,
  inputs: JsonRecord,
  steps: readonly ChildStepRecord[],
): Record<string, unknown> {
  const outputs: Record<string, unknown> = {};
  if (declared === undefined) return outputs;
  const completed = new Map<string, JsonValue>();
  for (const step of steps) {
    if (step.status === "completed") {
      completed.set(step.stepKey, (step.output ?? null) as JsonValue);
    }
  }
  const read = (reference: {
    root: string;
    path: readonly string[];
  }): JsonValue => {
    if (reference.root === "input") {
      const [first, ...rest] = reference.path;
      return readFields(
        first !== undefined && Object.hasOwn(inputs, first)
          ? inputs[first] as JsonValue
          : null,
        rest,
      );
    }
    if (reference.root !== "step") return null;
    for (let cut = reference.path.length; cut > 0; cut -= 1) {
      const key = reference.path.slice(0, cut).join(".");
      if (completed.has(key)) {
        return readFields(completed.get(key)!, reference.path.slice(cut));
      }
    }
    return null;
  };
  for (const [name, value] of Object.entries(declared)) {
    try {
      outputs[name] = evaluateValue(value, read);
    } catch {
      outputs[name] = null;
    }
  }
  return outputs;
}
