/**
 * The `agent.freeform` action on a coding harness (#528).
 *
 * One bounded agent session answers one prompt. It has no repository: it runs in
 * an empty directory beside the step's pinned inputs, with only the read tools
 * the adapter vocabulary names, and it publishes its final answer as one
 * artifact. Four bounds stop it, and each stop is reported as a status, never
 * an exception: turns, wall-clock time, cost, and the caller's own abort.
 *
 * The CLIs do not agree on which bounds they enforce, so this module enforces
 * the ones that can be seen from outside (turns counted from the stream, time
 * from the supervisor) and each adapter passes on the ones its CLI has (cost).
 */

import { CHECK_REVISION_PATTERN } from "../../../packages/contracts/src/check-evidence.ts";
import { registeredWorkerActionInputSchema } from "../../../packages/contracts/src/contracts.ts";
import {
  type WorkflowRouteHandoff,
  WorkflowRouteHandoffSchema,
} from "../../../packages/contracts/src/workflow-compiler/mod.ts";
import {
  type RouteStuckCause,
  routeStuckFaultCode,
  UNJUDGED_LIMIT_FAULT_CODE,
} from "../../../packages/contracts/src/workflow-interpreter/route-stuck.ts";
import { type ArtifactRef, WorkerRequestError } from "./client.ts";
import type { ExecutionOutcome } from "./executor.ts";
import { harnessFault, sha256Hex } from "./harness-common.ts";
import {
  type FreeformFile,
  isFreeformFileFault,
  publishFreeformFiles,
} from "./freeform-files.ts";
import { withStepNotes } from "./step-notes-prompt.ts";
import type { PublishArtifact } from "./task-brief.ts";
import type { JobAssignment, JsonValue } from "./types.ts";

export const FREEFORM_ACTION = "agent.freeform";
export const FREEFORM_PROMPT_MAX_CHARACTERS = 65_536;

function freeformInputProblem(
  issues: readonly { path: readonly PropertyKey[]; code: string }[],
): string {
  const fields = [...new Set(issues.map((issue) => String(issue.path[0])))];
  const promptTooLong = issues.some((issue) =>
    issue.path[0] === "prompt" && issue.code === "too_big"
  );
  if (promptTooLong) {
    return `The step's instructions are longer than the ${
      FREEFORM_PROMPT_MAX_CHARACTERS.toLocaleString("en-US")
    } characters an agent accepts.`;
  }
  return `The step's settings for ${
    fields.join(", ")
  } are not ones an agent accepts.`;
}

/** The registered `FreeformInput`, with its timeout read as milliseconds. */
export type FreeformRequest = Readonly<{
  prompt: string;
  maxTurns: number;
  timeoutMs: number;
  maxCostUsd: number;
  allowedTools: readonly string[];
  route?: FreeformRoute;
}>;

function withFeedback(prompt: string, feedback: string | null | undefined) {
  if (feedback === undefined || feedback === null || feedback.trim() === "") {
    return prompt;
  }
  return `${prompt}\n\nWhat the person asked to change:\n${feedback}`;
}

export type FreeformRoute = Readonly<{
  seat: string;
  handsTo: readonly string[];
  deciding?: boolean;
  pingPongWith?: string;
  gatedFor?: string;
  fromSeat?: string;
  fromSummary?: string;
  extraTurnAfter?: RouteStuckCause;
  ifStuck?: "extra_turn" | "escalate" | "fail";
  escalation?: string;
  stuckSeat?: string;
}>;

const STOPPED_TURN: Readonly<Record<RouteStuckCause, string>> = {
  turns: "it reached its turn limit before handing the work on",
  cost: "it reached its cost limit before handing the work on",
  time: "it reached its time limit before handing the work on",
  missing: "it ended without a handoff block",
  unreadable: "its handoff block could not be read",
  off_path: "its handoff named a path this seat does not have",
};

function stoppedBefore(route: FreeformRoute): string {
  return route.extraTurnAfter === undefined
    ? ""
    : `\n\nYour last turn was stopped: ${
      STOPPED_TURN[route.extraTurnAfter]
    }. This is one more turn. Finish the work or hand it on now.`;
}

