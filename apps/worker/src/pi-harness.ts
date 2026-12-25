import { withFailedCheckOutput } from "./repair-check-output.ts";
import { briefInstructions, implementCommitMessage } from "./commit-message.ts";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isNotFound } from "@bakery/config/process";
import { join, relative, resolve } from "node:path";
import { sessionEnvironment } from "./session-credential-file.ts";
import { LARGE_INPUT_TOOL_NAME, offersLargeInputRead } from "./large-inputs.ts";
import {
  PI_GATEWAY_TOKEN_VARIABLE,
  PI_GATEWAY_URL_VARIABLE,
  PI_LARGE_INPUT_EXTENSION_FILE,
  piLargeInputExtension,
} from "./pi-large-input-extension.ts";
import type { ToolGatewayFactory } from "./tool-gateway.ts";
import { harnessStepPrompt } from "./step-prompt.ts";
import { withStepNotes } from "./step-notes-prompt.ts";
import {
  executeRpiFreeform,
  executeRpiResearch,
  isRpiFreeformAction,
  RPI_FREEFORM_ACTIONS,
  RPI_RESEARCH_ACTION,
} from "./harness-rpi.ts";
import {
  conservativeCostUsd,
  FREEFORM_ACTION,
  FREEFORM_MAX_TIMEOUT_MS,
  freeformOutcome,
  type FreeformStop,
  freeformTools,
  isFreeformFault,
  readFreeformRequest,
  renderFreeformAnswer,
} from "./harness-freeform.ts";
import {
  sweepFreeformCheckouts,
  withFreeformWorkspace,
} from "./freeform-checkout.ts";
import {
  changedContextFault,
  prepareHarnessContext,
  type ReadAttemptContext,
} from "./harness-context.ts";
import {
  boundedNativeDiagnostic,
  enforceWorkerFixedPolicy,
  type ExecutionOutcome,
  type WorkerExecutor,
} from "./executor.ts";
import {
  NATIVE_OUTPUT_LIMITS,
  type NativeOutputSink,
} from "./native-output.ts";
import {
  applyRepairMoves,
  buildUntouchedFindingsPrompt,
  untouchedFindingsFault,
  untouchedFixedFindings,
  formatRepairWorktree,
  repairFormatterCache,
  publishFormatterOnlyRepair,
  repairMustChangeFiles,
  repairNoChangesDetail,
  createHarnessBusyLatch,
  HARNESS_REPAIR_ACTION,
  harnessCanceledOutcome,
  type HarnessChildEnvironment,
  harnessCredentialSecrets,
  harnessCredentialUnavailable,
  harnessFault as commonHarnessFault,
  type HarnessGroupTeardown,
  harnessHeadRevision,
  HarnessKillTracker,
  harnessReadinessChecks,
  type HarnessRestoreTarget,
  harnessTeardownFault,
  harnessWorktreeGuard,
  initializeHarnessWorktree,
  isHarnessEditAction,
  killHarnessProcessGroup,
  prepareHarnessHome,
  probeHarnessVersion,
  keepTimedOutWork,
  stepBoundTimeLimitMs,
  publishHarnessPatch,
  pumpHarnessOutput,
  readRepairInput,
  adoptRescuedWork,
  harnessStepScope,
  recordHarnessRestoreTarget,
  repairCommitMessage,
  repairDisputeResult,
  restoreRepairRevision,
  requireCleanHarnessWorktree,
  baseNotMergedEvents,
  baseSupplierFor,
  type BaseBundleReader,
  mergeBaseSupplierFor,
  type MergeBaseReader,
  watchBaseMerge,
  withBaseNotMergedNote,
  startFreshFromPinnedBase,
  sha256Hex,
  spawnHarnessProcess,
  sweepAttemptRootOnce,
  traceEnvironment,
  withHarnessRestore,
} from "./harness-common.ts";
import { provenCanceledOutcome, type PublishArtifact } from "./task-brief.ts";
import type {
  JobAssignment,
  JsonValue,
  PreparedSkillContext,
} from "./types.ts";
import {
  HARNESS_DEFAULT_TIME_LIMIT_MS,
  WORKER_RESULT_MAX_BYTES,
} from "./types.ts";
import { RepositoryExecutionContextSchema } from "../../../packages/contracts/src/repository-inspection.ts";
import { implementGoal } from "./implement-prompt.ts";
import {
  type AccountHomeFor,
  accountSourceDir,
  type HarnessCredentials,
  harnessCredentials,
  meteredModelKey,
  type ModelKeyVariables,
  type ReadModelKey,
  redactionSourceDir,
} from "./model-key.ts";
import {
  addTokens,
  isTokenCount,
  recordProviderRun,
} from "./measured-usage.ts";

const PI_ACTION = "harness.implement";
const MAX_STREAM_LINE_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_EVENTS = 512;
const MAX_EVENT_BYTES = 16 * 1024;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const MAX_SESSION_ID_LENGTH = 128;
const MAX_SESSION_PATH_LENGTH = 1_024;
const PI_CHECKPOINT_SIDECAR = ".bakery-checkpoint.json";
const PI_AUTH_FILE = "auth.json";
const PI_MODELS_FILE = "models.json";
const PI_STOP_GRACE_MS = 1_000;
const PI_COMMAND_WAIT_MS = 750;
const PI_START_WAIT_MS = 30_000;
const PI_VERSION_WAIT_MS = 2_000;
const PI_TOOLS = "read,edit,write,grep,find,ls";

/** The edit actions implemented by the Pi RPC adapter. */
export const PI_HARNESS_SUPPORTED_ACTIONS = [
  PI_ACTION,
  HARNESS_REPAIR_ACTION,
] as const;
const PI_FAULT_NAMING = Object.freeze({
  prefix: "PI_HARNESS",
  title: "The Pi harness could not complete the bounded task",
});
/** Pi RPC supports streaming and resumable sessions; controls are opt-in. */
export const PI_HARNESS_CAPABILITIES: readonly string[] = Object.freeze([
  "stream",
  "resume",
  "steer",
  "follow_up",
]);

export type PiHarnessControlAction = "steer_message" | "follow_up_message";
export type PiHarnessControlDisposition =
  | "accepted"
  | "unsupported"
  | "rejected";
export type PiHarnessControl = {
  send(
    action: PiHarnessControlAction,
    messageId: string,
    body: string,
  ): Promise<PiHarnessControlDisposition>;
};

export type PiHarnessOptions = {
  /**
   * Where this worker reaches Bakery (#404).
   *
   * The `bakery` command inside a session needs an address, and a session's
   * child environment carries no secret to find one with: the worker passes this
   * and the credential *file's* path, nothing more.
   */
  readonly gatewayUrl?: string;
  /**
   * Whether this worker has the design tool `rpi.design` declares (the
   * `paper` capability). Off unless set: a worker without it refuses the step as
   * capability_unavailable rather than doing design work with no tool.
   */
  designToolAvailable?: boolean;
  /** Reads the attempt's pinned inputs; required only when a step declares inputs. */
  readonly readAttemptContext?: ReadAttemptContext;
  readonly readModelKey?: ReadModelKey;
  /** Configured output redaction secrets; also withheld from published patches. */
  readonly redactionSecrets?: readonly string[];
  readonly groupKillExecutable?: string;
  readonly publishFor: (assignment: JobAssignment) => PublishArtifact;
  readonly repositoryFor: (
    assignment: JobAssignment,
  ) => string | Promise<string>;
  readonly readBaseBundle?: BaseBundleReader;
  readonly readMergeBase?: MergeBaseReader;
  readonly timeLimitMs?: number;
  readonly piExecutable?: string;
  /** Model pattern passed as --model; pi folds the effort into the pattern suffix. */
  readonly model?: string;
  /** Reasoning effort folded into the --model pattern's `:<level>` suffix. */
  readonly effort?: string;
  /** Private worker state root for per-attempt Pi agent/session files. */
  readonly stateDir?: string;
  /**
   * Fixed harness repository. With `stateDir`, a durable restore marker lets a
   * restarted worker recover an interrupted run and report a dirty clone.
   */
  readonly repository?: string;
  /**
   * Explicit source of the operator's Pi auth.json; never passed to the child.
   * Required: a run without credentials fails closed before the CLI starts.
   */
  readonly piAgentSourceDir: string;
  readonly accountHomeFor?: AccountHomeFor;
  readonly toolGateway?: ToolGatewayFactory;
  /** Worker-advertised control capabilities. */
  readonly capabilities?: readonly string[];
  readonly eventRecorder?: PiHarnessEventRecorder;
  readonly registerControl?: (control: PiHarnessControl | undefined) => void;
  readonly inner?: WorkerExecutor;
};

type JsonObject = Record<string, unknown>;
type PiHarnessEvent = JsonObject & { type: string };
type PiSessionEvidence = {
  readonly relativePath: string;
  readonly sha256: string;
};
type PiCheckpointMetadata = {
  readonly schemaVersion: 1;
  readonly repositoryId: string;
  readonly agentSessionId: string;
  readonly nativeSessionId: string;
  readonly checkpointToken: string;
  readonly worktreeRevision: string;
  /** First line of `pi --version` that wrote the session; resume needs an exact match. */
  readonly harnessVersion: string;
  readonly sessionFile: string;
  readonly sessionFileSha256: string;
};

type PiStreamState = {
  sessionId?: string;
  sessionFile?: string;
  provider?: string | undefined;
  model?: string;
  events: PiHarnessEvent[];
  currentMessage?: JsonObject;
  currentMessageBytes?: number;
  providerUsage: JsonObject | null;
  /** Turns started so far (one `turn_start` per model turn). */
  turns: number;
  /** Text blocks of the assistant messages that ended, in order. */
  answerText: string[];
  lastMessageText?: string;
  /** Dollars the provider reported across ended messages. */
  costUsd: number;
  /** Tokens reported by ended messages that carried no dollar cost. */
  unpricedTokens: number;
  inputTokens: number | null;
  outputTokens: number | null;
  promptDisposition?: string;
  settled: boolean;
  aborted: boolean;
  providerFailure: boolean;
  malformed: boolean;
  truncated: boolean;
  contradictory: boolean;
  parseFailure: boolean;
};

export class PiHarnessEventRecorder {
  #events: PiHarnessEvent[] = [];

  record(event: PiHarnessEvent): void {
    if (this.#events.length < MAX_EVENTS) {
      this.#events.push(cloneRecord(event) as PiHarnessEvent);
    }
  }

  snapshot(): readonly PiHarnessEvent[] {
    return this.#events.map((value) => cloneRecord(value) as PiHarnessEvent);
  }
}
function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textField(
  record: JsonObject,
  names: readonly string[],
): string | undefined {
  for (const name of names) {
    const value = record[name];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function safeStateSegment(value: string | undefined): value is string {
  return value !== undefined && value !== "." && value !== ".." &&
    /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

function pathInside(root: string, candidate: string): boolean {
  const child = relative(resolve(root), resolve(candidate));
  return child === "" ||
    (!child.startsWith("..") && child !== ".." && !child.includes("/../"));
}

function cloneRecord(value: JsonObject): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function checkpointToken(record: JsonObject): string | undefined {
  return textField(record, [
    "checkpointToken",
    "checkpoint",
    "sessionFile",
    "sessionPath",
    "resumeToken",
    "resumeHandleRef",
  ]);
}

function sessionIdentity(record: JsonObject): string | undefined {
  return textField(record, [
    "nativeSessionId",
    "sessionId",
    "piSessionId",
    "sessionIdentity",
  ]);
}

// Checkpoints ship inside worker results, where the server resolves every
// sessionId key as a Bakery agent session; the native Pi id never uses it.
function checkpointSessionIdentity(record: JsonObject): string | undefined {
  return textField(record, ["nativeSessionId"]);
}

// Keys the server resolves as run-scoped references anywhere in a result.
const WORKER_REFERENCE_KEYS = new Set([
  "sessionId",
  "checkRunIds",
  "snapshotId",
]);

function withoutReferenceKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutReferenceKeys);
  if (!isRecord(value)) return value;
  const result: JsonObject = {};
  for (const [key, child] of Object.entries(value)) {
    if (!WORKER_REFERENCE_KEYS.has(key)) {
      result[key] = withoutReferenceKeys(child);
    }
  }
  return result;
}

function worktreeRevision(record: JsonObject): string | undefined {
  return textField(record, [
    "worktreeRevision",
    "baseSha",
    "revision",
    "headSha",
  ]);
}

function resumeRequest(input: JsonObject): JsonObject | undefined {
  for (const name of ["resume", "piResume", "resumeRequest"]) {
    if (isRecord(input[name])) return input[name];
  }
  if (
    typeof input.resumeSessionId === "string" ||
    typeof input.piSessionId === "string" ||
    typeof input.sessionFile === "string"
  ) return input;
  return undefined;
}

function matchingPiResumeCheckpoint(
  assignment: Pick<JobAssignment, "agentSessionId" | "currentCheckpoints">,
  inputValue: unknown,
  baseSha: string,
): JsonObject | undefined {
  const input = isRecord(inputValue) ? inputValue : {};
  const request = resumeRequest(input);
  const checkpoints: JsonObject[] = [];
  for (const value of assignment.currentCheckpoints) {
    if (isRecord(value)) checkpoints.push(value);
  }
  if (request) {
    const requestedSession = sessionIdentity(request) ??
      textField(request, ["resumeSessionId"]);
    const requestedRevision = worktreeRevision(request);
    const requestedCheckpoint = checkpointToken(request);
    if (
      !requestedSession || !requestedRevision ||
      requestedRevision !== baseSha ||
      !requestedCheckpoint || request.eligible === false ||
      request.resumeEligible === false || request.checkpointEligible === false
    ) return undefined;
    return checkpoints.find((checkpoint) =>
      assignment.agentSessionId !== undefined &&
      checkpoint.agentSessionId === assignment.agentSessionId &&
      checkpoint.eligible !== false &&
      checkpoint.resumeEligible !== false &&
      checkpoint.checkpointEligible !== false &&
      checkpointSessionIdentity(checkpoint) === requestedSession &&
      worktreeRevision(checkpoint) === baseSha &&
      checkpointToken(checkpoint) === requestedCheckpoint
    );
  }
  return checkpoints.find((checkpoint) =>
    assignment.agentSessionId !== undefined &&
    checkpoint.agentSessionId === assignment.agentSessionId &&
    checkpoint.eligible !== false &&
    checkpoint.resumeEligible !== false &&
    checkpoint.checkpointEligible !== false &&
    checkpointSessionIdentity(checkpoint) !== undefined &&
    worktreeRevision(checkpoint) === baseSha &&
    checkpointToken(checkpoint) !== undefined
  );
}

/** Returns a session-file token only when identity, revision and checkpoint proof match. */
export function selectPiResumeSessionFile(
  assignment: Pick<JobAssignment, "agentSessionId" | "currentCheckpoints">,
  inputValue: unknown,
  baseSha: string,
): string | undefined {
  return checkpointToken(
    matchingPiResumeCheckpoint(assignment, inputValue, baseSha) ?? {},
  );
}

function piHarnessFault(
  code: string,
  detail: string,
  status: number,
  retryable: boolean,
): ExecutionOutcome {
  return commonHarnessFault(
    code,
    detail,
    status,
    retryable,
    "The Pi harness could not complete the bounded task",
  );
}

function boundedEvent(event: PiHarnessEvent): PiHarnessEvent {
  const serialized = JSON.stringify(event);
  if (utf8ByteLength(serialized) <= MAX_EVENT_BYTES) return event;
  return { type: event.type, truncated: true };
}

function truncateUtf8(value: string, maximumBytes: number): string {
  if (utf8ByteLength(value) <= maximumBytes) return value;
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = utf8ByteLength(character);
    if (bytes + characterBytes > maximumBytes) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}

function boundedMessage(message: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const field of ["role", "stopReason"] as const) {
    if (typeof message[field] === "string") {
      result[field] = truncateUtf8(message[field] as string, 128);
    }
  }
  const content = Array.isArray(message.content) ? message.content : [];
  const boundedContent: JsonObject[] = [];
  for (const value of content.slice(0, 64)) {
    if (!isRecord(value)) continue;
    const block: JsonObject = {};
    for (const field of ["type", "id", "name"] as const) {
      if (typeof value[field] === "string") {
        block[field] = truncateUtf8(value[field] as string, 128);
      }
    }
    for (const field of ["text", "thinking"] as const) {
      if (typeof value[field] === "string") {
        block[field] = truncateUtf8(value[field] as string, 4 * 1024);
      }
    }
    if (isRecord(value.arguments)) {
      // Tool arguments are model-authored; drop server reference keys so they
      // cannot be resolved as Bakery references when the result is posted.
      const argumentsValue = withoutReferenceKeys(
        cloneRecord(value.arguments),
      ) as JsonObject;
      block.arguments = utf8ByteLength(JSON.stringify(argumentsValue)) <= 2_048
        ? argumentsValue
        : { truncated: true };
    } else if (typeof value.arguments === "string") {
      block.arguments = truncateUtf8(value.arguments, 2_048);
    }
    boundedContent.push(block);
  }
  let candidate: JsonObject = { ...result, content: boundedContent };
  while (
    boundedContent.length > 0 &&
    utf8ByteLength(JSON.stringify(candidate)) > MAX_EVENT_BYTES
  ) {
    boundedContent.pop();
    candidate = { ...result, content: boundedContent };
  }
  return utf8ByteLength(JSON.stringify(candidate)) <= MAX_EVENT_BYTES
    ? candidate
    : { truncated: true };
}

function boundedResultEvent(event: PiHarnessEvent): PiHarnessEvent {
  const result: JsonObject = { type: event.type };
  if (typeof event.aborted === "boolean") result.aborted = event.aborted;
  if (typeof event.willRetry === "boolean") result.willRetry = event.willRetry;
  if (isRecord(event.message)) result.message = boundedMessage(event.message);
  if (isRecord(event.toolCall)) {
    const bounded = boundedMessage({ content: [event.toolCall] }).content;
    if (Array.isArray(bounded) && isRecord(bounded[0])) {
      result.toolCall = bounded[0];
    }
  }
  return boundedEvent(result as PiHarnessEvent);
}

function boundedResultEvents(
  fixedResult: JsonObject,
  events: readonly PiHarnessEvent[],
  leading: readonly PiHarnessEvent[] = [],
): PiHarnessEvent[] {
  const selected: PiHarnessEvent[] = [...leading];
  for (const event of events) {
    const candidate = {
      ...fixedResult,
      events: [...selected, boundedResultEvent(event)],
    };
    const envelope = { status: "completed", result: candidate };
    if (utf8ByteLength(JSON.stringify(envelope)) >= WORKER_RESULT_MAX_BYTES) {
      break;
    }
    selected.push(candidate.events.at(-1) as PiHarnessEvent);
  }
  return selected;
}

function numberIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) &&
      value >= 0 &&
      value < 1_024
    ? value
    : undefined;
}

function messageContent(message: JsonObject): unknown[] {
  return Array.isArray(message.content) ? [...message.content] : [];
}

function replaceMessageBlock(
  message: JsonObject,
  index: number,
  block: JsonObject,
): JsonObject {
  const content = messageContent(message);
  content[index] = block;
  return { ...message, content };
}

class PiRpcParser {
  #pending: Uint8Array[] = [];
  #pendingBytes = 0;
  #overflow = false;
  readonly state: PiStreamState = {
    events: [],
    providerUsage: null,
    turns: 0,
    answerText: [],
    costUsd: 0,
    unpricedTokens: 0,
    inputTokens: null,
    outputTokens: null,
    settled: false,
    aborted: false,
    providerFailure: false,
    malformed: false,
    truncated: false,
    contradictory: false,
    parseFailure: false,
  };

  private readonly onResponse: (record: JsonObject) => void;
  private readonly onParseFailure: () => void;
  private readonly onSettled: () => void;
  private readonly eventRecorder?: PiHarnessEventRecorder;
  constructor(
    onResponse: (record: JsonObject) => void,
    onParseFailure: () => void,
    onSettled: () => void,
    eventRecorder?: PiHarnessEventRecorder,
  ) {
    this.onResponse = onResponse;
    this.onParseFailure = onParseFailure;
    this.onSettled = onSettled;
    this.eventRecorder = eventRecorder;
  }