function receivedFrom(route: FreeformRoute): string {
  if (route.fromSeat === undefined) return "";
  const handed = route.stuckSeat !== undefined
    ? `had handed this work to "${route.stuckSeat}"`
    : route.gatedFor !== undefined
    ? `tried to hand this work to "${route.gatedFor}", which only opens once you have had your turn`
    : route.pingPongWith === undefined
    ? "handed this work to you"
    : `tried to hand this work to "${route.pingPongWith}"`;
  return `\n\n"${route.fromSeat}" ${handed}:\n${route.fromSummary}`;
}

function turnTaken(route: FreeformRoute): string {
  if (!route.deciding) return "Hand the work on by ending";
  const spent = route.stuckSeat !== undefined
    ? `The "${route.stuckSeat}" seat got stuck twice`
    : route.pingPongWith === undefined
    ? "The team has used all its handoffs"
    : "Those two seats have passed the work between them as often as the team allows";
  return `${spent}, so you decide how this ends. End`;
}

function withRoutePrompt(
  prompt: string,
  route: FreeformRoute | undefined,
): string {
  if (route === undefined) return prompt;
  return [
    `${prompt}${receivedFrom(route)}${stoppedBefore(route)}`,
    "",
    `You are the "${route.seat}" seat of a team. ${
      turnTaken(route)
    } your answer with this block, filled in, and write nothing after it:`,
    "```handoff",
    '{"to": "<name>", "summary": "<what you did and what the next seat should know>"}',
    "```",
    `<name> is one of: ${
      route.handsTo.join(", ")
    }. The summary is 1 to 1200 characters.`,
  ].join("\n");
}

const HANDOFF_BLOCK = /^```handoff[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm;

type ReadHandoff =
  | Readonly<{ handoff: WorkflowRouteHandoff }>
  | Readonly<{ cause: "missing" | "unreadable" | "off_path" }>;

function readHandoff(answer: string, route: FreeformRoute): ReadHandoff {
  const block = [...answer.matchAll(HANDOFF_BLOCK)].at(-1)?.[1];
  if (block === undefined) return { cause: "missing" };
  let value: unknown;
  try {
    value = JSON.parse(block);
  } catch {
    return { cause: "unreadable" };
  }
  const parsed = WorkflowRouteHandoffSchema.safeParse(value);
  if (!parsed.success) return { cause: "unreadable" };
  return route.handsTo.includes(parsed.data.to)
    ? { handoff: parsed.data }
    : { cause: "off_path" };
}

/** The most time one freeform session may be given, whatever the step asks. */
export const FREEFORM_MAX_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const FREEFORM_MIN_TIMEOUT_MS = 1_000;

const ISO_DURATION = /^PT(?:(\d{1,4})H)?(?:(\d{1,5})M)?(?:(\d{1,6})S)?$/;
const SHORT_DURATION = /^(\d{1,6})(s|m|h)$/;

/**
 * Reads a duration written either as ISO 8601 (`PT90S`, `PT1H30M`) or in the
 * compiler's short form (`90s`, `30m`, `2h`). Returns `null` for anything
 * else, for zero, and for a value outside one second to two hours: a bound that
 * can be read as no bound at all must be refused, not defaulted.
 */
export function parseFreeformTimeout(text: unknown): number | null {
  if (typeof text !== "string") return null;
  let ms: number | null = null;
  const iso = ISO_DURATION.exec(text);
  if (iso && (iso[1] || iso[2] || iso[3])) {
    ms = (Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 +
      Number(iso[3] ?? 0)) * 1000;
  } else {
    const short = SHORT_DURATION.exec(text);
    if (short) {
      ms = Number(short[1]) *
        { s: 1_000, m: 60_000, h: 3_600_000 }[short[2] as "s" | "m" | "h"];
    }
  }
  if (
    ms === null || ms < FREEFORM_MIN_TIMEOUT_MS || ms > FREEFORM_MAX_TIMEOUT_MS
  ) return null;
  return ms;
}

export type FreeformFaultNaming = Readonly<{ prefix: string; title: string }>;

/**
 * Reads and validates a freeform input against the registered contract. A
 * malformed input, or a timeout that is not a bounded duration, is a
 * non-retryable fault: the step never starts a session it cannot bound.
 */
export function readFreeformRequest(
  assignment: JobAssignment,
  naming: FreeformFaultNaming,
): FreeformRequest | ExecutionOutcome {
  const invalid = (detail: string) =>
    harnessFault(
      `${naming.prefix}_INPUT_INVALID`,
      detail,
      500,
      false,
      naming.title,
    );
  const raw = assignment.input;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return invalid("The freeform input was not an object.");
  }
  const registered = Object.fromEntries(
    [
      "prompt",
      "maxTurns",
      "timeout",
      "maxCostUsd",
      "allowedTools",
      "route",
      "feedback",
      "repositoryId",
      "revision",
      "baseRevision",
    ]
      .flatMap((key) =>
        key in raw ? [[key, (raw as Record<string, unknown>)[key]]] : []
      ),
  );
  const parsed = registeredWorkerActionInputSchema(FREEFORM_ACTION)
    .safeParse(registered);
  if (!parsed.success) {
    return invalid(freeformInputProblem(parsed.error.issues));
  }
  const input = parsed.data as {
    prompt: string;
    maxTurns: number;
    timeout: string;
    maxCostUsd: number;
    allowedTools: string[];
    route?: FreeformRoute;
    feedback?: string | null;
  };
  const timeoutMs = parseFreeformTimeout(input.timeout);
  if (timeoutMs === null) {
    return invalid(
      "The freeform timeout is not a duration between one second and two hours.",
    );
  }
  return {
    prompt: withStepNotes(
      withFeedback(withRoutePrompt(input.prompt, input.route), input.feedback),
      raw,
    ),
    maxTurns: input.maxTurns,
    timeoutMs,
    maxCostUsd: input.maxCostUsd,
    allowedTools: [...new Set(input.allowedTools)],
    ...(input.route === undefined ? {} : { route: input.route }),
  };
}

/** True when `value` came from {@link readFreeformRequest} as a fault. */
export function isFreeformFault(
  value: FreeformRequest | ExecutionOutcome,
): value is ExecutionOutcome {
  return "status" in value;
}

/**
 * The tools a freeform session may use. A tool the adapter does not offer is a
 * refusal that names it, not a silent drop: a step that asked for a tool the
 * harness cannot give must not run as if it had it.
 */
export function freeformTools(
  request: FreeformRequest,
  vocabulary: readonly string[],
  naming: FreeformFaultNaming,
): readonly string[] | ExecutionOutcome {
  const named = (tool: string) =>
    vocabulary.find((known) => known.toLowerCase() === tool.toLowerCase());
  const refused = request.allowedTools.filter((tool) => !named(tool));
  if (refused.length > 0) {
    return harnessFault(
      `${naming.prefix}_FREEFORM_TOOL_REFUSED`,
      `This harness offers only ${
        vocabulary.join(", ")
      } to a freeform step; it was asked for ${refused.join(", ")}.`,
      500,
      false,
      naming.title,
    );
  }
  return [...new Set(request.allowedTools.map((tool) => named(tool)!))];
}

export type FreeformStatus = "completed" | "failed" | "canceled" | "timed_out";

/** Why a session stopped when it did not end on its own. */
export type FreeformStop = "max_turns" | "max_cost" | "timeout" | "canceled";

/** The registered status a stop is reported under. */
export function statusOfStop(stop: FreeformStop | undefined): FreeformStatus {
  if (stop === undefined) return "completed";
  if (stop === "timeout") return "timed_out";
  if (stop === "canceled") return "canceled";
  return "failed";
}

const encoder = new TextEncoder();
/** The largest answer kept, the note that says it was cut included. */
export const FREEFORM_MAX_ANSWER_BYTES = 256 * 1024;
const CUT_NOTE = "\n\n> The answer was cut at the size limit.";

type FreeformLimits = Pick<
  FreeformRequest,
  "maxTurns" | "maxCostUsd" | "timeoutMs"
>;

const TIME_UNITS = [
  [3_600_000, "hour"],
  [60_000, "minute"],
  [1_000, "second"],
] as const;

const counted = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`;

function spokenDuration(ms: number): string {
  const [size, unit] = TIME_UNITS.find(([size]) => ms % size === 0) ??
    [1, "millisecond"] as const;
  return counted(ms / size, unit);
}