  feed(chunk: Uint8Array): void {
    if (this.#overflow || chunk.byteLength === 0) return;
    let start = 0;
    for (
      let index = chunk.indexOf(0x0a);
      index !== -1;
      index = chunk.indexOf(0x0a, start)
    ) {
      this.extendLine(chunk.subarray(start, index));
      if (this.#overflow) return;
      this.parseLine(this.takeLine());
      if (this.#overflow) return;
      start = index + 1;
    }
    this.extendLine(chunk.subarray(start));
  }

  private extendLine(part: Uint8Array): void {
    this.#pending.push(part.slice());
    this.#pendingBytes += part.byteLength;
    if (this.#pendingBytes > MAX_STREAM_LINE_BYTES) this.failOverflow();
  }

  private takeLine(): Uint8Array {
    const line = new Uint8Array(this.#pendingBytes);
    let offset = 0;
    for (const part of this.#pending) {
      line.set(part, offset);
      offset += part.byteLength;
    }
    this.#pending = [];
    this.#pendingBytes = 0;
    return line.at(-1) === 0x0d ? line.subarray(0, -1) : line;
  }

  finish(): void {
    if (this.#overflow) return;
    if (this.#pendingBytes > 0) {
      this.state.truncated = true;
      this.state.malformed = true;
      this.state.parseFailure = true;
      this.onParseFailure();
      this.#pending = [];
      this.#pendingBytes = 0;
    }
  }

  private failOverflow(): void {
    this.#overflow = true;
    this.state.malformed = true;
    this.state.truncated = true;
    this.state.parseFailure = true;
    this.onParseFailure();
  }

  private failParse(): void {
    this.state.malformed = true;
    this.state.parseFailure = true;
    this.onParseFailure();
  }

  private parseLine(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) {
      this.failParse();
      return;
    }
    let line: string;
    try {
      line = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      this.failParse();
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.failParse();
      return;
    }
    if (!isRecord(value) || typeof value.type !== "string") {
      this.failParse();
      return;
    }
    if (value.type === "response") {
      if (typeof value.id !== "string" || value.id.length === 0) {
        this.failParse();
        return;
      }
      this.onResponse(value);
      return;
    }
    this.parseEvent(value);
  }

  private bindSession(value: string | undefined): void {
    if (
      !value || value.length > MAX_SESSION_ID_LENGTH || !safeStateSegment(value)
    ) {
      this.state.malformed = true;
      return;
    }
    if (this.state.sessionId && this.state.sessionId !== value) {
      this.state.contradictory = true;
      return;
    }
    this.state.sessionId = value;
  }

  private appendEvent(event: PiHarnessEvent): void {
    const bounded = boundedEvent(event);
    if (this.state.events.length < MAX_EVENTS) this.state.events.push(bounded);
    this.eventRecorder?.record(bounded);
  }

  private parseEvent(value: JsonObject): void {
    const eventSession = textField(value, ["sessionId", "session_id"]);
    if (eventSession) this.bindSession(eventSession);
    const type = value.type as string;
    switch (type) {
      case "session": {
        this.bindSession(textField(value, ["id", "sessionId"]));
        const sessionFile = textField(value, ["sessionFile", "sessionPath"]);
        if (sessionFile) this.state.sessionFile = sessionFile;
        this.appendEvent({ type });
        return;
      }
      case "agent_start":
        this.appendEvent({ type });
        return;
      case "turn_start":
        this.state.turns++;
        this.appendEvent({ type });
        return;
      case "message_start": {
        const message = isRecord(value.message)
          ? cloneRecord(value.message)
          : undefined;
        if (message) this.setCurrentMessage(message);
        this.appendEvent({ type, ...(message ? { message } : {}) });
        return;
      }
      case "message_update": {
        const usage = isRecord(value.usage)
          ? cloneRecord(value.usage)
          : undefined;
        if (usage) this.state.providerUsage = usage;
        const assistantMessageEvent = isRecord(value.assistantMessageEvent)
          ? cloneRecord(value.assistantMessageEvent)
          : undefined;
        if (assistantMessageEvent) {
          this.applyAssistantMessageEvent(assistantMessageEvent);
        }
        this.appendEvent({
          type,
          ...(usage ? { usage } : {}),
          ...(assistantMessageEvent ? { assistantMessageEvent } : {}),
        });
        return;
      }
      case "message_end": {
        const message = isRecord(value.message)
          ? cloneRecord(value.message)
          : undefined;
        if (message) {
          this.setCurrentMessage(message);
          if (message.stopReason === "error") this.state.providerFailure = true;
          this.recordEndedMessage(message);
        }
        this.appendEvent({ type, ...(message ? { message } : {}) });
        return;
      }
      case "turn_end": {
        const message = isRecord(value.message)
          ? cloneRecord(value.message)
          : undefined;
        this.appendEvent({
          type,
          ...(message ? { message } : {}),
          ...(Array.isArray(value.toolResults)
            ? { toolResults: value.toolResults }
            : {}),
        });
        return;
      }
      case "agent_end":
        this.appendEvent({
          type,
          ...(Array.isArray(value.messages)
            ? { messages: value.messages }
            : {}),
          ...(typeof value.willRetry === "boolean"
            ? { willRetry: value.willRetry }
            : {}),
        });
        return;
      case "agent_settled":
        this.state.settled = true;
        this.state.aborted = value.aborted === true;
        this.appendEvent({ type, aborted: this.state.aborted });
        this.onSettled();
        return;
      case "toolcall_end":
        if (isRecord(value.toolCall)) {
          this.applyAssistantMessageEvent({
            type,
            contentIndex: value.contentIndex,
            toolCall: value.toolCall,
          });
        }
        this.appendEvent({
          type,
          ...(isRecord(value.toolCall) ? { toolCall: value.toolCall } : {}),
        });
        return;
      case "message_error":
      case "extension_error":
        this.state.providerFailure = true;
        this.appendEvent({
          type,
          ...(textField(value, ["error"])
            ? { error: textField(value, ["error"]) }
            : {}),
        });
        return;
      default:
        return;
    }
  }

  /** Keeps what a freeform session needs from an ended assistant message. */
  private recordEndedMessage(message: JsonObject): void {
    if (message.role !== "assistant") return;
    const texts = messageContent(message).flatMap((block) =>
      isRecord(block) && block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : []
    );
    this.state.answerText.push(
      ...texts.slice(0, Math.max(0, 200 - this.state.answerText.length)),
    );
    if (texts.some((text) => text.trim() !== "")) {
      this.state.lastMessageText = texts.join("\n");
    }
    const usage = isRecord(message.usage) ? message.usage : undefined;
    if (usage === undefined) return;
    this.state.inputTokens = addTokens(
      this.state.inputTokens,
      [usage.input, usage.cacheRead, usage.cacheWrite],
      isTokenCount,
    );
    this.state.outputTokens = addTokens(
      this.state.outputTokens,
      [usage.output],
      isTokenCount,
    );
    const cost = isRecord(usage.cost) ? usage.cost.total : undefined;
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
      this.state.costUsd += cost;
    } else if (
      typeof usage.totalTokens === "number" &&
      Number.isFinite(usage.totalTokens)
    ) this.state.unpricedTokens += usage.totalTokens;
  }

  private markStateOverflow(): void {
    this.state.truncated = true;
    this.state.malformed = true;
  }

  private setCurrentMessage(message: JsonObject): void {
    const messageBytes = utf8ByteLength(JSON.stringify(message));
    if (messageBytes > MAX_STATE_BYTES) {
      this.markStateOverflow();
      return;
    }
    this.state.currentMessage = message;
    this.state.currentMessageBytes = messageBytes;
  }

  private appendMessageText(
    current: JsonObject,
    index: number,
    existing: JsonObject,
    field: "text" | "thinking" | "arguments",
    delta: string,
    type?: string,
  ): void {
    const previous = typeof existing[field] === "string"
      ? existing[field] as string
      : "";
    const next = `${previous}${delta}`;
    if (utf8ByteLength(next) > MAX_STATE_BYTES) {
      this.markStateOverflow();
      return;
    }
    const nextMessage = replaceMessageBlock(current, index, {
      ...existing,
      ...(type === undefined ? {} : { type }),
      [field]: next,
    });
    if (typeof existing[field] !== "string") {
      this.setCurrentMessage(nextMessage);
      return;
    }
    const currentBytes = this.state.currentMessageBytes ??
      utf8ByteLength(JSON.stringify(current));
    const deltaBytes = Math.max(
      0,
      utf8ByteLength(JSON.stringify(delta)) - 2,
    );
    if (currentBytes + deltaBytes > MAX_STATE_BYTES) {
      this.markStateOverflow();
      return;
    }
    this.state.currentMessage = nextMessage;
    this.state.currentMessageBytes = currentBytes + deltaBytes;
  }

  private applyAssistantMessageEvent(event: JsonObject): void {
    const type = typeof event.type === "string" ? event.type : "";
    if (type === "error") this.state.providerFailure = true;
    const index = numberIndex(event.contentIndex);
    if (index === undefined || !this.state.currentMessage) return;
    const current = this.state.currentMessage;
    const currentContent = messageContent(current);
    const existing = isRecord(currentContent[index])
      ? currentContent[index] as JsonObject
      : {};
    if (type === "text_start") {
      this.setCurrentMessage(replaceMessageBlock(current, index, {
        type: "text",
        text: "",
      }));
    } else if (type === "text_delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      this.appendMessageText(current, index, existing, "text", delta, "text");
    } else if (type === "text_end") {
      const content = typeof event.content === "string" ? event.content : "";
      if (utf8ByteLength(content) > MAX_STATE_BYTES) {
        this.markStateOverflow();
        return;
      }
      this.setCurrentMessage(replaceMessageBlock(current, index, {
        ...existing,
        type: "text",
        text: content,
      }));
    } else if (type === "thinking_start") {
      this.setCurrentMessage(replaceMessageBlock(current, index, {
        type: "thinking",
        thinking: "",
      }));
    } else if (type === "thinking_delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      this.appendMessageText(
        current,
        index,
        existing,
        "thinking",
        delta,
        "thinking",
      );
    } else if (type === "thinking_end") {
      const content = typeof event.content === "string" ? event.content : "";
      if (utf8ByteLength(content) > MAX_STATE_BYTES) {
        this.markStateOverflow();
        return;
      }
      this.setCurrentMessage(replaceMessageBlock(current, index, {
        ...existing,
        type: "thinking",
        thinking: content,
      }));
    } else if (type === "toolcall_start") {
      this.setCurrentMessage(replaceMessageBlock(current, index, {
        type: "toolCall",
        id: textField(event, ["id"]) ?? "",
        name: textField(event, ["toolName"]) ?? "",
        arguments: "",
      }));
    } else if (type === "toolcall_delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      this.appendMessageText(
        current,
        index,
        existing,
        "arguments",
        delta,
      );
    } else if (type === "toolcall_end" && isRecord(event.toolCall)) {
      // The completed tool call replaces all deltas for this content block.
      this.setCurrentMessage(
        replaceMessageBlock(current, index, cloneRecord(event.toolCall)),
      );
    }
  }

  updateStateFromResponse(record: JsonObject): void {
    if (record.command !== "get_state" || record.success !== true) return;
    const data = isRecord(record.data) ? record.data : {};
    this.bindSession(textField(data, ["sessionId", "id"]));
    const sessionFile = textField(data, ["sessionFile", "sessionPath"]);
    if (sessionFile) {
      if (sessionFile.length > MAX_SESSION_PATH_LENGTH) {
        this.state.malformed = true;
      } else this.state.sessionFile = sessionFile;
    }
    const model = isRecord(data.model) ? data.model : undefined;
    if (model) {
      this.state.model = textField(model, ["id", "modelId", "name"]);
      this.state.provider = textField(model, ["provider"]);
    }
  }
}

type PiResponseWaiter = {
  readonly resolve: (response: JsonObject) => void;
  readonly reject: (error: unknown) => void;
};

type PiRpcRun = {
  readonly parser: PiRpcParser;
  readonly stderrDiagnostic: () => string;
  readonly send: (
    command: JsonObject,
    timeoutMs?: number,
  ) => Promise<JsonObject>;
  readonly waitForSettledOrExit: () => Promise<void>;
  readonly rearm: () => void;
  readonly close: (reason: "normal" | "abort" | "timeout") => Promise<{
    code: number;
    timedOut: boolean;
    teardown: HarnessGroupTeardown | "not-needed";
  }>;
  readonly control: PiHarnessControl;
};

async function createPiRpcRun(options: {
  readonly executable: string;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly environment: HarnessChildEnvironment;
  readonly output?: NativeOutputSink;
  readonly capabilities: readonly string[];
  readonly eventRecorder?: PiHarnessEventRecorder;
  readonly groupKillExecutable?: string;
}): Promise<PiRpcRun> {
  const child = await spawnHarnessProcess(options);
  const writer = child.stdin.getWriter();
  const parserWaiters = new Map<string, PiResponseWaiter>();
  let writeTail = Promise.resolve();
  const kills = new HarnessKillTracker();
  let timedOut = false;
  let closed = false;
  let stopping = false;
  let canceling = false;
  let stopPromise: Promise<void> | undefined;
  let stderrBytes = new Uint8Array(0);
  let settled = Promise.withResolvers<void>();
  const processExited = Promise.withResolvers<number>();
  const protocolFailed = Promise.withResolvers<void>();

  const appendStderr = (chunk: Uint8Array) => {
    if (stderrBytes.byteLength >= MAX_STDERR_BYTES) return;
    const remaining = MAX_STDERR_BYTES - stderrBytes.byteLength;
    const next = new Uint8Array(
      stderrBytes.byteLength + Math.min(remaining, chunk.byteLength),
    );
    next.set(stderrBytes);
    next.set(chunk.subarray(0, remaining), stderrBytes.byteLength);
    stderrBytes = next;
  };
  const rejectWaiters = (error: Error) => {
    for (const waiter of parserWaiters.values()) waiter.reject(error);
    parserWaiters.clear();
  };
  const parser = new PiRpcParser(
    (record) => {
      if (record.command === "get_state") {
        parser.updateStateFromResponse(record);
      }
      const id = typeof record.id === "string" ? record.id : undefined;
      if (id) {
        const waiter = parserWaiters.get(id);
        if (waiter) {
          parserWaiters.delete(id);
          waiter.resolve(record);
        }
      }
      if (record.command === "prompt" && record.success === true) {
        const data = isRecord(record.data) ? record.data : {};
        parser.state.promptDisposition = textField(data, ["disposition"]);
      }
    },
    () => {
      const error = new Error("PI_HARNESS_PARSE_RESPONSE");
      rejectWaiters(error);
      protocolFailed.resolve();
    },
    () => settled.resolve(),
    options.eventRecorder,
  );

  const stdoutPump = pumpHarnessOutput(
    child.stdout,
    "stdout",
    options.output,
    kills.cutLiveLeader,
    (channel, chunk) => {
      if (channel === "stdout") parser.feed(chunk);
    },
  );
  const stderrPump = pumpHarnessOutput(
    child.stderr,
    "stderr",
    options.output,
    kills.cutLiveLeader,
    (channel, chunk) => {
      if (channel === "stderr") appendStderr(chunk);
    },
  );
  recordProviderRun({
    get provider() {
      return parser.state.provider;
    },
    get model() {
      return parser.state.model;
    },
    get inputTokens() {
      return parser.state.inputTokens;
    },
    get outputTokens() {
      return parser.state.outputTokens;
    },
    get costUsd() {
      return parser.state.inputTokens === null ||
          parser.state.unpricedTokens > 0
        ? null
        : parser.state.costUsd;
    },
  });
  const statusPromise = child.status.then(
    (status: { signal?: unknown; code: number }) => {
      const code = status.signal ? 128 + 9 : status.code;
      kills.markExited();
      processExited.resolve(code);
      rejectWaiters(new Error(`PI_HARNESS_CHILD_EXIT:${code}`));
      if (parser.state.settled) settled.resolve();
      return code;
    },
  );

  const send = async (
    command: JsonObject,
    timeoutMs = PI_COMMAND_WAIT_MS,
    internal = false,
  ): Promise<JsonObject> => {
    if (closed || (stopping && !internal)) {
      throw new Error("PI_HARNESS_RPC_CLOSED");
    }
    const id = typeof command.id === "string"
      ? command.id
      : crypto.randomUUID();
    const outbound = { ...command, id };
    const commandType = typeof command.type === "string"
      ? command.type
      : "unknown";
    const response = new Promise<JsonObject>((resolve, reject) => {
      parserWaiters.set(id, { resolve, reject });
    });
    writeTail = writeTail.then(async () => {
      const bytes = new TextEncoder().encode(`${JSON.stringify(outbound)}\n`);
      await writer.write(bytes);
    });
    try {
      await writeTail;
    } catch (error) {
      parserWaiters.delete(id);
      throw error;
    }
    const timer = setTimeout(() => {
      const waiter = parserWaiters.get(id);
      if (waiter) {
        parserWaiters.delete(id);
        waiter.reject(new Error(`PI_HARNESS_COMMAND_TIMEOUT:${commandType}`));
      }
    }, timeoutMs);
    try {
      return await Promise.race([
        response,
        protocolFailed.promise.then(() => {
          throw new Error("PI_HARNESS_PARSE_RESPONSE");
        }),
      ]);
    } finally {
      clearTimeout(timer);
      parserWaiters.delete(id);
    }
  };

  const closeWriter = async () => {
    try {
      await writer.close();
    } catch {
      // The child may have exited or already closed stdin.
    }
  };
  let teardownPromise: Promise<HarnessGroupTeardown> | undefined;
  const kill = () => {
    if (!kills.markKilled()) return;
    teardownPromise = killHarnessProcessGroup(
      child,
      options.groupKillExecutable,
    );
  };
  const settleTeardown = async (): Promise<
    HarnessGroupTeardown | "not-needed"
  > => teardownPromise ? await teardownPromise : "not-needed";
  const waitForExit = async (milliseconds: number): Promise<boolean> => {
    let timer = 0;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(
        () => resolve(false),
        milliseconds,
      ) as unknown as number;
    });
    const exited = processExited.promise.then(() => true as const);
    const result = await Promise.race([exited, timeout]);
    clearTimeout(timer);
    return result;
  };
  const stop = (reason: "abort" | "timeout") => {
    if (stopPromise) return stopPromise;
    stopping = true;
    canceling = true;
    if (reason === "timeout") timedOut = true;
    stopPromise = (async () => {
      if (!kills.killed) {
        await send({ type: "clear_queue" }, PI_COMMAND_WAIT_MS, true).catch(
          () => undefined,
        );
        await send({ type: "abort" }, PI_STOP_GRACE_MS, true).catch(
          () => undefined,
        );
      }
      await closeWriter();
      // A leader that honors the RPC abort and exits can still leave detached
      // same-group descendants, so the group is always signaled and awaited.
      const exited = await waitForExit(PI_STOP_GRACE_MS);
      kill();
      if (!exited) await waitForExit(PI_STOP_GRACE_MS);
      await teardownPromise;
    })();
    return stopPromise;
  };
  const waitForSettledOrExit = async (): Promise<void> => {
    await Promise.race([
      settled.promise,
      processExited.promise.then(() => undefined),
      protocolFailed.promise,
    ]);
  };
  const rearm = () => {
    parser.state.settled = false;
    parser.state.aborted = false;
    settled = Promise.withResolvers<void>();
  };
  const control: PiHarnessControl = {
    send: async (action, messageId, body) => {
      const capability = action === "steer_message" ? "steer" : "follow_up";
      if (!options.capabilities.includes(capability)) return "unsupported";
      if (closed || kills.killed || stopping || parser.state.settled) {
        return "rejected";
      }
      const response = await send({
        type: "prompt",
        message: body,
        streamingBehavior: action === "steer_message" ? "steer" : "followUp",
        id: messageId,
      }).catch(() => undefined);
      if (
        canceling || closed || kills.killed || !response ||
        response.success !== true
      ) return "rejected";
      return "accepted";
    },
  };
  const close = async (reason: "normal" | "abort" | "timeout") => {
    if (closed) {
      return {
        code: await statusPromise,
        timedOut,
        teardown: await settleTeardown(),
      };
    }
    stopping = true;
    if (reason === "abort" || reason === "timeout") {
      await stop(reason);
    } else {
      await closeWriter();
      if (!await waitForExit(PI_STOP_GRACE_MS)) {
        kill();
        await waitForExit(PI_STOP_GRACE_MS);
      }
      await teardownPromise;
    }
    closed = true;
    parser.finish();
    const code = await statusPromise;
    await Promise.allSettled([stdoutPump, stderrPump]);
    return { code, timedOut, teardown: await settleTeardown() };
  };

  // Process completion before a settled event is a protocol failure, not success.
  void statusPromise.then(() => {
    if (!parser.state.settled) settled.resolve();
  });
  return {
    parser,
    stderrDiagnostic: () => boundedNativeDiagnostic(stderrBytes),
    send,
    waitForSettledOrExit,
    rearm,
    close,
    control,
  };
}

async function sweepPiAttemptDirectories(stateDir: string): Promise<void> {
  const root = join(stateDir, "pi-harness");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "sessions" && entry.isDirectory()) continue;
    await rm(join(root, entry.name), { recursive: true }).catch(
      (error) => {
        if (!isNotFound(error)) throw error;
      },
    );
  }
}

type PiCredentialFile = typeof PI_AUTH_FILE | typeof PI_MODELS_FILE;

function piProviderPart(
  file: PiCredentialFile,
  parsed: unknown,
  provider: string | undefined,
): unknown {
  if (provider === undefined) return parsed;
  const entries = file === PI_AUTH_FILE
    ? parsed
    : isRecord(parsed)
    ? parsed.providers
    : undefined;
  if (!isRecord(entries) || !Object.hasOwn(entries, provider)) return undefined;
  const only = { [provider]: entries[provider] };
  return file === PI_AUTH_FILE ? only : { providers: only };
}

async function piModelProvider(
  source: string,
  model: string | undefined,
): Promise<string | undefined> {
  const slash = model?.indexOf("/") ?? -1;
  if (model === undefined || slash <= 0) return undefined;
  const provider = model.slice(0, slash);
  const loginFits = await piAuthSecrets(source, undefined).then(
    () => true,
    () => false,
  );
  if (loginFits && await piModelKeys(source, undefined) !== null) {
    return undefined;
  }
  const listed = async (file: PiCredentialFile): Promise<boolean> => {
    let found = false;
    await harnessCredentialSecrets(join(source, file), (parsed) => {
      found = piProviderPart(file, parsed, provider) !== undefined;
    });
    return found;
  };
  let inLogin: boolean;
  try {
    inLogin = await listed(PI_AUTH_FILE);
  } catch {
    return undefined;
  }
  const inModels = await listed(PI_MODELS_FILE).catch(() => false);
  return inModels || (!loginFits && inLogin) ? provider : undefined;
}

async function preparePiAuth(
  sourceRoot: string,
  destinationRoot: string,
  model: string | undefined,
): Promise<void> {
  const sourceInfo = await lstat(sourceRoot).catch((error) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  if (!sourceInfo) throw new Error("PI_HARNESS_AUTH_UNAVAILABLE");
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
    throw new Error("PI_HARNESS_AUTH_SOURCE_INVALID");
  }
  const provider = await piModelProvider(sourceRoot, model);
  const readableModels = await piModelKeys(sourceRoot, provider) !== null;
  let copied = 0;
  const files: readonly PiCredentialFile[] = readableModels
    ? [PI_AUTH_FILE, PI_MODELS_FILE]
    : [PI_AUTH_FILE];
  for (const file of files) {
    const source = join(sourceRoot, file);
    const info = await lstat(source).catch((error) => {
      if (isNotFound(error)) return undefined;
      throw error;
    });
    if (!info) continue;
    if (
      info.isSymbolicLink() || !info.isFile() || info.size > MAX_STATE_BYTES
    ) throw new Error("PI_HARNESS_AUTH_FILE_INVALID");
    const part = provider === undefined ? undefined : piProviderPart(
      file,
      JSON.parse(await readFile(source, "utf8")),
      provider,
    );
    if (provider !== undefined && part === undefined) continue;
    await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
    const destination = join(destinationRoot, file);
    if (part === undefined) await copyFile(source, destination);
    else await writeFile(destination, JSON.stringify(part), { mode: 0o600 });
    await chmod(destination, 0o600);
    copied++;
  }
  if (copied === 0) throw new Error("PI_HARNESS_AUTH_UNAVAILABLE");
}

const PUBLIC_PROVIDER_HEADER =
  /^(accept|content-type|user-agent|referer|http-referer|x-title|anthropic-version|anthropic-beta|openai-beta)$/i;
const ENVIRONMENT_NAME = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