function stopReason(stop: FreeformStop, limits: FreeformLimits): string {
  return {
    max_turns: `it reached its limit of ${counted(limits.maxTurns, "turn")}`,
    max_cost: `it reached its limit of ${limits.maxCostUsd} USD`,
    timeout: `it reached its limit of ${spokenDuration(limits.timeoutMs)}`,
    canceled: "it was canceled",
  }[stop];
}

function seatName(seat: string): string {
  const words = seat.replace(/[._-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const LIMIT_CAUSE = {
  max_turns: "turns",
  max_cost: "cost",
  timeout: "time",
} as const;

function unhandedFault(
  route: FreeformRoute,
  stop: FreeformStop | undefined,
  read: ReadHandoff | undefined,
  limits: FreeformLimits,
): ExecutionOutcome {
  const paths = route.handsTo.join(", ");
  const kept = "What it wrote is kept.";
  const judged = route.ifStuck !== undefined;
  if (stop === undefined || stop === "canceled") {
    const cause = judged && read !== undefined && "cause" in read
      ? read.cause
      : undefined;
    return harnessFault(
      cause === undefined
        ? "FREEFORM_HANDOFF_INVALID"
        : routeStuckFaultCode(cause),
      `The "${route.seat}" seat did not hand the work to one of: ${paths}. ${kept}`,
      500,
      cause === undefined,
    );
  }
  const next = judged ? "" : " Raise the seat's limit, then start a new run.";
  return harnessFault(
    judged ? routeStuckFaultCode(LIMIT_CAUSE[stop]) : UNJUDGED_LIMIT_FAULT_CODE,
    `Bakery stopped the ${seatName(route.seat)} seat: ${
      stopReason(stop, limits)
    } before handing the work on.${next} ${kept}`,
    500,
    false,
  );
}

export const SPEND_LIMIT_FAULT_CODE = "FREEFORM_STOPPED_AT_SPEND_LIMIT";

function stoppedAtSpendLimitFault(
  artifact: ArtifactRef,
  limits: FreeformLimits,
): ExecutionOutcome {
  return harnessFault(
    SPEND_LIMIT_FAULT_CODE,
    `Bakery stopped this step at the spend limit: ${
      stopReason("max_cost", limits)
    }. What it wrote is kept in artifact ${artifact.artifactId} and is not the step's result. Raise the step's limit, then start a new run.`,
    500,
    false,
  );
}

export function renderFreeformAnswer(options: {
  answer: string;
  stop: FreeformStop | undefined;
  turns: number;
  limits: FreeformLimits;
}): Uint8Array {
  const lines: string[] = [];
  if (options.stop !== undefined) {
    lines.push(
      `> The session was stopped before it finished: ${
        stopReason(options.stop, options.limits)
      } after ${
        counted(options.turns, "turn")
      }. What follows is what it had produced.`,
      "",
    );
  }
  lines.push(options.answer);
  const bytes = encoder.encode(lines.join("\n"));
  if (bytes.byteLength <= FREEFORM_MAX_ANSWER_BYTES) return bytes;
  // Cut where a character ends, with room left for the note, so the result is
  // valid UTF-8 and never larger than the limit it announces.
  const note = encoder.encode(CUT_NOTE);
  let end = FREEFORM_MAX_ANSWER_BYTES - note.byteLength;
  // A continuation byte (10xxxxxx) at the cut means it falls inside a character.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  const kept = new Uint8Array(end + note.byteLength);
  kept.set(bytes.subarray(0, end));
  kept.set(note, end);
  return kept;
}

function isRefusedDocument(
  error: unknown,
): error is WorkerRequestError & { kindRefusal: string } {
  return error instanceof WorkerRequestError &&
    error.kindRefusal !== undefined;
}

function judgedCommit(assignment: JobAssignment): string | undefined {
  const input = assignment.input;
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return undefined;
  }
  const { repositoryId, revision } = input;
  return repositoryId !== undefined && typeof revision === "string" &&
      CHECK_REVISION_PATTERN.test(revision)
    ? revision
    : undefined;
}

/**
 * Publishes the answer and builds the outcome. A stop is a completed outcome
 * with a non-`completed` status, so the partial answer survives as evidence;
 * only a failure to publish is a fault.
 */
export async function freeformOutcome(options: {
  assignment: JobAssignment;
  publish: PublishArtifact;
  signal: AbortSignal;
  bytes: Uint8Array;
  answer: string;
  route: FreeformRoute | undefined;
  stop: FreeformStop | undefined;
  limits: FreeformLimits;
  source: string;
  extra?: Record<string, JsonValue>;
  files?: readonly FreeformFile[];
}): Promise<ExecutionOutcome> {
  const judged = judgedCommit(options.assignment);
  let artifact: ArtifactRef;
  try {
    artifact = await options.publish({
      idempotencyKey:
        `freeform:${options.assignment.jobId}:${options.assignment.fence}`,
      artifactType: "other",
      mediaType: "text/markdown",
      name:
        `freeform-${options.assignment.jobId}-${options.assignment.fence}.md`,
      bytes: options.bytes,
      ...(judged === undefined ? {} : { subjectHeadSha: judged }),
      metadata: { source: options.source, immutable: true },
    }, options.signal);
  } catch (error) {
    if (isRefusedDocument(error)) {
      return harnessFault(
        "FREEFORM_DOCUMENT_REFUSED",
        `The answer does not fit the document kind this step has to write, so it was not saved. ${error.kindRefusal}`,
        422,
        true,
      );
    }
    return harnessFault(
      "FREEFORM_PUBLISH_FAILED",
      `The freeform answer could not be published: ${
        error instanceof Error ? error.message : String(error)
      }`,
      502,
      true,
    );
  }
  if (artifact.sha256 !== await sha256Hex(options.bytes)) {
    return harnessFault(
      "FREEFORM_ARTIFACT_DIGEST_MISMATCH",
      "The published freeform answer digest differs from the rendered bytes.",
      500,
      false,
    );
  }
  const { route } = options;
  const read = route === undefined || options.stop === "canceled"
    ? undefined
    : readHandoff(options.answer, route);
  const handoff = read !== undefined && "handoff" in read
    ? read.handoff
    : undefined;
  if (route !== undefined && handoff === undefined) {
    return unhandedFault(route, options.stop, read, options.limits);
  }
  if (route === undefined && options.stop === "max_cost") {
    return stoppedAtSpendLimitFault(artifact, options.limits);
  }
  const files = await publishFreeformFiles({
    assignment: options.assignment,
    publish: options.publish,
    signal: options.signal,
    files: options.files ?? [],
    source: options.source,
    ...(judged === undefined ? {} : { subjectHeadSha: judged }),
  });
  if (isFreeformFileFault(files)) return files;
  const result: JsonValue = {
    sessionId: options.assignment.agentSessionId!,
    artifacts: [artifact, ...files],
    status: statusOfStop(options.stop),
    ...(handoff === undefined ? {} : { handoff }),
    ...options.extra,
  };
  return { status: "completed", result };
}

/**
 * Reads JSON Lines from a child's stdout as chunks arrive. A line that is not a
 * JSON object is counted and skipped: a stream with noise on it is still read,
 * and the caller decides whether the count means the stream cannot be trusted.
 */
export function createJsonlReader(
  onRecord: (record: Record<string, unknown>) => void,
): { feed(chunk: Uint8Array): void; finish(): void; readonly skipped: number } {
  const decoder = new TextDecoder();
  let pending = "";
  let skipped = 0;
  const line = (text: string) => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    try {
      const value = JSON.parse(trimmed);
      if (
        value !== null && typeof value === "object" && !Array.isArray(value)
      ) {
        onRecord(value as Record<string, unknown>);
        return;
      }
    } catch {
      // Counted below.
    }
    skipped++;
  };
  return {
    feed(chunk) {
      pending += decoder.decode(chunk, { stream: true });
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        line(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
      // A line that never ends is not kept without bound.
      if (pending.length > 1_048_576) {
        pending = "";
        skipped++;
      }
    },
    finish() {
      line(pending + decoder.decode());
      pending = "";
    },
    get skipped() {
      return skipped;
    },
  };
}

/**
 * Dollars per million tokens used when a CLI reports tokens and not money. It is
 * deliberately above any current model's price, so an estimate built on it stops
 * a session early rather than late.
 */
export const FREEFORM_CONSERVATIVE_USD_PER_MILLION_TOKENS = 75;

/** A conservative cost, in dollars, for a token count. */
export function conservativeCostUsd(tokens: number): number {
  return (tokens / 1_000_000) * FREEFORM_CONSERVATIVE_USD_PER_MILLION_TOKENS;
}