function piProviderKeys(models: unknown): unknown {
  const keys = new Set<string>();
  const take = (value: unknown): void => {
    if (typeof value !== "string") return;
    for (const token of value.split(/[\s'"]+/)) {
      if (!ENVIRONMENT_NAME.test(token)) keys.add(token);
    }
  };
  const walk = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    for (const [name, child] of Object.entries(value)) {
      if (name === "apiKey") take(child);
      else if (name === "headers" && isRecord(child)) {
        for (const [header, text] of Object.entries(child)) {
          if (!PUBLIC_PROVIDER_HEADER.test(header)) take(text);
        }
      } else walk(child);
    }
  };
  walk(models);
  return [...keys];
}

function piAuthSecrets(
  source: string,
  provider: string | undefined,
): Promise<readonly string[]> {
  return harnessCredentialSecrets(
    join(source, PI_AUTH_FILE),
    (parsed) => piProviderPart(PI_AUTH_FILE, parsed, provider),
  );
}

async function piModelKeys(
  source: string,
  provider: string | undefined,
): Promise<readonly string[] | null> {
  try {
    const login = await piAuthSecrets(source, provider);
    const keys = await harnessCredentialSecrets(
      join(source, PI_MODELS_FILE),
      (parsed) =>
        piProviderKeys(piProviderPart(PI_MODELS_FILE, parsed, provider)),
    );
    const bytes = [...new Set([...login, ...keys])]
      .reduce((sum, secret) => sum + utf8ByteLength(secret), 0);
    return bytes > NATIVE_OUTPUT_LIMITS.credentialSecretBytes ? null : keys;
  } catch {
    return null;
  }
}

async function piSourceSecrets(
  source: string,
  model: string | undefined,
): Promise<readonly string[]> {
  const provider = await piModelProvider(source, model);
  return [
    ...await piAuthSecrets(source, provider),
    ...await piModelKeys(source, provider) ?? [],
  ];
}

async function piAttemptDirectory(
  options: PiHarnessOptions,
  assignment: JobAssignment,
): Promise<
  { root: string; agentDir: string; sessionDir: string; home: string }
> {
  if (options.stateDir) {
    if (!safeStateSegment(assignment.attemptId)) {
      throw new Error("PI_HARNESS_ATTEMPT_ID_INVALID");
    }
    const stateDir = options.stateDir;
    await sweepAttemptRootOnce(
      resolve(stateDir, "pi-harness"),
      () => sweepPiAttemptDirectories(stateDir),
    );
    const root = join(options.stateDir, "pi-harness", assignment.attemptId);
    const agentDir = join(root, "agent");
    const sessionDir = join(root, "session");
    try {
      await mkdir(agentDir, { recursive: true, mode: 0o700 });
      await mkdir(sessionDir, { recursive: true, mode: 0o700 });
      await chmod(root, 0o700);
      await chmod(agentDir, 0o700);
      await chmod(sessionDir, 0o700);
      const home = await prepareHarnessHome(root);
      return { root, agentDir, sessionDir, home };
    } catch (error) {
      await rm(root, { recursive: true }).catch(() => undefined);
      throw error;
    }
  }
  const root = await mkdtemp(join(tmpdir(), "bakery-pi-harness-"));
  const agentDir = join(root, "agent");
  const sessionDir = join(root, "session");
  try {
    await mkdir(agentDir, { recursive: true, mode: 0o700 });
    await mkdir(sessionDir, { recursive: true, mode: 0o700 });
    const home = await prepareHarnessHome(root);
    return { root, agentDir, sessionDir, home };
  } catch (error) {
    await rm(root, { recursive: true }).catch(() => undefined);
    throw error;
  }
}

function piRepositoryId(assignment: JobAssignment): string | undefined {
  const input = isRecord(assignment.input) ? assignment.input : {};
  const repositoryId = textField(input, ["repositoryId"]);
  return safeStateSegment(repositoryId) ? repositoryId : undefined;
}

function piSessionStatePath(
  options: PiHarnessOptions,
  assignment: JobAssignment,
  sessionId: string,
): string | undefined {
  const repositoryId = piRepositoryId(assignment);
  if (
    !options.stateDir || !repositoryId ||
    !safeStateSegment(assignment.agentSessionId) ||
    !safeStateSegment(sessionId)
  ) return undefined;
  return join(
    options.stateDir,
    "pi-harness",
    "sessions",
    repositoryId,
    assignment.agentSessionId,
    sessionId,
  );
}

function checkpointSidecarPath(statePath: string): string {
  return join(statePath, PI_CHECKPOINT_SIDECAR);
}

async function validatePiSessionFile(
  filePath: string,
  sessionId: string,
): Promise<PiSessionEvidence | undefined> {
  const info = await lstat(filePath).catch(() => undefined);
  if (
    !info || info.isSymbolicLink() || !info.isFile() ||
    info.size > MAX_STATE_BYTES
  ) {
    return undefined;
  }
  const bytes = await readFile(filePath);
  let found = false;
  let recordCount = 0;
  const inspect = (line: Uint8Array): boolean => {
    if (line.byteLength === 0) return true;
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(line),
      );
    } catch {
      return false;
    }
    if (!isRecord(value) || ++recordCount > 4_096) return false;
    const identity = textField(value, ["id", "sessionId", "session_id"]);
    if (value.type === "session" && identity === sessionId) found = true;
    return true;
  };
  let start = 0;
  for (let index = 0; index < bytes.byteLength; index++) {
    if (bytes[index] !== 0x0a) continue;
    let end = index;
    if (end > start && bytes[index - 1] === 0x0d) end--;
    if (
      end - start > MAX_STREAM_LINE_BYTES ||
      !inspect(bytes.subarray(start, end))
    ) {
      return undefined;
    }
    start = index + 1;
  }
  if (
    bytes.byteLength - start > MAX_STREAM_LINE_BYTES ||
    (start < bytes.byteLength && !inspect(bytes.subarray(start)))
  ) return undefined;
  if (!found) return undefined;
  return {
    relativePath: filePath,
    sha256: await sha256Hex(bytes),
  };
}

async function verifiedPiCheckpointMetadata(
  statePath: string,
  assignment: JobAssignment,
  sessionId: string,
  checkpointTokenValue: string,
  baseSha: string,
  harnessVersion: string,
): Promise<PiCheckpointMetadata | undefined> {
  try {
    const metadataPath = checkpointSidecarPath(statePath);
    const info = await lstat(metadataPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size > 2_048) {
      return undefined;
    }
    const value: unknown = JSON.parse(await readFile(metadataPath, "utf8"));
    const repositoryId = piRepositoryId(assignment);
    if (
      !isRecord(value) || value.schemaVersion !== 1 ||
      typeof value.repositoryId !== "string" ||
      typeof value.agentSessionId !== "string" ||
      typeof value.nativeSessionId !== "string" ||
      typeof value.checkpointToken !== "string" ||
      typeof value.worktreeRevision !== "string" ||
      typeof value.harnessVersion !== "string" ||
      value.harnessVersion !== harnessVersion ||
      typeof value.sessionFile !== "string" ||
      typeof value.sessionFileSha256 !== "string" ||
      value.repositoryId !== repositoryId ||
      value.agentSessionId !== assignment.agentSessionId ||
      value.nativeSessionId !== sessionId ||
      value.checkpointToken !== checkpointTokenValue ||
      value.worktreeRevision !== baseSha ||
      !/^[0-9a-f]{64}$/i.test(value.sessionFileSha256)
    ) return undefined;
    const filePath = pathInside(statePath, join(statePath, value.sessionFile))
      ? join(statePath, value.sessionFile)
      : undefined;
    if (!filePath) return undefined;
    const evidence = await validatePiSessionFile(filePath, sessionId);
    if (
      !evidence || evidence.sha256 !== value.sessionFileSha256.toLowerCase()
    ) {
      return undefined;
    }
    return {
      schemaVersion: 1,
      repositoryId: value.repositoryId,
      agentSessionId: value.agentSessionId,
      nativeSessionId: value.nativeSessionId,
      checkpointToken: value.checkpointToken,
      worktreeRevision: value.worktreeRevision,
      harnessVersion: value.harnessVersion,
      sessionFile: value.sessionFile,
      sessionFileSha256: value.sessionFileSha256.toLowerCase(),
    };
  } catch {
    return undefined;
  }
}

async function preparePiResumeSession(
  options: PiHarnessOptions,
  assignment: JobAssignment,
  checkpoint: JsonObject | undefined,
  baseSha: string,
  sessionDir: string,
  harnessVersion: string,
): Promise<{ sessionId: string; sessionPath: string } | undefined> {
  if (!checkpoint || !options.stateDir) return undefined;
  const sessionId = checkpointSessionIdentity(checkpoint);
  const token = checkpointToken(checkpoint);
  if (!sessionId || !token) return undefined;
  const statePath = piSessionStatePath(options, assignment, sessionId);
  if (!statePath || !pathInside(options.stateDir, statePath)) return undefined;
  const metadata = await verifiedPiCheckpointMetadata(
    statePath,
    assignment,
    sessionId,
    token,
    baseSha,
    harnessVersion,
  );
  if (!metadata) return undefined;
  const source = join(statePath, metadata.sessionFile);
  if (!pathInside(statePath, source)) return undefined;
  const destination = join(sessionDir, `${sessionId}.jsonl`);
  await copyFile(source, destination);
  await chmod(destination, 0o600);
  return { sessionId, sessionPath: destination };
}

function sessionFileWithinDirectory(
  sessionDir: string,
  announcedSessionFile: string,
): string | undefined {
  if (announcedSessionFile.length === 0) return undefined;
  const candidate = announcedSessionFile.startsWith("/")
    ? resolve(announcedSessionFile)
    : resolve(sessionDir, announcedSessionFile);
  return pathInside(sessionDir, candidate) ? candidate : undefined;
}

async function retainPiSession(
  options: PiHarnessOptions,
  assignment: JobAssignment,
  sessionDir: string,
  sessionId: string,
  announcedSessionFile: string | undefined,
  baseSha: string,
  harnessVersion: string,
): Promise<
  { checkpoint: PiCheckpointMetadata; sessionFile: string } | undefined
> {
  const repositoryId = piRepositoryId(assignment);
  const statePath = piSessionStatePath(options, assignment, sessionId);
  if (!options.stateDir || !repositoryId || !statePath) return undefined;
  const sessionPath = announcedSessionFile === undefined
    ? undefined
    : sessionFileWithinDirectory(sessionDir, announcedSessionFile);
  if (!sessionPath) return undefined;
  const evidence = await validatePiSessionFile(sessionPath, sessionId);
  if (!evidence) return undefined;
  const destination = join(statePath, "session.jsonl");
  await mkdir(statePath, { recursive: true, mode: 0o700 });
  await chmod(statePath, 0o700);
  await copyFile(sessionPath, destination);
  await chmod(destination, 0o600);
  const relativeSessionFile = "session.jsonl";
  const checkpointTokenValue = relative(options.stateDir, destination)
    .replaceAll("\\", "/");
  const checkpoint: PiCheckpointMetadata = {
    schemaVersion: 1,
    repositoryId,
    agentSessionId: assignment.agentSessionId!,
    nativeSessionId: sessionId,
    checkpointToken: checkpointTokenValue,
    worktreeRevision: baseSha,
    harnessVersion,
    sessionFile: relativeSessionFile,
    sessionFileSha256: evidence.sha256,
  };
  const serialized = JSON.stringify(checkpoint);
  if (utf8ByteLength(serialized) > 2_048) return undefined;
  await writeFile(checkpointSidecarPath(statePath), serialized);
  await chmod(checkpointSidecarPath(statePath), 0o600);
  return { checkpoint, sessionFile: checkpointTokenValue };
}

type PiAttemptOptions =
  & PiHarnessOptions
  & Readonly<{ preparedSkills?: PreparedSkillContext }>;

async function executePiHarness(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: PiAttemptOptions,
  restore: HarnessRestoreTarget,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const input = isRecord(assignment.input) ? assignment.input : {};
  const repair = assignment.action === HARNESS_REPAIR_ACTION
    ? readRepairInput(assignment, PI_FAULT_NAMING)
    : undefined;
  if (repair !== undefined && "status" in repair) return repair;
  const planArtifact = input.planArtifact;
  const profile = RepositoryExecutionContextSchema.safeParse(
    input.repositoryProfile,
  );
  if (
    repair === undefined &&
    (typeof planArtifact !== "string" || !profile.success)
  ) {
    return piHarnessFault(
      "PI_HARNESS_INPUT_INVALID",
      "The Pi harness needs a plan artifact and a repository profile.",
      500,
      false,
    );
  }
  if (!safeStateSegment(assignment.attemptId)) {
    return piHarnessFault(
      "PI_HARNESS_INPUT_INVALID",
      "The Pi harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const worktree = await options.repositoryFor(assignment);
  const dirty = await requireCleanHarnessWorktree(worktree, "PI_HARNESS");
  if (dirty) return dirty;
  const baseMerge = watchBaseMerge();
  const fresh = await startFreshFromPinnedBase(
    worktree,
    assignment.input,
    assignment.attemptId,
    "PI_HARNESS",
    baseSupplierFor(options.readBaseBundle, assignment),
    {
      readMergeBase: mergeBaseSupplierFor(options.readMergeBase, assignment),
      onBaseNotMerged: baseMerge.onBaseNotMerged,
    },
  );
  if (fresh) return fresh;
  const startHead = await harnessHeadRevision(worktree, "PI_HARNESS");
  const repairStart = repair === undefined
    ? { restored: startHead }
    : await restoreRepairRevision(
      PI_FAULT_NAMING,
      worktree,
      repair.revision,
      startHead,
      assignment.attemptId,
      baseSupplierFor(options.readBaseBundle, assignment),
    );
  if ("fault" in repairStart) return repairStart.fault;
  const baseSha = repairStart.restored;
  restore.secrets = [
    assignment.leaseToken,
    ...(assignment.sessionCredential === undefined
      ? []
      : [assignment.sessionCredential]),
    ...(options.redactionSecrets ?? []),
  ];
  await recordHarnessRestoreTarget(
    restore,
    worktree,
    baseSha,
    harnessWorktreeGuard(options)?.stateDir,
  );
  await adoptRescuedWork(restore);
  const formatting = repair === undefined
    ? undefined
    : await formatRepairWorktree(
      repair,
      worktree,
      signal,
      undefined,
      repairFormatterCache(
        assignment,
        repair,
        harnessWorktreeGuard(options)?.stateDir,
        restore.secrets,
      ),
    );
  const formatOnly = await publishFormatterOnlyRepair(formatting, {
    assignment,
    repository: worktree,
    baseSha,
    signal,
    publish: options.publishFor(assignment),
    commitMessage: repair === undefined
      ? ""
      : repairCommitMessage(repair, briefInstructions(input)),
    commitUserEmail: "bakery-harness@bakery.local",
    commitUserName: "Bakery Pi Harness",
    artifactName: `pi-patch-${assignment.jobId}-${assignment.fence}.diff`,
    source: "pi-harness",
    commitFailureCode: "PI_HARNESS_COMMIT_FAILED",
    commitFailureRetryable: false,
    digestMismatchCode: "PI_HARNESS_ARTIFACT_DIGEST_MISMATCH",
    gitFailurePrefix: "PI_HARNESS",
    secrets: restore.secrets,
    restoreTarget: restore,
    restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
    faultTitle: "The Pi harness could not complete the bounded task",
  });
  if (formatOnly) return formatOnly;
  const repairWithOutput = repair === undefined
    ? undefined
    : await withFailedCheckOutput(
      formatting?.request ?? repair,
      assignment,
      options.readAttemptContext,
    );
  const prompt = withBaseNotMergedNote(
    withStepNotes(
      await harnessStepPrompt({
        repair: repairWithOutput,
        planArtifact,
        input,
        worktree,
      }),
      input,
    ),
    baseMerge.skipped(),
  );
  const commitMessage = repair !== undefined
    ? repairCommitMessage(repair, briefInstructions(input))
    : implementCommitMessage(planArtifact, briefInstructions(input));
  const parserRecorder = options.eventRecorder;
  const resumeCheckpoint = matchingPiResumeCheckpoint(
    assignment,
    input,
    baseSha,
  );
  const config = await piAttemptDirectory(options, assignment);
  let rpc: PiRpcRun | undefined;
  let timer: number | undefined;
  try {
    const context = await prepareHarnessContext({
      assignment,
      attemptRoot: config.root,
      goal: repair !== undefined
        ? "Repair the blocking findings named in the prompt."
        : implementGoal(planArtifact, input),
      workDir: worktree,
      readAttemptContext: options.readAttemptContext,
      stateDir: options.stateDir,
      preparedSkills: options.preparedSkills,
    });
    if (!context.ok) {
      return piHarnessFault(
        `PI_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const credentials = await piCredentials(
      options,
      config.agentDir,
      assignment,
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    restore.secrets = [...(restore.secrets ?? []), ...credentialSecrets];
    const childEnvironment = {
      ...piChildEnvironment(config, assignment),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
    };
    const versionProbe = await probeHarnessVersion(
      options.piExecutable ?? "pi",
      worktree,
      childEnvironment,
      signal,
      PI_VERSION_WAIT_MS,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("PI", versionProbe.teardown);
    }
    if (versionProbe.timedOut) {
      return piHarnessFault(
        "PI_HARNESS_TIMEOUT",
        "The pinned Pi CLI version probe exceeded its startup deadline.",
        504,
        true,
      );
    }
    const piVersion = versionProbe.version;
    if (!piVersion) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The pinned Pi CLI version probe did not complete successfully.",
        502,
        false,
      );
    }
    const resume = await preparePiResumeSession(
      options,
      assignment,
      resumeCheckpoint,
      baseSha,
      config.sessionDir,
      piVersion,
    );
    // Pi's convention: the reasoning level rides the model pattern as a
    // `:<level>` suffix (`--model provider/id:high`).
    const modelPattern = options.model === undefined
      ? undefined
      : options.effort === undefined
      ? options.model
      : `${options.model}:${options.effort}`;
    const args = [
      "--mode",
      "rpc",
      "--session-dir",
      config.sessionDir,
      "--no-context-files",
      "--tools",
      PI_TOOLS,
      ...(modelPattern === undefined ? [] : ["--model", modelPattern]),
      ...(resume ? ["--session", resume.sessionPath] : []),
    ];
    rpc = await createPiRpcRun({
      executable: options.piExecutable ?? "pi",
      cwd: worktree,
      args,
      environment: childEnvironment,
      output,
      capabilities: options.capabilities ?? [],
      eventRecorder: parserRecorder,
      groupKillExecutable: options.groupKillExecutable,
    });
    options.registerControl?.(rpc.control);
    const abort = () => {
      void rpc?.close("abort");
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener("abort", abort);
      const closed = await rpc.close("abort");
      return harnessCanceledOutcome(closed.teardown);
    }
    timer = setTimeout(
      () => {
        void rpc?.close("timeout");
      },
      stepBoundTimeLimitMs(
        options.timeLimitMs ?? HARNESS_DEFAULT_TIME_LIMIT_MS,
        assignment.input,
      ),
    ) as unknown as number;
    try {
      const stateResponse = await rpc.send(
        { type: "get_state" },
        PI_START_WAIT_MS,
      );
      if (stateResponse.success !== true) {
        return piHarnessFault(
          "PI_HARNESS_INPUT_INVALID",
          "The Pi RPC session state could not be initialized.",
          500,
          false,
        );
      }
      const promptResponse = await rpc.send({
        type: "prompt",
        message: `${prompt}${context.promptSection}`,
      }, PI_START_WAIT_MS);
      if (promptResponse.success !== true) {
        return piHarnessFault(
          "PI_HARNESS_INPUT_INVALID",
          "The Pi RPC prompt was rejected before execution started.",
          500,
          false,
        );
      }
      if (parserRecorder && rpc.parser.state.promptDisposition) {
        parserRecorder.record({
          type: "prompt_accepted",
          disposition: rpc.parser.state.promptDisposition,
        });
      }
      if (rpc.parser.state.promptDisposition === "handled") {
        return piHarnessFault(
          "PI_HARNESS_INPUT_INVALID",
          "The Pi RPC prompt was handled without starting an agent run.",
          500,
          false,
        );
      }
      await rpc.waitForSettledOrExit();
      if (
        repair !== undefined && rpc.parser.state.settled &&
        !rpc.parser.state.aborted && !signal.aborted
      ) {
        const missed = await untouchedFixedFindings(
          worktree,
          rpc.parser.state.lastMessageText ?? "",
          repair,
        );
        if (missed.length > 0) {
          rpc.rearm();
          const followUp = await rpc.send({
            type: "prompt",
            message: buildUntouchedFindingsPrompt(missed),
          });
          if (followUp.success !== true) {
            return piHarnessFault(
              "PI_HARNESS_INPUT_INVALID",
              "The Pi RPC prompt was rejected before execution started.",
              500,
              false,
            );
          }
          await rpc.waitForSettledOrExit();
        }
      }
    } finally {
      signal.removeEventListener("abort", abort);
    }
    const run = await rpc.close(
      signal.aborted ? "abort" : rpc.parser.state.settled ? "normal" : "abort",
    );
    if (signal.aborted) return harnessCanceledOutcome(run.teardown);
    if (run.timedOut) {
      if (
        run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
      ) {
        return harnessTeardownFault("PI", run.teardown);
      }
      const timedOutSecrets = [
        assignment.leaseToken,
        ...(assignment.sessionCredential === undefined
          ? []
          : [assignment.sessionCredential]),
        ...(options.redactionSecrets ?? []),
        ...credentialSecrets,
        ...await harnessCredentialSecrets(
          join(config.agentDir, PI_AUTH_FILE),
        ).catch(() => []),
      ];
      restore.secrets = timedOutSecrets;
      return await keepTimedOutWork(
        {
          assignment,
          repository: worktree,
          baseSha,
          signal,
          publish: options.publishFor(assignment),
          commitMessage,
          commitUserEmail: "bakery-harness@bakery.local",
          commitUserName: "Bakery Pi Harness",
          artifactName: `pi-patch-${assignment.jobId}-${assignment.fence}.diff`,
          source: "pi-harness",
          commitFailureCode: "PI_HARNESS_COMMIT_FAILED",
          commitFailureRetryable: false,
          digestMismatchCode: "PI_HARNESS_ARTIFACT_DIGEST_MISMATCH",
          gitFailurePrefix: "PI_HARNESS",
          secrets: timedOutSecrets,
          restoreTarget: restore,
          restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
          faultTitle: "The Pi harness could not complete the bounded task",
        },
        piHarnessFault(
          "PI_HARNESS_TIMEOUT",
          "The pinned Pi RPC run exceeded its explicit time limit and was stopped.",
          504,
          true,
        ),
      );
    }
    rpc.parser.finish();
    if (
      run.code !== 0 || rpc.parser.state.malformed ||
      rpc.parser.state.truncated ||
      rpc.parser.state.parseFailure || rpc.parser.state.contradictory ||
      !rpc.parser.state.settled || rpc.parser.state.aborted ||
      rpc.parser.state.providerFailure || !rpc.parser.state.sessionId ||
      !safeStateSegment(rpc.parser.state.sessionId) ||
      !rpc.parser.state.sessionFile ||
      (resume !== undefined && rpc.parser.state.sessionId !== resume.sessionId)
    ) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        rpc.parser.state.parseFailure
          ? "The Pi RPC stream reported a malformed command without a request id."
          : "The Pi RPC stream did not contain one consistent settled successful run.",
        502,
        false,
      );
    }
    const changed = await changedContextFault(context, PI_FAULT_NAMING);
    if (changed) return changed;
    const sessionPath = rpc.parser.state.sessionFile
      ? sessionFileWithinDirectory(
        config.sessionDir,
        rpc.parser.state.sessionFile,
      )
      : undefined;
    if (
      !sessionPath ||
      !await validatePiSessionFile(sessionPath, rpc.parser.state.sessionId)
    ) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The Pi RPC run did not produce a verified session file.",
        502,
        false,
      );
    }
    const checkpoint = options.stateDir
      ? await retainPiSession(
        options,
        assignment,
        config.sessionDir,
        rpc.parser.state.sessionId,
        sessionPath,
        baseSha,
        piVersion,
      )
      : undefined;
    if (options.stateDir && !checkpoint) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The Pi RPC run did not produce a verified session checkpoint.",
        502,
        false,
      );
    }
    // The child may have refreshed its token mid-run: scan for that too.
    let refreshedSecrets: readonly string[];
    try {
      refreshedSecrets = await harnessCredentialSecrets(
        join(config.agentDir, PI_AUTH_FILE),
      );
    } catch {
      return harnessCredentialUnavailable(
        "PI",
        "Pi",
        "The Pi harness could not complete the bounded task",
      );
    }
    const patchSecrets = [
      assignment.leaseToken,
      ...(assignment.sessionCredential === undefined
        ? []
        : [assignment.sessionCredential]),
      ...(options.redactionSecrets ?? []),
      ...credentialSecrets,
      ...refreshedSecrets,
    ];
    restore.secrets = patchSecrets;
    if (repair !== undefined) {
      const stale = await applyRepairMoves(
        worktree,
        rpc.parser.state.lastMessageText ?? "",
        { prefix: "PI_HARNESS" },
        repair,
      );
      if (stale) return stale;
      const missed = await untouchedFixedFindings(
        worktree,
        rpc.parser.state.lastMessageText ?? "",
        repair,
      );
      if (missed.length > 0) {
        return untouchedFindingsFault(PI_FAULT_NAMING, missed);
      }
    }
    const publication = await publishHarnessPatch({
      assignment,
      repository: worktree,
      baseSha,
      signal,
      publish: options.publishFor(assignment),
      commitMessage,
      commitUserEmail: "bakery-harness@bakery.local",
      commitUserName: "Bakery Pi Harness",
      artifactName: `pi-patch-${assignment.jobId}-${assignment.fence}.diff`,
      source: "pi-harness",
      commitFailureCode: "PI_HARNESS_COMMIT_FAILED",
      commitFailureRetryable: false,
      digestMismatchCode: "PI_HARNESS_ARTIFACT_DIGEST_MISMATCH",
      gitFailurePrefix: "PI_HARNESS",
      requireChanges: repairMustChangeFiles(repair, input),
      noChangesDetail: repairNoChangesDetail(
        repairWithOutput,
        rpc.parser.state.lastMessageText ?? "",
        patchSecrets,
      ),
      repair: repairWithOutput,
      secrets: patchSecrets,
      restoreTarget: restore,
      restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
      faultTitle: "The Pi harness could not complete the bounded task",
    });
    if ("status" in publication) return publication;
    const resultBase: JsonObject = {
      baseSha,
      headSha: publication.headSha,
      // The server binds result sessionId to a Bakery agent session; the
      // native Pi session stays under checkpoint.nativeSessionId.
      sessionId: assignment.agentSessionId!,
      ...(checkpoint === undefined ? {} : {
        checkpoint: {
          ...checkpoint.checkpoint,
          eligible: true,
          resumeEligible: true,
          checkpointEligible: true,
        },
      }),
      artifacts: publication.artifacts,
      piVersion,
      model: rpc.parser.state.model ?? null,
      capabilities: [...(options.capabilities ?? [])],
      telemetry: {
        providerUsage: rpc.parser.state.providerUsage,
        costUsd: null,
      },
      ...repairDisputeResult(
        repair,
        rpc.parser.state.lastMessageText ?? "",
        patchSecrets,
      ),
    };
    resultBase.events = boundedResultEvents(
      resultBase,
      rpc.parser.state.events,
      baseNotMergedEvents(baseMerge.skipped()),
    );
    return {
      status: "completed",
      result: resultBase as unknown as JsonValue,
    };
  } catch (error) {
    if (signal.aborted) {
      const closed = rpc
        ? await rpc.close("abort").catch(() => undefined)
        : undefined;
      return harnessCanceledOutcome(
        rpc && !closed
          ? { status: "unconfirmed", via: "none", reason: "close-failed" }
          : closed?.teardown ?? "not-needed",
      );
    }
    if (
      error instanceof Error &&
      error.message.startsWith("PI_HARNESS_COMMAND_TIMEOUT")
    ) {
      return piHarnessFault(
        "PI_HARNESS_TIMEOUT",
        "The Pi RPC command exceeded its bounded response deadline.",
        504,
        true,
      );
    }
    if (
      error instanceof Error &&
      error.message.startsWith("PI_HARNESS_PARSE_RESPONSE")
    ) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The Pi RPC stream reported malformed input.",
        502,
        false,
      );
    }
    return piHarnessFault(
      "PI_HARNESS_EXIT_NONZERO",
      "The pinned Pi RPC process could not be completed.",
      502,
      false,
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.registerControl?.(undefined);
    if (rpc) {
      await rpc.close(signal.aborted ? "abort" : "normal").catch(() =>
        undefined
      );
    }
    await rm(config.root, { recursive: true }).catch(() => undefined);
  }
}

/** Read-only tools a freeform session may ask for, and the Pi tool each one means. */
export const PI_FREEFORM_TOOL_NAMES: Readonly<Record<string, string>> = Object
  .freeze({
    Read: "read",
    Glob: "find",
    Grep: "grep",
  });
const PI_FREEFORM_NAMING = Object.freeze({
  prefix: "PI_HARNESS",
  title: "The Pi harness could not complete the bounded task",
});
const PI_FREEFORM_POLL_MS = 50;

/**
 * Runs one `agent.freeform` session over Pi's RPC, in an empty directory beside
 * the step's pinned inputs, with only the read tools it asked for. Pi has no
 * turn or cost flag, so the stream is watched: a turn is a `turn_start`, cost is
 * the dollars the provider reports on an ended message (or, for a message with
 * no price, the conservative price of its tokens). Turns, cost and time are
 * enforced live; a stop publishes what the session had produced.
 */
async function executePiFreeform(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: PiAttemptOptions,
  /** A repository to read, for a step that reads one; otherwise an empty directory. */
  workspace?: string,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const request = readFreeformRequest(assignment, PI_FREEFORM_NAMING);
  if (isFreeformFault(request)) return request;
  const tools = freeformTools(
    request,
    Object.keys(PI_FREEFORM_TOOL_NAMES),
    PI_FREEFORM_NAMING,
  );
  if (!Array.isArray(tools)) return tools as ExecutionOutcome;
  if (options.stateDir && !safeStateSegment(assignment.attemptId)) {
    return piHarnessFault(
      "PI_HARNESS_INPUT_INVALID",
      "The Pi harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (assignment.agentSessionId === undefined) {
    return piHarnessFault(
      "PI_HARNESS_INPUT_INVALID",
      "A freeform step needs the server-created agent session.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const config = await piAttemptDirectory(options, assignment);
  const gateway = options.toolGateway
    ? await options.toolGateway(assignment, signal).catch(() => null)
    : null;
  const readsByRange = gateway !== null && offersLargeInputRead(gateway);
  let rpc: PiRpcRun | undefined;
  let timer: number | undefined;
  let watcher: number | undefined;
  try {
    const workDir = workspace ?? join(config.root, "work");
    if (workspace === undefined) {
      await mkdir(workDir, { recursive: true, mode: 0o700 });
    }
    const context = await prepareHarnessContext({
      assignment,
      attemptRoot: config.root,
      goal:
        "Answer the prompt below; the step's inputs are the files listed here.",
      workDir,
      readAttemptContext: options.readAttemptContext,
      stateDir: options.stateDir,
      preparedSkills: options.preparedSkills,
      canReadFiles: tools.includes("Read"),
      readsLargeInputsOnDemand: readsByRange,
    });
    if (!context.ok) {
      return piHarnessFault(
        `PI_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const credentials = await piCredentials(
      options,
      config.agentDir,
      assignment,
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    const childEnvironment = {
      ...piChildEnvironment(config, assignment),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
      ...(readsByRange
        ? {
          [PI_GATEWAY_URL_VARIABLE]: gateway.url,
          [PI_GATEWAY_TOKEN_VARIABLE]: gateway.token,
        }
        : {}),
    };
    const versionProbe = await probeHarnessVersion(
      options.piExecutable ?? "pi",
      workDir,
      childEnvironment,
      signal,
      PI_VERSION_WAIT_MS,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("PI", versionProbe.teardown);
    }
    if (versionProbe.timedOut || !versionProbe.version) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The pinned Pi CLI version probe did not complete successfully.",
        502,
        false,
      );
    }
    const extensionFile = join(config.root, PI_LARGE_INPUT_EXTENSION_FILE);
    if (readsByRange) {
      await writeFile(extensionFile, piLargeInputExtension(), {
        mode: 0o600,
      });
    }
    const allowedTools = [
      ...tools.map((tool) => PI_FREEFORM_TOOL_NAMES[tool]),
      ...(readsByRange ? [LARGE_INPUT_TOOL_NAME] : []),
    ];
    const modelPattern = options.model === undefined
      ? undefined
      : options.effort === undefined
      ? options.model
      : `${options.model}:${options.effort}`;
    rpc = await createPiRpcRun({
      executable: options.piExecutable ?? "pi",
      cwd: workDir,
      args: [
        "--mode",
        "rpc",
        "--session-dir",
        config.sessionDir,
        "--no-context-files",
        ...(workspace === undefined ? [] : ["--no-approve"]),
        ...(readsByRange ? ["--extension", extensionFile] : []),
        ...(allowedTools.length === 0
          ? ["--no-tools"]
          : ["--tools", allowedTools.join(",")]),
        ...(modelPattern === undefined ? [] : ["--model", modelPattern]),
      ],
      environment: childEnvironment,
      output,
      capabilities: options.capabilities ?? [],
      eventRecorder: options.eventRecorder,
      groupKillExecutable: options.groupKillExecutable,
    });
    const live = rpc;
    let stop: FreeformStop | undefined;
    const stopWith = (reason: FreeformStop) => {
      if (stop !== undefined) return;
      stop = reason;
      void live.close(reason === "timeout" ? "timeout" : "abort");
    };
    const abort = () => {
      void live.close("abort");
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener("abort", abort);
      const closed = await live.close("abort");
      return harnessCanceledOutcome(closed.teardown);
    }
    timer = setTimeout(
      () => stopWith("timeout"),
      Math.min(
        request.timeoutMs,
        options.timeLimitMs ?? FREEFORM_MAX_TIMEOUT_MS,
      ),
    ) as unknown as number;
    const exceeded = (): FreeformStop | undefined => {
      const state = live.parser.state;
      if (state.turns > request.maxTurns) return "max_turns";
      const cost = state.costUsd + conservativeCostUsd(state.unpricedTokens);
      return cost > request.maxCostUsd ? "max_cost" : undefined;
    };
    const bound = new Promise<void>((resolve) => {
      watcher = setInterval(() => {
        const reason = exceeded();
        if (reason !== undefined) {
          stopWith(reason);
          resolve();
        }
      }, PI_FREEFORM_POLL_MS) as unknown as number;
    });
    try {
      const stateResponse = await live.send(
        { type: "get_state" },
        PI_START_WAIT_MS,
      );
      if (stateResponse.success !== true) {
        return piHarnessFault(
          "PI_HARNESS_INPUT_INVALID",
          "The Pi RPC session state could not be initialized.",
          500,
          false,
        );
      }
      const promptResponse = await live.send({
        type: "prompt",
        message: `${request.prompt}${context.promptSection}`,
      }, PI_START_WAIT_MS);
      if (
        promptResponse.success !== true ||
        live.parser.state.promptDisposition === "handled"
      ) {
        return piHarnessFault(
          "PI_HARNESS_INPUT_INVALID",
          "The Pi RPC prompt was not accepted as an agent run.",
          500,
          false,
        );
      }
      await Promise.race([live.waitForSettledOrExit(), bound]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
    const run = await live.close(
      signal.aborted || stop !== undefined
        ? "abort"
        : live.parser.state.settled
        ? "normal"
        : "abort",
    );
    if (
      run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
    ) return harnessTeardownFault("PI", run.teardown);
    if (signal.aborted) return harnessCanceledOutcome(run.teardown);
    live.parser.finish();
    const state = live.parser.state;
    if (stop === undefined && run.timedOut) stop = "timeout";
    stop ??= exceeded();
    if (
      stop === undefined && (
        run.code !== 0 || state.malformed || state.truncated ||
        state.parseFailure || state.contradictory || !state.settled ||
        state.aborted || state.providerFailure
      )
    ) {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The Pi RPC stream did not contain one consistent settled successful run.",
        502,
        false,
      );
    }
    let answer = stop === undefined
      ? (state.answerText.findLast((text) => text.trim() !== "") ?? "")
      : state.answerText.join("\n\n");
    if (stop === undefined && answer.trim() === "") {
      return piHarnessFault(
        "PI_HARNESS_EXIT_NONZERO",
        "The Pi run settled without a final message.",
        502,
        false,
      );
    }
    for (
      const secret of [
        assignment.leaseToken,
        // The session credential is a bearer for this attempt and reaches the
        // child through a file it can read, so anything it prints must be
        // redacted exactly as the lease token is.
        ...(assignment.sessionCredential === undefined
          ? []
          : [assignment.sessionCredential]),
        ...credentialSecrets,
        ...(
          options.redactionSecrets ?? []
        ),
      ]
    ) {
      if (secret.length >= 8) answer = answer.replaceAll(secret, "[redacted]");
    }
    const changed = await changedContextFault(context, PI_FREEFORM_NAMING);
    if (changed) return changed;
    return await freeformOutcome({
      assignment,
      publish: options.publishFor(assignment),
      signal,
      bytes: renderFreeformAnswer({
        answer,
        stop,
        turns: state.turns,
        limits: request,
      }),
      answer,
      route: request.route,
      stop,
      limits: request,
      source: "pi-harness",
      extra: {
        piVersion: versionProbe.version,
        telemetry: {
          cost_usd: state.costUsd,
          unpriced_tokens: state.unpricedTokens,
        },
      },
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (watcher !== undefined) clearInterval(watcher);
    if (rpc) {
      await rpc.close(signal.aborted ? "abort" : "normal").catch(() =>
        undefined
      );
    }
    await gateway?.close();
    await rm(config.root, { recursive: true }).catch(() => undefined);
  }
}

const PI_MODEL_KEY_VARIABLES: ModelKeyVariables = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

function piCredentials(
  options: PiHarnessOptions,
  destination: string,
  assignment: JobAssignment,
): Promise<HarnessCredentials> {
  const source = accountSourceDir(
    options.accountHomeFor,
    assignment,
    options.piAgentSourceDir,
    "PI_HARNESS_AUTH_UNAVAILABLE",
  );
  return harnessCredentials({
    assignment,
    readModelKey: options.readModelKey,
    variables: PI_MODEL_KEY_VARIABLES,
    prepareNative: async () =>
      preparePiAuth(await source(), destination, options.model),
    nativeSecrets: async () => piSourceSecrets(await source(), options.model),
    unavailable: () =>
      harnessCredentialUnavailable(
        "PI",
        "Pi",
        "The Pi harness could not complete the bounded task",
      ),
    nativeUnavailableMessage: "PI_HARNESS_AUTH_UNAVAILABLE",
    nativeFailed: () =>
      piHarnessFault(
        "PI_HARNESS_INPUT_INVALID",
        "Pi native authentication preparation was unavailable.",
        500,
        false,
      ),
  });
}

/** Opt-in Pi RPC executor; all non-Pi actions delegate to the wrapped executor. */
export function createPiHarnessExecutor(
  options: PiHarnessOptions,
): WorkerExecutor {
  const inner = options.inner;
  const harnessBusy = createHarnessBusyLatch(options.repository);
  const guard = harnessWorktreeGuard(options);
  let activeControl: PiHarnessControl | undefined;
  return {
    supportedActions: [
      ...new Set([
        ...(inner?.supportedActions ?? PI_HARNESS_SUPPORTED_ACTIONS),
        HARNESS_REPAIR_ACTION,
        FREEFORM_ACTION,
        ...RPI_FREEFORM_ACTIONS,
        RPI_RESEARCH_ACTION,
      ]),
    ],
    capturesNativeOutput: inner?.capturesNativeOutput ?? true,
    async initialize() {
      await inner?.initialize?.();
      await initializeHarnessWorktree(guard, harnessBusy);
      await sweepFreeformCheckouts(options.repository, options.stateDir);
    },
    readinessChecks: guard
      ? async () =>
        await harnessReadinessChecks(
          await inner?.readinessChecks?.() ?? [],
          guard,
          harnessBusy,
        )
      : inner?.readinessChecks?.bind(inner),
    async credentialRedactionSecrets(assignment) {
      if (
        !isHarnessEditAction(assignment.action) &&
        assignment.action !== FREEFORM_ACTION &&
        !isRpiFreeformAction(assignment.action) &&
        assignment.action !== RPI_RESEARCH_ACTION
      ) {
        return await inner?.credentialRedactionSecrets?.(assignment) ?? [];
      }
      const metered = await meteredModelKey(
        assignment,
        options.readModelKey,
        PI_MODEL_KEY_VARIABLES,
      );
      if (metered !== null) return metered.secrets;
      const source = await redactionSourceDir(
        options.accountHomeFor,
        assignment,
        options.piAgentSourceDir,
      );
      return await piSourceSecrets(source, options.model);
    },
    control: (assignment, action, messageId, body) => {
      if (!isHarnessEditAction(assignment.action) || !activeControl) {
        return Promise.resolve("rejected" as const);
      }
      return activeControl.send(action, messageId, body);
    },
    execute(assignment, signal, output, preparedSkills) {
      const attempt = { ...options, preparedSkills };
      if (assignment.action === FREEFORM_ACTION) {
        return withFreeformWorkspace(
          assignment,
          {
            repository: async () => await options.repositoryFor(assignment),
            stateDir: options.stateDir,
            supplyRevision: baseSupplierFor(options.readBaseBundle, assignment),
          },
          signal,
          (workspace, given) =>
            executePiFreeform(given, signal, output, attempt, workspace),
        );
      }
      if (assignment.action === RPI_RESEARCH_ACTION) {
        // Research reads the shared repository, so it waits for and holds the
        // same latch an edit does: no edit runs in the tree while it reads.
        return harnessBusy.settled().then(() => {
          if (!harnessBusy.acquire()) {
            return Promise.resolve(
              piHarnessFault(
                "PI_HARNESS_BUSY",
                "The Pi harness is already running one bounded assignment against this repository; retry later.",
                503,
                true,
              ),
            );
          }
          return (async () =>
            await executeRpiResearch(assignment, {
              worktree: await options.repositoryFor(assignment),
              failurePrefix: "PI_HARNESS",
              runFreeform: (derived, workspace) =>
                executePiFreeform(derived, signal, output, attempt, workspace),
            }))().finally(harnessBusy.release);
        });
      }
      if (isRpiFreeformAction(assignment.action)) {
        // A design or a plan is a bounded freeform session over a pinned artifact.
        return executeRpiFreeform(
          assignment,
          (derived) => executePiFreeform(derived, signal, output, attempt),
          { designToolAvailable: options.designToolAvailable },
        );
      }
      if (!isHarnessEditAction(assignment.action)) {
        if (!inner) {
          return Promise.resolve(
            piHarnessFault(
              "PI_HARNESS_ACTION_UNSUPPORTED",
              `The Pi harness supports only ${PI_ACTION} and ${HARNESS_REPAIR_ACTION}.`,
              500,
              false,
            ),
          );
        }
        return inner.execute(assignment, signal, output, preparedSkills);
      }
      // Wait for an in-flight readiness pass instead of failing as busy.
      return harnessBusy.settled().then(() => {
        if (!harnessBusy.acquire()) {
          return Promise.resolve(
            piHarnessFault(
              "PI_HARNESS_BUSY",
              "The Pi harness is already running one bounded assignment against this repository; retry later.",
              503,
              true,
            ),
          );
        }
        const registerControl = (control: PiHarnessControl | undefined) => {
          activeControl = control;
          options.registerControl?.(control);
        };
        return withHarnessRestore(
          (restore) =>
            executePiHarness(
              assignment,
              signal,
              output,
              { ...attempt, registerControl },
              restore,
            ),
          guard?.stateDir,
          {
            jobId: assignment.jobId,
            fence: assignment.fence,
            stepScope: harnessStepScope(assignment),
          },
        ).finally(() => {
          activeControl = undefined;
          harnessBusy.release();
        });
      });
    },
  };
}

/**
 * The child environment for one Pi turn. Named and exported so a test can
 * assert what the adapter launches with; inlined, a mutant that dropped the
 * trace spread passed every test.
 */
export function piChildEnvironment(
  config: { readonly home: string; readonly agentDir: string },
  assignment: { readonly traceparent?: string },
):
  & Readonly<{ HOME: string; PI_CODING_AGENT_DIR: string }>
  & Record<string, string> {
  return {
    HOME: config.home,
    PI_CODING_AGENT_DIR: config.agentDir,
    // The harness continues the trace that caused this work.
    ...traceEnvironment(assignment),
  };
}
