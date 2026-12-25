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
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { sessionEnvironment } from "./session-credential-file.ts";
import { harnessStepPrompt } from "./step-prompt.ts";
import { CREDENTIAL_FAILURE_PATTERN } from "./claude-credential-failure.ts";
import {
  claudeCredentialSecrets,
  writeClaudeSignInCopy,
} from "./claude-credentials.ts";
import {
  type ClaudeLoginNeed,
  type ClaudeLoginRenewer,
  ensureClaudeLoginFresh,
  waitForClaudeLogin,
} from "./claude-login-renewal.ts";
import { withStepNotes } from "./step-notes-prompt.ts";
import {
  changedContextFault,
  type HarnessContext,
  prepareHarnessContext,
  type ReadAttemptContext,
} from "./harness-context.ts";
import { enforceWorkerFixedPolicy, type WorkerExecutor } from "./executor.ts";
import {
  executeRpiFreeform,
  executeRpiResearch,
  isRpiFreeformAction,
  RPI_FREEFORM_ACTIONS,
  RPI_RESEARCH_ACTION,
} from "./harness-rpi.ts";
import {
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
import type { ExecutionOutcome } from "./executor.ts";
import type { NativeOutputSink } from "./native-output.ts";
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
  claudeReadDenials,
  createHarnessBusyLatch,
  HARNESS_REPAIR_ACTION,
  harnessCanceledOutcome,
  harnessCredentialUnavailable,
  harnessFault as commonHarnessFault,
  harnessHeadRevision,
  harnessReadinessChecks,
  type HarnessRestoreTarget,
  harnessTeardownFault,
  harnessWorktreeGuard,
  initializeHarnessWorktree,
  isHarnessEditAction,
  prepareHarnessHome,
  probeHarnessVersion,
  publishHarnessPatch,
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
  runBoundedHarness,
  keepTimedOutWork,
  stepBoundTimeLimitMs,
  sweepAttemptRootOnce,
  traceEnvironment,
  withHarnessRestore,
} from "./harness-common.ts";
import { recordClaudeRun } from "./measured-usage.ts";
import {
  type AskPerson,
  parseStepQuestion,
  STEP_QUESTION_INSTRUCTION,
} from "./step-question.ts";
import {
  CHECKPOINT_EDIT_TOOLS,
  checkpointWhile,
  harnessCheckpoints,
} from "./harness-checkpoints.ts";
import {
  CLAUDE_COORDINATOR_DEFAULT_TIME_LIMIT_MS,
  executeClaudeCoordinatorTurn,
} from "./claude-coordinator.ts";
import { type ClaudeLoginHold, claudeLoginHold } from "./claude-login-hold.ts";
import { offersLargeInputRead } from "./large-inputs.ts";
import {
  gatewayOffersTools,
  TOOL_GATEWAY_SERVER_NAME,
  type ToolGatewayFactory,
  type ToolGatewaySession,
} from "./tool-gateway.ts";
/**
 * The child environment for one Claude turn.
 *
 * Named and exported so a test can assert what the adapter actually launches
 * with: inlined in the run function it was unprovable, and a mutant that
 * dropped the trace spread passed every test.
 */
export function claudeChildEnvironment(
  config: { readonly home: string; readonly path: string },
  assignment: { readonly traceparent?: string },
):
  & Readonly<{ HOME: string; CLAUDE_CONFIG_DIR: string }>
  & Record<string, string> {
  return {
    HOME: config.home,
    CLAUDE_CONFIG_DIR: config.path,
    // The harness continues the trace that caused this work.
    ...traceEnvironment(assignment),
  };
}
import { provenCanceledOutcome, type PublishArtifact } from "./task-brief.ts";
import type {
  JobAssignment,
  JsonValue,
  PreparedSkillContext,
  WorkerInventoryCheck,
} from "./types.ts";
import { HARNESS_DEFAULT_TIME_LIMIT_MS } from "./types.ts";
import { RepositoryExecutionContextSchema } from "../../../packages/contracts/src/repository-inspection.ts";
import { implementGoal } from "./implement-prompt.ts";
import { COORDINATOR_TURN_ACTION } from "../../../packages/contracts/src/coordinator-turn.ts";
import { quotaResetDetail } from "../../../packages/contracts/src/quota-reset.ts";
import {
  type AccountHomeFor,
  type AccountHomes,
  accountSourceDir,
  anyAccountHomeReady,
  type HarnessCredentials,
  harnessCredentials,
  meteredModelKey,
  type ModelKeyVariables,
  type ReadModelKey,
  redactionSourceDir,
} from "./model-key.ts";
import { workerActionCapabilities } from "../../../packages/contracts/src/contracts.ts";
import {
  FREEFORM_RENDER_TOOL,
  FREEFORM_STEP_TOOLS,
  FREEFORM_WEB_TOOLS,
  FREEFORM_WRITE_TOOLS,
} from "../../../packages/contracts/src/freeform-tools.ts";
import {
  collectFreeformFiles,
  freeformFileAccess,
  freeformFilesPrompt,
  type FreeformFile,
  isFreeformFileFault,
  prepareFreeformOutput,
  redactFreeformFiles,
} from "./freeform-files.ts";
import {
  browserUnavailableFault,
  type BrowserRunner,
  DESIGN_TOOL_SERVER_NAME,
  designMcpServers,
  playwrightBrowserRunner,
  RENDER_TOOL_NAME,
  startDesignToolGateway,
} from "./mock-render.ts";

const CLAUDE_ACTION = "harness.implement";
const CLAUDE_MODEL_CHECK_ID = "capability:model";
const CLAUDE_MODEL_CHECK_VERSION = "claude-auth-1";
const CLAUDE_AUTH_UNAVAILABLE_REASON =
  "Claude Code credentials are unavailable to the worker.";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_STREAM_LINE_BYTES = 64 * 1024 * 1024;
const STREAM_LINE_LIMIT_TEXT = `${MAX_STREAM_LINE_BYTES} byte (${
  MAX_STREAM_LINE_BYTES / (1024 * 1024)
} MiB) stream line limit`;
const MAX_CAPABILITIES = 64;
const MAX_CAPABILITY_LENGTH = 100;
const MAX_API_RETRY_EVENTS = 32;
const MAX_THINKING_BLOCKS = 200;
const MAX_RETRY_DETAIL_BYTES = 1_800;
const MAX_NATIVE_STATE_FILES = 256;
const MAX_NATIVE_STATE_BYTES = 8 * 1024 * 1024;
const MAX_NATIVE_STATE_DEPTH = 6;
const MAX_NATIVE_SESSION_RECORDS = 4_096;
const MAX_NATIVE_RECORD_LINE_BYTES = 8 * 1024 * 1024;
const MAX_CHECKPOINT_SIDECAR_BYTES = 2_048;
const CLAUDE_FILE_TOOLS = "Read,Edit,Write,Glob,Grep";
const CLAUDE_AUTH_ALLOWLIST = [".credentials.json"] as const;
const CLAUDE_CHECKPOINT_SIDECAR = ".bakery-checkpoint.json";
const CLAUDE_STATE_ALLOWLIST = [
  "projects",
  "sessions",
  "todos",
  "file-history",
] as const;
const CLAUDE_NATIVE_SESSION_EXTENSIONS = new Set([".jsonl", ".ndjson"]);
const CLAUDE_STARTUP_SYSTEM_SUBTYPES = new Set([
  "plugin_install",
  "hook_started",
  "hook_progress",
  "hook_response",
]);

/** The edit actions implemented by the Claude Code print interface. */
export const CLAUDE_HARNESS_SUPPORTED_ACTIONS = [
  CLAUDE_ACTION,
  HARNESS_REPAIR_ACTION,
] as const;
const CLAUDE_FAULT_NAMING = Object.freeze({
  prefix: "CLAUDE_HARNESS",
  title: "The Claude Code harness could not complete the bounded task",
});
/** Headless `-p` has no in-flight steering or follow-up channel. */
export const CLAUDE_HARNESS_CAPABILITIES: readonly string[] = Object.freeze([]);
export const CLAUDE_UUID_PATTERN = UUID_PATTERN;
/** The pinned CLI's reasoning-effort vocabulary for `--effort`. */
export const CLAUDE_EFFORT_LEVELS = Object.freeze(
  [
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultracode",
  ] as const,
);

export type ClaudeHarnessOptions = {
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
   * capability_unavailable rather than doing design work with no tool. With a
   * tool gateway, the design tool is a capability binding instead (#436): the
   * step has it when its session's gateway lists a tool, and this is unused.
   */
  designToolAvailable?: boolean;
  /**
   * Opens the worker-local tool gateway of a freeform session (#436): a
   * loopback MCP endpoint listing exactly the session's effective tools, each
   * call sent to worker.invokeTool. Absent, sessions get no MCP tools.
   */
  readonly toolGateway?: ToolGatewayFactory;
  readonly browserRunner?: BrowserRunner;
  readonly designToolGateway?: typeof startDesignToolGateway;
  /** Reads the attempt's pinned inputs; required only when a step declares inputs. */
  readonly readAttemptContext?: ReadAttemptContext;
  readonly readModelKey?: ReadModelKey;
  readonly askPersonFor?: (assignment: JobAssignment) => AskPerson | undefined;
  readonly onSignInExpired?: () => void;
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
  /** Time limit of one coordinator turn; defaults to 180000 ms. */
  readonly coordinatorTimeLimitMs?: number;
  /** Reasoning effort of coordinator turns; defaults to `low`. */
  readonly coordinatorEffort?: string;
  readonly coordinatorRetryDelaysMs?: readonly number[];
  readonly claudeExecutable?: string;
  /** Model selector passed as --model; validated against the CLI's vocabulary. */
  readonly model?: string;
  /** Reasoning effort passed as --effort; validated against CLAUDE_EFFORT_LEVELS. */
  readonly effort?: string;
  /** Private worker state root for per-attempt Claude session/config files. */
  readonly stateDir?: string;
  /**
   * Fixed harness repository. With `stateDir`, a durable restore marker lets a
   * restarted worker recover an interrupted run and report a dirty clone.
   */
  readonly repository?: string;
  /**
   * Explicit source of native Claude auth files; never read implicitly by tests.
   * Required: a run without credentials fails closed before the CLI starts.
   */
  readonly authSourceDir: string;
  readonly accountHomeFor?: AccountHomeFor;
  readonly accountHomes?: AccountHomes;
  readonly loginRenewer?: ClaudeLoginRenewer;
  readonly eventRecorder?: ClaudeHarnessEventRecorder;
  readonly inner?: WorkerExecutor;
};

export type JsonObject = Record<string, unknown>;

function messageBlocks(value: JsonObject): JsonObject[] {
  const message = value.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return [];
  return message.content.filter(isRecord);
}
type ClaudeApiRetryEvent = {
  readonly type: "api_retry";
  readonly attempt: number | null;
  readonly delayMs: number | null;
};
type ClaudeSessionEvidence = {
  readonly relativePath: string;
  readonly sha256: string;
};
type ClaudeCheckpointMetadata = {
  readonly schemaVersion: 1;
  readonly repositoryId: string;
  readonly agentSessionId: string;
  readonly sessionId: string;
  readonly checkpointToken: string;
  readonly worktreeRevision: string;
  /** First line of `claude --version` that wrote the session; resume needs an exact match. */
  readonly harnessVersion: string;
  readonly nativeFile: string;
  readonly nativeFileSha256: string;
};

export class ClaudeHarnessEventRecorder {
  #events: ClaudeApiRetryEvent[] = [];

  record(event: ClaudeApiRetryEvent): void {
    if (this.#events.length < MAX_API_RETRY_EVENTS) this.#events.push(event);
  }

  snapshot(): readonly ClaudeApiRetryEvent[] {
    return [...this.#events];
  }
}

/**
 * Quota evidence from the stream: the closed `rateLimitType` vocabulary and a
 * reset time, never provider message text.
 */
type ClaudeQuotaEvidence = {
  readonly rateLimitType: string | null;
  readonly resetsAt: number | null;
};

const CLAUDE_RATE_LIMIT_TYPES = new Set([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_overage_included",
  "overage",
]);

export type ClaudeStreamState = {
  initialized: boolean;
  /** Set by a rejected rate-limit event or a rate-limit/billing assistant error. */
  quota?: ClaudeQuotaEvidence;
  signInExpired?: boolean;
  sessionId?: string;
  claudeCodeVersion?: string;
  model?: string;
  capabilities: string[];
  apiRetryEvents: ClaudeApiRetryEvent[];
  totalCostUsd: number | null;
  terminal: "success" | "failure" | undefined;
  terminalRecords: number;
  contradictory: boolean;
  malformed: boolean;
  truncated: boolean;
  oversizedLine?: boolean;
  /** The terminal `result` record, kept for structured-output readers. */
  resultRecord?: JsonObject;
  /**
   * Model turns seen so far: one per distinct assistant `message.id`. Claude
   * Code writes one assistant record per content block, and the blocks of one
   * reply share the id, so a reply with text and two tool calls is one turn. A
   * record that names no id counts as a turn of its own.
   */
  assistantTurns: number;
  /** Text blocks of the assistant messages, in order, for a freeform answer. */
  answerText: string[];
  thinkingText: string[];
  thinkingFinishedAfterMs?: number;
};

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f
      ? 1
      : codePoint <= 0x7ff
      ? 2
      : codePoint <= 0xffff
      ? 3
      : 4;
  }
  return bytes;
}

export function isRecord(value: unknown): value is JsonObject {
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

function numberField(
  record: JsonObject,
  names: readonly string[],
): number | null {
  for (const name of names) {
    const value = record[name];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return null;
}

function arrayOfText(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    typeof item === "string" && item.length > 0 &&
      item.length <= MAX_CAPABILITY_LENGTH
      ? [item]
      : []
  ).slice(0, MAX_CAPABILITIES);
}

function checkpointToken(record: JsonObject): string | undefined {
  const direct = textField(record, [
    "checkpoint",
    "checkpointId",
    "resumeHandleRef",
    "checkpointRef",
  ]);
  if (direct) return direct;
  const artifact = isRecord(record.artifact) ? record.artifact : undefined;
  return artifact
    ? textField(artifact, ["versionId", "artifactId", "sha256"])
    : undefined;
}

function worktreeRevision(record: JsonObject): string | undefined {
  return textField(record, [
    "worktreeRevision",
    "baseSha",
    "revision",
    "headSha",
  ]);
}

function sessionIdentity(record: JsonObject): string | undefined {
  return textField(record, [
    "nativeSessionId",
    "sessionId",
    "claudeSessionId",
    "sessionIdentity",
  ]);
}

// Checkpoint records carry the native id under nativeSessionId; sessionId in
// worker payloads always names a Bakery agent session.
function checkpointSessionIdentity(record: JsonObject): string | undefined {
  return textField(record, ["nativeSessionId"]);
}

function resumeRequest(input: JsonObject): JsonObject | undefined {
  for (const name of ["resume", "claudeResume", "resumeRequest"]) {
    if (isRecord(input[name])) return input[name];
  }
  if (
    typeof input.resumeSessionId === "string" ||
    typeof input.claudeSessionId === "string"
  ) {
    return input;
  }
  return undefined;
}

function matchingClaudeResumeCheckpoint(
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

/**
 * Returns a Claude session only when the durable checkpoint proves all three
 * bindings: the same Claude identity, current worktree revision, and a
 * retained checkpoint/resume handle. Missing or mismatched proof starts fresh.
 */
export function selectClaudeResumeSession(
  assignment: Pick<JobAssignment, "agentSessionId" | "currentCheckpoints">,
  inputValue: unknown,
  baseSha: string,
): string | undefined {
  return checkpointSessionIdentity(
    matchingClaudeResumeCheckpoint(assignment, inputValue, baseSha) ?? {},
  );
}

function claudeRetryDetail(
  detail: string,
  events: readonly ClaudeApiRetryEvent[],
): string {
  if (events.length === 0) return detail;
  const prefix = `${detail} api_retry_events=`;
  const bounded: ClaudeApiRetryEvent[] = [];
  let serialized = "[]";
  let truncated = false;
  for (const event of events.slice(0, MAX_API_RETRY_EVENTS)) {
    const candidate = JSON.stringify([...bounded, event]);
    if (
      utf8ByteLength(`${prefix}${candidate}`) > MAX_RETRY_DETAIL_BYTES
    ) {
      truncated = true;
      break;
    }
    bounded.push(event);
    serialized = candidate;
  }
  if (bounded.length < events.length) truncated = true;
  return `${prefix}${serialized}${truncated ? ";truncated" : ""}`;
}

function withClaudeRetryDetail(
  outcome: ExecutionOutcome,
  events: readonly ClaudeApiRetryEvent[],
): ExecutionOutcome {
  if (outcome.status !== "failed" || events.length === 0) return outcome;
  if (!isRecord(outcome.fault) || typeof outcome.fault.detail !== "string") {
    return outcome;
  }
  return {
    ...outcome,
    fault: {
      ...outcome.fault,
      detail: claudeRetryDetail(outcome.fault.detail, events),
    },
  };
}

function claudeHarnessFault(
  code: string,
  detail: string,
  status: number,
  retryable: boolean,
  apiRetryEvents: readonly ClaudeApiRetryEvent[] = [],
): ExecutionOutcome {
  return commonHarnessFault(
    code,
    claudeRetryDetail(detail, apiRetryEvents),
    status,
    retryable,
    "The Claude Code harness could not complete the bounded task",
  );
}

export class ClaudeStreamParser {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private line = "";
  private lineBytes = 0;
  private overflow = false;
  readonly state: ClaudeStreamState = {
    initialized: false,
    capabilities: [],
    apiRetryEvents: [],
    totalCostUsd: null,
    terminal: undefined,
    terminalRecords: 0,
    contradictory: false,
    malformed: false,
    truncated: false,
    assistantTurns: 0,
    answerText: [],
    thinkingText: [],
  };
  private readonly startedAt = Date.now();

  /** Ids of the assistant messages already counted as a turn. */
  private readonly assistantMessageIds = new Set<string>();

  private readonly eventRecorder?: ClaudeHarnessEventRecorder;
  private readonly onEditStep?: () => void;
  private readonly pendingEdits = new Set<string>();
  constructor(
    eventRecorder?: ClaudeHarnessEventRecorder,
    onEditStep?: () => void,
  ) {
    this.eventRecorder = eventRecorder;
    this.onEditStep = onEditStep;
  }

  feed(chunk: Uint8Array): void {
    if (this.overflow) return;
    let text: string;
    try {
      text = this.decoder.decode(chunk, { stream: true });
    } catch {
      this.state.malformed = true;
      this.overflow = true;
      return;
    }
    const [head = "", ...rest] = text.split("\n");
    this.extendLine(head);
    for (const segment of rest) {
      if (this.overflow) return;
      this.parseLine(this.line.replace(/\r$/, ""));
      this.line = "";
      this.lineBytes = 0;
      this.extendLine(segment);
    }
  }

  private extendLine(segment: string): void {
    this.line += segment;
    this.lineBytes += utf8ByteLength(segment);
    if (this.lineBytes > MAX_STREAM_LINE_BYTES) this.rejectOversizedLine();
  }

  private rejectOversizedLine(): void {
    this.state.oversizedLine = true;
    this.state.malformed = true;
    this.overflow = true;
  }

  finish(): void {
    let trailing;
    try {
      trailing = this.decoder.decode();
    } catch {
      this.state.malformed = true;
      return;
    }
    if (trailing) {
      this.line += trailing;
      this.lineBytes += utf8ByteLength(trailing);
    }
    if (this.lineBytes > MAX_STREAM_LINE_BYTES) {
      this.rejectOversizedLine();
      return;
    }
    if (this.overflow) return;
    if (this.line.trim().length > 0) {
      this.parseLine(this.line.replace(/\r$/, ""));
      if (this.state.malformed) this.state.truncated = true;
    }
  }

  private bindSession(sessionId: string | undefined): void {
    if (!sessionId) {
      this.state.malformed = true;
      return;
    }
    if (this.state.sessionId && this.state.sessionId !== sessionId) {
      this.state.contradictory = true;
      return;
    }
    this.state.sessionId = sessionId;
  }

  private bindText(
    field: "claudeCodeVersion" | "model",
    value: string | undefined,
  ): void {
    if (!value) return;
    const current = this.state[field];
    if (current && current !== value) this.state.contradictory = true;
    else this.state[field] = value;
  }

  private parseLine(line: string): void {
    if (line.trim().length === 0) return;
    if (this.state.terminalRecords > 0) {
      this.state.contradictory = true;
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.state.malformed = true;
      return;
    }
    if (!isRecord(value)) {
      this.state.malformed = true;
      return;
    }
    const type = value.type;
    const subtype = typeof value.subtype === "string" ? value.subtype : "";
    const preInitSystem = type === "system" &&
      (subtype === "init" || CLAUDE_STARTUP_SYSTEM_SUBTYPES.has(subtype));
    if (!this.state.initialized && !preInitSystem) {
      this.state.malformed = true;
      if (isSignedOutResult(value)) this.state.signInExpired = true;
      return;
    }
    const eventSession = textField(value, ["session_id", "sessionId"]);
    if (eventSession) this.bindSession(eventSession);
    if (type === "system") this.parseSystem(value);
    else if (type === "api_retry") this.parseApiRetry(value);
    else if (type === "result") this.parseResult(value);
    else if (type === "rate_limit_event") this.parseRateLimit(value);
    else if (type === "assistant") {
      this.parseAssistantError(value);
      this.countAssistantTurn(value);
      this.collectAnswerText(value);
      this.collectThinking(value);
      this.trackEditCalls(value);
    } else if (type === "user") this.settleEditCalls(value);
  }

  private trackEditCalls(value: JsonObject): void {
    if (this.onEditStep === undefined) return;
    for (const block of messageBlocks(value)) {
      if (
        block.type === "tool_use" && typeof block.id === "string" &&
        typeof block.name === "string" && CHECKPOINT_EDIT_TOOLS.has(block.name)
      ) this.pendingEdits.add(block.id);
    }
  }

  private settleEditCalls(value: JsonObject): void {
    if (this.onEditStep === undefined) return;
    const settled = messageBlocks(value).some((block) =>
      block.type === "tool_result" &&
      typeof block.tool_use_id === "string" &&
      this.pendingEdits.delete(block.tool_use_id)
    );
    if (settled) this.onEditStep();
  }

  private recordQuota(evidence: Partial<ClaudeQuotaEvidence>): void {
    const current = this.state.quota;
    this.state.quota = {
      rateLimitType: evidence.rateLimitType ?? current?.rateLimitType ?? null,
      resetsAt: evidence.resetsAt ?? current?.resetsAt ?? null,
    };
  }

  // Only a rejected limit is quota; allowed and allowed_warning are not.
  private parseRateLimit(value: JsonObject): void {
    const info = value.rate_limit_info;
    if (!isRecord(info) || info.status !== "rejected") return;
    const type = info.rateLimitType;
    const resetsAt = info.resetsAt;
    this.recordQuota({
      rateLimitType: typeof type === "string" &&
          CLAUDE_RATE_LIMIT_TYPES.has(type)
        ? type
        : null,
      resetsAt: typeof resetsAt === "number" && Number.isSafeInteger(resetsAt)
        ? resetsAt
        : null,
    });
  }

  // A reply is one turn however many records carry it, so only the first record
  // of each message id counts; a record with no id cannot be matched and counts.
  private countAssistantTurn(value: JsonObject): void {
    const message = value.message;
    const id = message !== null && typeof message === "object"
      ? (message as JsonObject).id
      : undefined;
    if (typeof id !== "string" || id === "") {
      this.state.assistantTurns++;
    } else if (!this.assistantMessageIds.has(id)) {
      this.assistantMessageIds.add(id);
      this.state.assistantTurns++;
    }
  }

  private collectThinking(value: JsonObject): void {
    const message = value.message;
    if (message === null || typeof message !== "object") return;
    const content = (message as JsonObject).content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block === null || typeof block !== "object") continue;
      const { type, thinking } = block as JsonObject;
      if (
        type === "thinking" && typeof thinking === "string" &&
        thinking.trim() !== "" &&
        this.state.thinkingText.length < MAX_THINKING_BLOCKS
      ) {
        this.state.thinkingText.push(thinking);
        this.state.thinkingFinishedAfterMs = Date.now() - this.startedAt;
      }
    }
  }

  // The text blocks of an assistant record are kept, in order, as the answer a
  // freeform step falls back to when the session never reports a result.
  private collectAnswerText(value: JsonObject): void {
    const message = value.message;
    if (message === null || typeof message !== "object") return;
    const content = (message as JsonObject).content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (
        block !== null && typeof block === "object" &&
        (block as JsonObject).type === "text" &&
        typeof (block as JsonObject).text === "string" &&
        this.state.answerText.length < 200
      ) this.state.answerText.push((block as JsonObject).text as string);
    }
  }

  // A usage-limit refusal arrives as an assistant record with a top-level
  // error. api_retry also says `rate_limit` but is retried, so it is not quota.
  private parseAssistantError(value: JsonObject): void {
    if (value.error === "rate_limit" || value.error === "billing_error") {
      this.recordQuota({});
    }
    if (value.error === "authentication_failed") {
      this.state.signInExpired = true;
    }
  }

  private parseSystem(value: JsonObject): void {
    const subtype = typeof value.subtype === "string" ? value.subtype : "";
    const version = textField(value, [
      "claude_code_version",
      "claudeCodeVersion",
      "version",
    ]);
    const model = textField(value, ["model"]);
    if (subtype === "init") {
      if (this.state.initialized) this.state.contradictory = true;
      this.state.initialized = true;
      this.bindSession(textField(value, ["session_id", "sessionId"]));
      this.bindText("claudeCodeVersion", version);
      this.bindText("model", model);
      const capabilities = arrayOfText(value.capabilities);
      this.state.capabilities = capabilities.length > 0
        ? capabilities
        : arrayOfText(value.tools);
      return;
    }
    this.bindText("claudeCodeVersion", version);
    this.bindText("model", model);
    if (subtype === "api_retry") this.parseApiRetry(value);
  }

  private parseApiRetry(value: JsonObject): void {
    if (this.state.apiRetryEvents.length >= MAX_API_RETRY_EVENTS) return;
    const event = {
      type: "api_retry" as const,
      attempt: numberField(value, ["attempt", "retry_attempt"]),
      delayMs: numberField(value, [
        "retry_delay_ms",
        "retry_after_ms",
        "retryAfterMs",
        "delay_ms",
      ]),
    };
    this.state.apiRetryEvents.push(event);
    this.eventRecorder?.record(event);
  }

  private parseResult(value: JsonObject): void {
    if (!this.state.initialized) this.state.malformed = true;
    this.bindSession(textField(value, ["session_id", "sessionId"]));
    const cost = numberField(value, ["total_cost_usd"]);
    if (cost !== null) this.state.totalCostUsd = cost;
    const subtype = typeof value.subtype === "string" ? value.subtype : "";
    const failure = value.is_error === true || subtype !== "success";
    this.state.terminalRecords++;
    this.state.resultRecord = value;
    if (isSignedOutResult(value)) this.state.signInExpired = true;
    if (failure) this.state.terminal = "failure";
    else if (this.state.terminal !== "failure") this.state.terminal = "success";
  }
}

function isSignedOutResult(value: Record<string, unknown>): boolean {
  if (value.type !== "result") return false;
  const failed = value.is_error === true || value.subtype !== "success";
  return failed &&
    CREDENTIAL_FAILURE_PATTERN.test(textField(value, ["result"]) ?? "");
}

const CLAUDE_ERROR_SUBTYPES: ReadonlySet<unknown> = new Set([
  "error_during_execution",
  "error_max_budget_usd",
  "error_max_structured_output_retries",
  "error_max_turns",
]);

function claudeStreamFaultDetail(
  state: ClaudeStreamState,
  runProblems: readonly (string | false)[],
): string {
  const subtype = state.resultRecord?.subtype;
  const ended = CLAUDE_ERROR_SUBTYPES.has(subtype) ? subtype : "unknown";
  const problems = [
    ...runProblems,
    state.oversizedLine === true &&
    `a line over the ${STREAM_LINE_LIMIT_TEXT}`,
    state.malformed && state.oversizedLine !== true && "an unreadable line",
    !state.initialized && "no start record",
    state.terminalRecords === 0 && "no result record",
    state.contradictory && "records that contradict each other",
    state.terminal === "failure" &&
    `the agent ended with an error (${ended})`,
  ].filter((problem) => problem !== false);
  return [
    "The Claude Code stream did not contain a valid, consistent successful terminal result",
    ...problems,
  ].join("; ") + ".";
}

// The result shape is validated by workerActionOutputSchema at the supervisor boundary.

type ClaudeCopyBudget = {
  files: number;
  bytes: number;
};

function pathInside(root: string, candidate: string): boolean {
  const child = relative(resolve(root), resolve(candidate));
  return child === "" ||
    (!child.startsWith("..") && child !== ".." && !child.includes("/../"));
}

function safeStateSegment(value: string | undefined): value is string {
  return value !== undefined && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

async function sweepClaudeAttemptDirectories(stateDir: string): Promise<void> {
  const root = join(stateDir, "claude-harness");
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

async function copyClaudeEntry(
  source: string,
  destination: string,
  budget: ClaudeCopyBudget,
  depth: number,
  skipNames: readonly string[],
): Promise<boolean> {
  if (depth > MAX_NATIVE_STATE_DEPTH) {
    throw new Error("CLAUDE_HARNESS_NATIVE_STATE_DEPTH");
  }
  const info = await lstat(source);
  if (info.isSymbolicLink()) {
    throw new Error("CLAUDE_HARNESS_NATIVE_STATE_SYMLINK");
  }
  if (info.isFile()) {
    // Session state never carries credentials, whatever depth the child hid
    // an auth file at.
    if (skipNames.includes(basename(source))) return false;
    if (info.size > MAX_NATIVE_STATE_BYTES) {
      throw new Error("CLAUDE_HARNESS_NATIVE_STATE_FILE_TOO_LARGE");
    }
    if (
      budget.files >= MAX_NATIVE_STATE_FILES ||
      budget.bytes + info.size > MAX_NATIVE_STATE_BYTES
    ) {
      throw new Error("CLAUDE_HARNESS_NATIVE_STATE_TOO_LARGE");
    }
    await mkdir(resolve(destination, ".."), {
      recursive: true,
      mode: 0o700,
    });
    await copyFile(source, destination);
    await chmod(destination, 0o600);
    budget.files++;
    budget.bytes += info.size;
    return true;
  }
  if (!info.isDirectory()) {
    throw new Error("CLAUDE_HARNESS_NATIVE_STATE_ENTRY_UNSUPPORTED");
  }
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await chmod(destination, 0o700);
  const entries = await readdir(source, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  let copied = false;
  for (const entry of entries) {
    copied = await copyClaudeEntry(
      join(source, entry.name),
      join(destination, entry.name),
      budget,
      depth + 1,
      skipNames,
    ) || copied;
  }
  return copied;
}

async function copyClaudeAllowlist(
  sourceRoot: string,
  destinationRoot: string,
  allowlist: readonly string[],
  skipNames: readonly string[] = [],
): Promise<boolean> {
  const rootInfo = await lstat(sourceRoot).catch((error) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  if (!rootInfo) return false;
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error("CLAUDE_HARNESS_NATIVE_STATE_ROOT_INVALID");
  }
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
  await chmod(destinationRoot, 0o700);
  const budget = { files: 0, bytes: 0 };
  let copied = false;
  for (const name of allowlist) {
    const source = join(sourceRoot, name);
    const destination = join(destinationRoot, name);
    if (
      !pathInside(sourceRoot, source) ||
      !pathInside(destinationRoot, destination)
    ) {
      throw new Error("CLAUDE_HARNESS_NATIVE_STATE_PATH");
    }
    const info = await lstat(source).catch((error) => {
      if (isNotFound(error)) return undefined;
      throw error;
    });
    if (!info) continue;
    copied = await copyClaudeEntry(source, destination, budget, 0, skipNames) ||
      copied;
  }
  return copied;
}

type ClaudeSessionScanBudget = {
  files: number;
  bytes: number;
};

function isSupportedClaudeNativePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  const parts = normalized.split("/");
  if (
    normalized.startsWith("/") ||
    parts.length < 2 ||
    parts.some((part) => part === "" || part === "." || part === "..") ||
    !["projects", "sessions"].includes(parts[0])
  ) return false;
  const name = parts[parts.length - 1];
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  return CLAUDE_NATIVE_SESSION_EXTENSIONS.has(extension);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

type ClaudeNativeRecordFileResult =
  | { readonly kind: "match"; readonly evidence: ClaudeSessionEvidence }
  | { readonly kind: "none" | "invalid" };

async function validateClaudeNativeRecordFile(
  statePath: string,
  relativePath: string,
  sessionId: string,
  budget: ClaudeSessionScanBudget,
): Promise<ClaudeNativeRecordFileResult> {
  if (!isSupportedClaudeNativePath(relativePath)) {
    return { kind: "invalid" };
  }
  const parts = relativePath.replaceAll("\\", "/").split("/");
  let current = resolve(statePath);
  const rootInfo = await lstat(current).catch(() => undefined);
  if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    return { kind: "invalid" };
  }
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) {
      return { kind: "invalid" };
    }
  }
  const filePath = join(current, parts[parts.length - 1]);
  const info = await lstat(filePath).catch(() => undefined);
  if (
    !info || info.isSymbolicLink() || !info.isFile() ||
    info.size > MAX_NATIVE_STATE_BYTES ||
    budget.files >= MAX_NATIVE_STATE_FILES ||
    budget.bytes + info.size > MAX_NATIVE_STATE_BYTES
  ) return { kind: "invalid" };
  const bytes = await readFile(filePath);
  budget.files++;
  budget.bytes += bytes.byteLength;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "invalid" };
  }
  let found = false;
  let wrongSession = false;
  let recordCount = 0;
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    if (utf8ByteLength(line) > MAX_NATIVE_RECORD_LINE_BYTES) {
      return { kind: "invalid" };
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return { kind: "invalid" };
    }
    if (!isRecord(record) || ++recordCount > MAX_NATIVE_SESSION_RECORDS) {
      return { kind: "invalid" };
    }
    const hasSnake = Object.hasOwn(record, "session_id");
    const hasCamel = Object.hasOwn(record, "sessionId");
    if (
      (hasSnake && typeof record.session_id !== "string") ||
      (hasCamel && typeof record.sessionId !== "string")
    ) return { kind: "invalid" };
    const snake = hasSnake ? record.session_id as string : undefined;
    const camel = hasCamel ? record.sessionId as string : undefined;
    if (snake !== undefined && camel !== undefined && snake !== camel) {
      return { kind: "invalid" };
    }
    const recordSession = snake ?? camel;
    if (recordSession === undefined) continue;
    if (recordSession === sessionId) found = true;
    else wrongSession = true;
  }
  if (found && wrongSession) return { kind: "invalid" };
  if (!found) return { kind: "none" };
  return {
    kind: "match",
    evidence: {
      relativePath: parts.join("/"),
      sha256: await sha256Hex(bytes),
    },
  };
}

type ClaudeNativeScanResult = {
  evidence?: ClaudeSessionEvidence;
  invalid: boolean;
};

async function scanClaudeNativeRecords(
  statePath: string,
  source: string,
  sessionId: string,
  budget: ClaudeSessionScanBudget,
  depth: number,
): Promise<ClaudeNativeScanResult> {
  if (depth > MAX_NATIVE_STATE_DEPTH) {
    return { invalid: true };
  }
  const info = await lstat(source).catch(() => undefined);
  if (!info || info.isSymbolicLink()) return { invalid: true };
  if (info.isFile()) {
    const relativePath = relative(resolve(statePath), resolve(source));
    if (!isSupportedClaudeNativePath(relativePath)) return { invalid: false };
    const result = await validateClaudeNativeRecordFile(
      statePath,
      relativePath,
      sessionId,
      budget,
    );
    return result.kind === "match"
      ? { evidence: result.evidence, invalid: false }
      : { invalid: result.kind === "invalid" };
  }
  if (!info.isDirectory()) return { invalid: true };
  const entries = await readdir(source, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  let evidence: ClaudeSessionEvidence | undefined;
  for (const entry of entries) {
    const result = await scanClaudeNativeRecords(
      statePath,
      join(source, entry.name),
      sessionId,
      budget,
      depth + 1,
    );
    if (result.invalid) return result;
    if (result.evidence) {
      if (evidence) return { invalid: true };
      evidence = result.evidence;
    }
  }
  return { evidence, invalid: false };
}

async function findClaudeSessionEvidence(
  statePath: string,
  sessionId: string,
): Promise<ClaudeSessionEvidence | undefined> {
  const budget = { files: 0, bytes: 0 };
  let evidence: ClaudeSessionEvidence | undefined;
  for (const name of ["projects", "sessions"] as const) {
    const root = join(statePath, name);
    const info = await lstat(root).catch((error) => {
      if (isNotFound(error)) return undefined;
      throw error;
    });
    if (!info) continue;
    const result = await scanClaudeNativeRecords(
      statePath,
      root,
      sessionId,
      budget,
      0,
    );
    if (result.invalid) return undefined;
    if (result.evidence) {
      if (evidence) return undefined;
      evidence = result.evidence;
    }
  }
  return evidence;
}

async function validateClaudeSessionEvidence(
  statePath: string,
  evidence: ClaudeSessionEvidence,
  sessionId: string,
): Promise<boolean> {
  const budget = { files: 0, bytes: 0 };
  const result = await validateClaudeNativeRecordFile(
    statePath,
    evidence.relativePath,
    sessionId,
    budget,
  );
  return result.kind === "match" &&
    result.evidence.sha256 === evidence.sha256;
}

function claudeSessionStatePath(
  options: ClaudeHarnessOptions,
  assignment: JobAssignment,
  sessionId: string,
): string | undefined {
  const input = isRecord(assignment.input) ? assignment.input : {};
  const repositoryId = typeof input.repositoryId === "string"
    ? input.repositoryId
    : undefined;
  if (
    !options.stateDir ||
    !safeStateSegment(repositoryId) ||
    !safeStateSegment(assignment.agentSessionId) ||
    !safeStateSegment(sessionId)
  ) return undefined;
  return join(
    options.stateDir,
    "claude-harness",
    "sessions",
    repositoryId,
    assignment.agentSessionId,
    sessionId,
  );
}

function explicitResumeStatePath(
  options: ClaudeHarnessOptions,
  checkpoint: JsonObject,
): string | undefined {
  const path = textField(checkpoint, [
    "localStatePath",
    "resumeStatePath",
    "statePath",
    "configPath",
  ]);
  return options.stateDir && path && pathInside(options.stateDir, path)
    ? path
    : undefined;
}
function checkpointSidecarPath(statePath: string): string {
  return join(statePath, CLAUDE_CHECKPOINT_SIDECAR);
}

function claudeRepositoryId(assignment: JobAssignment): string | undefined {
  const input = isRecord(assignment.input) ? assignment.input : {};
  const repositoryId = textField(input, ["repositoryId"]);
  return safeStateSegment(repositoryId) ? repositoryId : undefined;
}

async function verifiedClaudeCheckpointMetadata(
  statePath: string,
  assignment: JobAssignment,
  sessionId: string,
  checkpointTokenValue: string,
  baseSha: string,
  harnessVersion: string,
): Promise<ClaudeCheckpointMetadata | undefined> {
  try {
    const metadataPath = checkpointSidecarPath(statePath);
    const info = await lstat(metadataPath);
    if (
      info.isSymbolicLink() || !info.isFile() ||
      info.size > MAX_CHECKPOINT_SIDECAR_BYTES
    ) return undefined;
    const value: unknown = JSON.parse(await readFile(metadataPath, "utf8"));
    const repositoryId = claudeRepositoryId(assignment);
    if (
      !isRecord(value) ||
      value.schemaVersion !== 1 ||
      typeof value.repositoryId !== "string" ||
      typeof value.agentSessionId !== "string" ||
      typeof value.sessionId !== "string" ||
      typeof value.checkpointToken !== "string" ||
      typeof value.worktreeRevision !== "string" ||
      value.repositoryId !== repositoryId ||
      value.agentSessionId !== assignment.agentSessionId ||
      value.sessionId !== sessionId ||
      value.checkpointToken !== checkpointTokenValue ||
      value.worktreeRevision !== baseSha ||
      typeof value.harnessVersion !== "string" ||
      value.harnessVersion !== harnessVersion ||
      typeof value.nativeFile !== "string" ||
      !isSupportedClaudeNativePath(value.nativeFile) ||
      typeof value.nativeFileSha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(value.nativeFileSha256)
    ) return undefined;
    return {
      schemaVersion: 1,
      repositoryId: value.repositoryId,
      agentSessionId: value.agentSessionId,
      sessionId: value.sessionId,
      checkpointToken: value.checkpointToken,
      worktreeRevision: value.worktreeRevision,
      harnessVersion: value.harnessVersion,
      nativeFile: value.nativeFile,
      nativeFileSha256: value.nativeFileSha256.toLowerCase(),
    };
  } catch {
    return undefined;
  }
}

async function writeClaudeCheckpointMetadata(
  statePath: string,
  metadata: ClaudeCheckpointMetadata,
): Promise<void> {
  const serialized = JSON.stringify(metadata);
  if (utf8ByteLength(serialized) > MAX_CHECKPOINT_SIDECAR_BYTES) {
    throw new Error("CLAUDE_HARNESS_CHECKPOINT_METADATA_TOO_LARGE");
  }
  const metadataPath = checkpointSidecarPath(statePath);
  await writeFile(metadataPath, serialized);
  await chmod(metadataPath, 0o600);
}

/**
 * True when the Claude credentials file under `sourceRoot` is a regular,
 * non-symlink file. Any lstat failure (missing, permission, other) is
 * "unavailable"; this never throws. Shared by the auth copy and the
 * `capability:model` readiness check so both judge the same condition.
 */
export async function claudeAuthSourceAvailable(
  sourceRoot: string,
): Promise<boolean> {
  try {
    const info = await lstat(join(sourceRoot, ".credentials.json"));
    return !info.isSymbolicLink() && info.isFile();
  } catch {
    return false;
  }
}

export async function prepareClaudeAuth(
  sourceRoot: string,
  destinationRoot: string,
  need?: ClaudeLoginNeed,
): Promise<void> {
  if (!(await claudeAuthSourceAvailable(sourceRoot))) {
    throw new Error("CLAUDE_HARNESS_AUTH_UNAVAILABLE");
  }
  if (need !== undefined) await waitForClaudeLogin(sourceRoot, need);
  const copied = await writeClaudeSignInCopy(
    join(sourceRoot, CLAUDE_AUTH_ALLOWLIST[0]),
    join(destinationRoot, CLAUDE_AUTH_ALLOWLIST[0]),
  );
  if (!copied) throw new Error("CLAUDE_HARNESS_AUTH_UNAVAILABLE");
}

async function prepareClaudeResume(
  options: ClaudeHarnessOptions,
  assignment: JobAssignment,
  input: JsonObject,
  baseSha: string,
  configPath: string,
  harnessVersion: string,
): Promise<string | undefined> {
  const checkpoint = matchingClaudeResumeCheckpoint(
    assignment,
    input,
    baseSha,
  );
  if (!checkpoint) return undefined;
  const resumeSession = checkpointSessionIdentity(checkpoint);
  const resumeToken = checkpointToken(checkpoint);
  if (!resumeSession || !resumeToken) return undefined;
  const statePath = explicitResumeStatePath(options, checkpoint) ??
    claudeSessionStatePath(options, assignment, resumeSession);
  if (
    !statePath || !options.stateDir || !pathInside(options.stateDir, statePath)
  ) {
    return undefined;
  }
  const metadata = await verifiedClaudeCheckpointMetadata(
    statePath,
    assignment,
    resumeSession,
    resumeToken,
    baseSha,
    harnessVersion,
  );
  if (!metadata) return undefined;
  if (
    !await validateClaudeSessionEvidence(
      statePath,
      {
        relativePath: metadata.nativeFile,
        sha256: metadata.nativeFileSha256,
      },
      resumeSession,
    )
  ) return undefined;
  const copied = await copyClaudeAllowlist(
    statePath,
    configPath,
    CLAUDE_STATE_ALLOWLIST,
    CLAUDE_AUTH_ALLOWLIST,
  );
  if (!copied) return undefined;
  return await validateClaudeSessionEvidence(
      configPath,
      {
        relativePath: metadata.nativeFile,
        sha256: metadata.nativeFileSha256,
      },
      resumeSession,
    )
    ? resumeSession
    : undefined;
}

async function retainClaudeSessionState(
  options: ClaudeHarnessOptions,
  assignment: JobAssignment,
  configPath: string,
  sessionId: string | undefined,
  checkpointTokenValue: string | undefined,
  baseSha: string,
  harnessVersion: string,
): Promise<void> {
  if (!sessionId || !checkpointTokenValue) return;
  const repositoryId = claudeRepositoryId(assignment);
  const statePath = claudeSessionStatePath(options, assignment, sessionId);
  if (!statePath || !options.stateDir || !repositoryId) return;
  const copied = await copyClaudeAllowlist(
    configPath,
    statePath,
    CLAUDE_STATE_ALLOWLIST,
    CLAUDE_AUTH_ALLOWLIST,
  );
  if (!copied) return;
  const evidence = await findClaudeSessionEvidence(statePath, sessionId);
  if (!evidence) return;
  await writeClaudeCheckpointMetadata(statePath, {
    schemaVersion: 1,
    repositoryId,
    agentSessionId: assignment.agentSessionId!,
    sessionId,
    checkpointToken: checkpointTokenValue,
    worktreeRevision: baseSha,
    harnessVersion,
    nativeFile: evidence.relativePath,
    nativeFileSha256: evidence.sha256,
  });
}

export async function claudeConfigDirectory(
  options: Pick<ClaudeHarnessOptions, "stateDir">,
  assignment: JobAssignment,
): Promise<{ root: string; path: string; home: string }> {
  let root: string;
  if (options.stateDir) {
    if (!safeStateSegment(assignment.attemptId)) {
      throw new Error("CLAUDE_HARNESS_ATTEMPT_ID_INVALID");
    }
    const stateDir = options.stateDir;
    await sweepAttemptRootOnce(
      resolve(stateDir, "claude-harness"),
      () => sweepClaudeAttemptDirectories(stateDir),
    );
    root = join(options.stateDir, "claude-harness", assignment.attemptId);
    await mkdir(root, { recursive: true, mode: 0o700 });
  } else {
    root = await mkdtemp(join(tmpdir(), "bakery-claude-config-"));
  }
  await chmod(root, 0o700);
  // CLAUDE_CONFIG_DIR and the child HOME both live under the attempt root, so
  // one recursive removal clears them and the child never sees operator HOME.
  const path = join(root, "config");
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
  return { root, path, home: await prepareHarnessHome(root) };
}

export function claudeModelFor(
  assignment: Pick<JobAssignment, "billing">,
  workerDefault: string | undefined,
): string | undefined {
  const assigned = assignment.billing?.model;
  return assigned !== undefined && assigned !== "" ? assigned : workerDefault;
}

function claudeFinalText(
  state: Pick<ClaudeStreamState, "resultRecord" | "answerText">,
): string {
  const result = state.resultRecord?.result;
  return typeof result === "string" ? result : state.answerText.join("\n\n");
}

export function claudeAddedDirectories(
  context: Extract<HarnessContext, { ok: true }>,
): string[] {
  const directories = [
    ...(context.contextDir === undefined ? [] : [context.contextDir]),
    ...context.skillDirectories,
  ];
  return directories.flatMap((directory) => ["--add-dir", directory]);
}

export function claudeSkillEditDenials(
  directories: readonly string[],
): string[] {
  return directories.map((directory) => `Edit(/${directory}/**)`);
}

function canonicalDirectory(directory: string): string {
  const absolute = resolve(directory);
  try {
    return realpathSync(absolute);
  } catch (error) {
    const parent = dirname(absolute);
    if (!isNotFound(error) || parent === absolute) return absolute;
    return join(canonicalDirectory(parent), basename(absolute));
  }
}

export function claudeAbsoluteTreeRule(
  tool: string,
  directory: string,
): string {
  const absolute = canonicalDirectory(directory).replace(/^\/+/, "");
  return `${tool}(//${absolute}/**)`;
}

export function claudeWriteDenials(directories: readonly string[]): string[] {
  return directories.flatMap((directory) =>
    FREEFORM_WRITE_TOOLS.map((tool) => claudeAbsoluteTreeRule(tool, directory))
  );
}

export type ClaudeFreeformPermissions = Readonly<{
  tools: readonly string[];
  allowed: readonly string[];
  denied: readonly string[];
}>;

export function claudeFreeformPermissions(options: {
  tools: readonly string[];
  outDir: string | undefined;
  protectedDirectories: readonly string[];
}): ClaudeFreeformPermissions {
  const writes = (tool: string) =>
    (FREEFORM_WRITE_TOOLS as readonly string[]).includes(tool);
  const tools = options.tools.filter((tool) => tool !== FREEFORM_RENDER_TOOL);
  const outDir = options.outDir;
  return {
    tools,
    allowed: tools.flatMap((tool) =>
      !writes(tool) ? [tool] : outDir === undefined ? [] : [
        claudeAbsoluteTreeRule(tool, outDir),
      ]
    ),
    denied: outDir === undefined
      ? []
      : claudeWriteDenials(options.protectedDirectories),
  };
}

type ClaudeAttemptOptions =
  & ClaudeHarnessOptions
  & Readonly<{ preparedSkills?: PreparedSkillContext }>;

async function executeClaudeHarness(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: ClaudeAttemptOptions,
  restore: HarnessRestoreTarget,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const input = isRecord(assignment.input) ? assignment.input : {};
  const repair = assignment.action === HARNESS_REPAIR_ACTION
    ? readRepairInput(assignment, CLAUDE_FAULT_NAMING)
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
    return claudeHarnessFault(
      "CLAUDE_HARNESS_INPUT_INVALID",
      "The Claude Code harness needs a plan artifact and a repository profile.",
      500,
      false,
    );
  }
  if (options.stateDir && !safeStateSegment(assignment.attemptId)) {
    return claudeHarnessFault(
      "CLAUDE_HARNESS_INPUT_INVALID",
      "The Claude Code harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const worktree = await options.repositoryFor(assignment);
  const dirty = await requireCleanHarnessWorktree(worktree, "CLAUDE_HARNESS");
  if (dirty) return dirty;
  const baseMerge = watchBaseMerge();
  const fresh = await startFreshFromPinnedBase(
    worktree,
    assignment.input,
    assignment.attemptId,
    "CLAUDE_HARNESS",
    baseSupplierFor(options.readBaseBundle, assignment),
    {
      readMergeBase: mergeBaseSupplierFor(options.readMergeBase, assignment),
      onBaseNotMerged: baseMerge.onBaseNotMerged,
    },
  );
  if (fresh) return fresh;
  const startHead = await harnessHeadRevision(worktree, "CLAUDE_HARNESS");
  const repairStart = repair === undefined
    ? { restored: startHead }
    : await restoreRepairRevision(
      CLAUDE_FAULT_NAMING,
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
    commitUserName: "Bakery Claude Code Harness",
    artifactName: `claude-patch-${assignment.jobId}-${assignment.fence}.diff`,
    source: "claude-harness",
    commitFailureCode: "CLAUDE_HARNESS_COMMIT_FAILED",
    digestMismatchCode: "CLAUDE_HARNESS_ARTIFACT_DIGEST_MISMATCH",
    gitFailurePrefix: "CLAUDE_HARNESS",
    secrets: restore.secrets,
    restoreTarget: restore,
    restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
    faultTitle: "The Claude Code harness could not complete the bounded task",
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
        implement: { shell: false },
      }),
      input,
    ),
    baseMerge.skipped(),
  );
  const commitMessage = repair !== undefined
    ? repairCommitMessage(repair, briefInstructions(input))
    : implementCommitMessage(planArtifact, briefInstructions(input));
  const config = await claudeConfigDirectory(options, assignment);
  const checkpoints = harnessCheckpoints({
    assignment,
    repository: worktree,
    baseSha,
    publish: options.publishFor(assignment),
    source: "claude-harness",
    secrets: async () => [
      ...(restore.secrets ?? []),
      ...await claudeCredentialSecrets(
        join(config.path, CLAUDE_AUTH_ALLOWLIST[0]),
      ),
    ],
    signal,
  });
  let parser = new ClaudeStreamParser(
    options.eventRecorder,
    checkpoints.request,
  );
  const resumeCheckpoint = matchingClaudeResumeCheckpoint(
    assignment,
    input,
    baseSha,
  );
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
      return claudeHarnessFault(
        `CLAUDE_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const credentials = await claudeCredentials(
      options,
      config.path,
      assignment,
      {
        timeLimitMs: stepBoundTimeLimitMs(
          options.timeLimitMs ?? HARNESS_DEFAULT_TIME_LIMIT_MS,
          assignment.input,
        ),
        signal,
      },
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    restore.secrets = [...(restore.secrets ?? []), ...credentialSecrets];
    const childEnvironment = {
      ...claudeChildEnvironment(config, assignment),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
    };
    const claudeExecutable = options.claudeExecutable ?? "claude";
    const versionProbe = await probeHarnessVersion(
      claudeExecutable,
      worktree,
      childEnvironment,
      signal,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("CLAUDE", versionProbe.teardown);
    }
    if (versionProbe.timedOut) {
      return claudeHarnessFault(
        "CLAUDE_HARNESS_TIMEOUT",
        "The pinned Claude Code CLI version probe exceeded its startup deadline.",
        504,
        true,
      );
    }
    const harnessVersion = versionProbe.version;
    if (!harnessVersion) {
      return claudeHarnessFault(
        "CLAUDE_HARNESS_EXIT_NONZERO",
        "The pinned Claude Code CLI version probe did not complete successfully.",
        502,
        false,
      );
    }
    let resumeSession: string | undefined;
    try {
      resumeSession = await prepareClaudeResume(
        options,
        assignment,
        input,
        baseSha,
        config.path,
        harnessVersion,
      );
    } catch {
      return claudeHarnessFault(
        "CLAUDE_HARNESS_INPUT_INVALID",
        "Claude native state preparation was unavailable.",
        500,
        false,
      );
    }
    const model = claudeModelFor(assignment, options.model);
    let retried = false;
    const askPerson = options.askPersonFor?.(assignment);
    let turnPrompt = `${prompt}${context.promptSection}${
      askPerson === undefined ? "" : `\n\n${STEP_QUESTION_INSTRUCTION}`
    }`;
    let patchSecrets: string[] = [];
    for (;;) {
      const args = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--restricted",
        "--tools",
        CLAUDE_FILE_TOOLS,
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--allowedTools",
        CLAUDE_FILE_TOOLS,
        "--disallowedTools",
        ...claudeReadDenials(config.path),
        `Edit(/${resolve(config.path)}/**)`,
        ...claudeSkillEditDenials(context.skillDirectories),
        ...(model === undefined ? [] : ["--model", model]),
        ...(options.effort === undefined ? [] : ["--effort", options.effort]),
        ...(resumeSession ? ["--resume", resumeSession] : []),
        ...claudeAddedDirectories(context),
      ];
      const claudeRun = runBoundedHarness({
        executable: claudeExecutable,
        cwd: worktree,
        prompt: turnPrompt,
        timeLimitMs: stepBoundTimeLimitMs(
          options.timeLimitMs ?? HARNESS_DEFAULT_TIME_LIMIT_MS,
          assignment.input,
        ),
        signal,
        output,
        groupKillExecutable: options.groupKillExecutable,
        environment: childEnvironment,
        onOutput: (channel, chunk) => {
          if (channel === "stdout") parser.feed(chunk);
        },
        args,
      });
      const run = await checkpointWhile(checkpoints, null, () => claudeRun);
      parser.finish();
      recordClaudeRun(parser.state, model);
      const sessionId = parser.state.sessionId;
      if (signal.aborted) return harnessCanceledOutcome(run.teardown);
      if (run.timedOut) {
        if (
          run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
        ) {
          return harnessTeardownFault("CLAUDE", run.teardown);
        }
        const timedOutSecrets = [
          assignment.leaseToken,
          ...(assignment.sessionCredential === undefined
            ? []
            : [assignment.sessionCredential]),
          ...(options.redactionSecrets ?? []),
          ...credentialSecrets,
          ...await claudeCredentialSecrets(
            join(config.path, CLAUDE_AUTH_ALLOWLIST[0]),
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
            commitUserName: "Bakery Claude Code Harness",
            artifactName:
              `claude-patch-${assignment.jobId}-${assignment.fence}.diff`,
            source: "claude-harness",
            commitFailureCode: "CLAUDE_HARNESS_COMMIT_FAILED",
            digestMismatchCode: "CLAUDE_HARNESS_ARTIFACT_DIGEST_MISMATCH",
            gitFailurePrefix: "CLAUDE_HARNESS",
            secrets: timedOutSecrets,
            restoreTarget: restore,
            restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
            faultTitle:
              "The Claude Code harness could not complete the bounded task",
          },
          claudeHarnessFault(
            "CLAUDE_HARNESS_TIMEOUT",
            "The pinned Claude Code run exceeded its explicit time limit and was stopped.",
            504,
            true,
            parser.state.apiRetryEvents,
          ),
        );
      }
      const quota = parser.state.quota;
      if (
        quota !== undefined && parser.state.initialized &&
        !parser.state.malformed && !parser.state.contradictory &&
        parser.state.terminal !== "success"
      ) {
        return claudeHarnessFault(
          "quota_exceeded",
          `The Claude Code provider reported exhausted quota or rate limit.${
            quota.rateLimitType ? ` rate_limit_type=${quota.rateLimitType}` : ""
          }${quotaResetDetail(quota.resetsAt)}`,
          429,
          false,
          parser.state.apiRetryEvents,
        );
      }
      if (
        parser.state.signInExpired === true && !parser.state.contradictory &&
        parser.state.terminal !== "success"
      ) {
        options.onSignInExpired?.();
        return claudeHarnessFault(
          "login_expired",
          "Claude Code rejected the worker credentials. Sign Claude in on this machine.",
          401,
          true,
          parser.state.apiRetryEvents,
        );
      }
      if (run.code !== 0) {
        return claudeHarnessFault(
          "CLAUDE_HARNESS_EXIT_NONZERO",
          parser.state.oversizedLine === true
            ? `claude exited with code ${run.code} after writing a line over the ${STREAM_LINE_LIMIT_TEXT}.`
            : `claude exited with code ${run.code}.`,
          502,
          false,
          parser.state.apiRetryEvents,
        );
      }
      if (
        parser.state.malformed || parser.state.truncated ||
        parser.state.contradictory ||
        !parser.state.initialized ||
        parser.state.terminalRecords !== 1 ||
        parser.state.terminal !== "success" ||
        !parser.state.claudeCodeVersion ||
        !sessionId || !UUID_PATTERN.test(sessionId) ||
        (resumeSession !== undefined && sessionId !== resumeSession)
      ) {
        return claudeHarnessFault(
          "CLAUDE_HARNESS_EXIT_NONZERO",
          claudeStreamFaultDetail(parser.state, [
            !parser.state.claudeCodeVersion && "no Claude Code version",
            (!sessionId || !UUID_PATTERN.test(sessionId)) &&
            "no valid session id",
            resumeSession !== undefined && sessionId !== resumeSession &&
            "a session other than the resumed one",
          ]),
          502,
          false,
          parser.state.apiRetryEvents,
        );
      }
      const changed = await changedContextFault(context, CLAUDE_FAULT_NAMING);
      if (changed) return changed;
      let refreshedSecrets: readonly string[];
      try {
        refreshedSecrets = await claudeCredentialSecrets(
          join(config.path, CLAUDE_AUTH_ALLOWLIST[0]),
        );
      } catch {
        return harnessCredentialUnavailable(
          "CLAUDE",
          "Claude Code",
          "The Claude Code harness could not complete the bounded task",
        );
      }
      await retainClaudeSessionState(
        options,
        assignment,
        config.path,
        sessionId,
        checkpointToken(resumeCheckpoint ?? {}),
        baseSha,
        harnessVersion,
      ).catch(() => undefined);

      patchSecrets = [
        assignment.leaseToken,
        ...(assignment.sessionCredential === undefined
          ? []
          : [assignment.sessionCredential]),
        ...(options.redactionSecrets ?? []),
        ...credentialSecrets,
        ...refreshedSecrets,
      ];
      restore.secrets = patchSecrets;
      const question = askPerson === undefined
        ? undefined
        : parseStepQuestion(claudeFinalText(parser.state));
      if (askPerson !== undefined && question !== undefined) {
        let outcome: Awaited<ReturnType<AskPerson>>;
        try {
          outcome = await askPerson({ question, sessionId, signal });
        } catch {
          outcome = signal.aborted
            ? { state: "canceled" }
            : { state: "terminal", reason: "unreachable" };
        }
        if (outcome.state === "canceled" || signal.aborted) {
          return harnessCanceledOutcome("not-needed");
        }
        if (outcome.state === "terminal") {
          return claudeHarnessFault(
            "CLAUDE_HARNESS_QUESTION_UNANSWERED",
            `The question to the person ended without a reply (${outcome.reason}).`,
            409,
            true,
            parser.state.apiRetryEvents,
          );
        }
        turnPrompt = outcome.reply;
        resumeSession = sessionId;
        parser = new ClaudeStreamParser(
          options.eventRecorder,
          checkpoints.request,
        );
        continue;
      }
      if (repair !== undefined) {
        const stale = await applyRepairMoves(
          worktree,
          claudeFinalText(parser.state),
          { prefix: "CLAUDE_HARNESS" },
          repair,
        );
        if (stale) return stale;
        const missed = await untouchedFixedFindings(
          worktree,
          claudeFinalText(parser.state),
          repair,
        );
        if (missed.length > 0) {
          if (retried) {
            return untouchedFindingsFault(CLAUDE_FAULT_NAMING, missed);
          }
          retried = true;
          turnPrompt = buildUntouchedFindingsPrompt(missed);
          resumeSession = sessionId;
          parser = new ClaudeStreamParser(
            options.eventRecorder,
            checkpoints.request,
          );
          continue;
        }
      }
      break;
    }
    const publication = await publishHarnessPatch({
      assignment,
      repository: worktree,
      baseSha,
      signal,
      publish: options.publishFor(assignment),
      commitMessage,
      commitUserEmail: "bakery-harness@bakery.local",
      commitUserName: "Bakery Claude Code Harness",
      artifactName: `claude-patch-${assignment.jobId}-${assignment.fence}.diff`,
      source: "claude-harness",
      commitFailureCode: "CLAUDE_HARNESS_COMMIT_FAILED",
      digestMismatchCode: "CLAUDE_HARNESS_ARTIFACT_DIGEST_MISMATCH",
      gitFailurePrefix: "CLAUDE_HARNESS",
      requireChanges: repairMustChangeFiles(repair, input),
      noChangesDetail: repairNoChangesDetail(
        repairWithOutput,
        claudeFinalText(parser.state),
        patchSecrets,
      ),
      repair: repairWithOutput,
      secrets: patchSecrets,
      restoreTarget: restore,
      restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
      faultTitle: "The Claude Code harness could not complete the bounded task",
    });
    if ("status" in publication) {
      return withClaudeRetryDetail(
        publication,
        parser.state.apiRetryEvents,
      );
    }

    return {
      status: "completed",
      result: {
        baseSha,
        headSha: publication.headSha,
        // The server binds result sessionId to a Bakery agent session; the
        // native CLI session stays in the retained checkpoint sidecar.
        sessionId: assignment.agentSessionId!,
        artifacts: publication.artifacts,
        claudeCodeVersion: parser.state.claudeCodeVersion,
        model: parser.state.model ?? null,
        capabilities: parser.state.capabilities,
        events: [
          ...baseNotMergedEvents(baseMerge.skipped()),
          ...parser.state.apiRetryEvents,
        ],
        telemetry: { total_cost_usd: parser.state.totalCostUsd },
        ...repairDisputeResult(
          repair,
          claudeFinalText(parser.state),
          patchSecrets,
        ),
      } as unknown as JsonValue,
    };
  } finally {
    await rm(config.root, { recursive: true }).catch(() => undefined);
  }
}

export const CLAUDE_FREEFORM_TOOLS = FREEFORM_STEP_TOOLS;
const CLAUDE_FREEFORM_NAMING = Object.freeze({
  prefix: "CLAUDE_HARNESS",
  title: "The Claude Code harness could not complete the bounded task",
});

/**
 * Runs one `agent.freeform` session: no repository, read tools only, the
 * step's pinned inputs beside it, and a bound on turns, time and cost. A
 * session that hits a bound is stopped and its partial answer is published with
 * the stop named; a session whose stream cannot be trusted is a fault.
 */
async function executeClaudeFreeform(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: ClaudeAttemptOptions,
  /** A repository to read, for a step that reads one; otherwise an empty directory. */
  workspace?: string,
  /** The session's tool gateway, when the caller already opened one. */
  openedGateway?: ToolGatewaySession | null,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  // The caller's gateway, or one opened here for this session alone. A gateway
  // that cannot open leaves the session without MCP tools rather than failing
  // work that may not need them.
  const gateway = openedGateway !== undefined
    ? openedGateway
    : options.toolGateway
    ? await options.toolGateway(assignment, signal).catch(() => null)
    : null;
  try {
    return await runClaudeFreeform(
      assignment,
      signal,
      output,
      options,
      workspace,
      gateway,
    );
  } finally {
    if (openedGateway === undefined) await gateway?.close();
  }
}

async function runClaudeFreeform(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: ClaudeAttemptOptions,
  workspace: string | undefined,
  gateway: ToolGatewaySession | null,
): Promise<ExecutionOutcome> {
  const request = readFreeformRequest(assignment, CLAUDE_FREEFORM_NAMING);
  if (isFreeformFault(request)) return request;
  const tools = freeformTools(
    request,
    CLAUDE_FREEFORM_TOOLS,
    CLAUDE_FREEFORM_NAMING,
  );
  if (!Array.isArray(tools)) return tools as ExecutionOutcome;
  if (options.stateDir && !safeStateSegment(assignment.attemptId)) {
    return claudeHarnessFault(
      "CLAUDE_HARNESS_INPUT_INVALID",
      "The Claude Code harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (assignment.agentSessionId === undefined) {
    return claudeHarnessFault(
      "CLAUDE_HARNESS_INPUT_INVALID",
      "A freeform step needs the server-created agent session.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();
  const access = freeformFileAccess(tools);
  const browser = access.renders
    ? options.browserRunner ?? playwrightBrowserRunner()
    : undefined;
  if (browser !== undefined && !await browser.available()) {
    return browserUnavailableFault(CLAUDE_FREEFORM_NAMING);
  }

  const config = await claudeConfigDirectory(options, assignment);
  let designGateway: ToolGatewaySession | undefined;
  try {
    const workDir = workspace ?? join(config.root, "work");
    if (workspace === undefined) {
      await mkdir(workDir, { recursive: true, mode: 0o700 });
    }
    const outDir = access.writes
      ? resolve(await prepareFreeformOutput(config.root))
      : undefined;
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
      readsLargeInputsOnDemand: offersLargeInputRead(gateway),
    });
    if (!context.ok) {
      return claudeHarnessFault(
        `CLAUDE_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const stepTimeLimitMs = Math.min(
      request.timeoutMs,
      options.timeLimitMs ?? FREEFORM_MAX_TIMEOUT_MS,
    );
    const credentials = await claudeCredentials(
      options,
      config.path,
      assignment,
      { timeLimitMs: stepTimeLimitMs, signal },
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    const childEnvironment = {
      ...claudeChildEnvironment(config, assignment),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
    };
    const claudeExecutable = options.claudeExecutable ?? "claude";
    const versionProbe = await probeHarnessVersion(
      claudeExecutable,
      workDir,
      childEnvironment,
      signal,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("CLAUDE", versionProbe.teardown);
    }
    if (versionProbe.timedOut || !versionProbe.version) {
      return claudeHarnessFault(
        "CLAUDE_HARNESS_EXIT_NONZERO",
        "The pinned Claude Code CLI version probe did not complete successfully.",
        502,
        false,
      );
    }

    const secrets = [
      assignment.leaseToken,
      ...(assignment.sessionCredential === undefined
        ? []
        : [assignment.sessionCredential]),
      ...credentialSecrets,
      ...(
        options.redactionSecrets ?? []
      ),
    ];
    if (browser !== undefined && outDir !== undefined) {
      const openDesignGateway = options.designToolGateway ??
        startDesignToolGateway;
      designGateway = await openDesignGateway(outDir, browser, signal, secrets);
    }
    const parser = new ClaudeStreamParser(options.eventRecorder);
    // A bound the CLI does not enforce is enforced here: the turns are counted
    // from the stream and the child is stopped the moment one too many starts.
    const stopper = new AbortController();
    const relay = () => stopper.abort();
    signal.addEventListener("abort", relay, { once: true });
    let stop: FreeformStop | undefined;
    let gatewayArgs: string[] = [];
    const sealed = workspace === undefined ? [] : ["--strict-mcp-config"];
    const sessionServers = gatewayOffersTools(gateway)
      ? mcpServersOf(gateway.mcpConfig())
      : {};
    const mcpServers = {
      ...sessionServers,
      ...(designGateway === undefined ? {} : designMcpServers(designGateway)),
    };
    if (gatewayOffersTools(gateway) || designGateway !== undefined) {
      const configFile = join(config.path, "tool-gateway.mcp.json");
      await writeFile(
        configFile,
        JSON.stringify({ mcpServers }),
        { mode: 0o600 },
      );
      gatewayArgs = ["--mcp-config", configFile, "--strict-mcp-config"];
    }
    const permissions = claudeFreeformPermissions({
      tools,
      outDir,
      protectedDirectories: [
        config.path,
        config.home,
        ...(context.contextDir === undefined ? [] : [context.contextDir]),
        ...context.skillDirectories,
        ...(workspace === undefined ? [] : [workspace]),
      ],
    });
    const allowed = [
      ...permissions.allowed,
      ...(gatewayOffersTools(gateway)
        ? [`mcp__${TOOL_GATEWAY_SERVER_NAME}`]
        : []),
      ...(designGateway === undefined
        ? []
        : [`mcp__${DESIGN_TOOL_SERVER_NAME}__${RENDER_TOOL_NAME}`]),
    ];
    const model = claudeModelFor(assignment, options.model);
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--restricted",
      "--tools",
      permissions.tools.join(","),
      "--permission-mode",
      "dontAsk",
      "--permission-prompts",
      "none",
      ...(allowed.length === 0 ? [] : ["--allowedTools", allowed.join(",")]),
      ...(gatewayArgs.length === 0 ? sealed : gatewayArgs),
      "--disallowedTools",
      ...claudeReadDenials(config.path),
      ...claudeSkillEditDenials(context.skillDirectories),
      ...permissions.denied,
      "--max-budget-usd",
      String(request.maxCostUsd),
      ...(model === undefined ? [] : ["--model", model]),
      ...(options.effort === undefined ? [] : ["--effort", options.effort]),
      ...claudeAddedDirectories(context),
      ...(outDir === undefined || workspace === undefined
        ? []
        : ["--add-dir", outDir]),
    ];
    const filesSection = outDir === undefined ? "" : freeformFilesPrompt(
      outDir,
      access,
      `mcp__${DESIGN_TOOL_SERVER_NAME}__${RENDER_TOOL_NAME}`,
    );
    let run;
    try {
      run = await runBoundedHarness({
        executable: claudeExecutable,
        cwd: workDir,
        prompt: `${request.prompt}${context.promptSection}${filesSection}`,
        timeLimitMs: stepTimeLimitMs,
        signal: stopper.signal,
        output,
        groupKillExecutable: options.groupKillExecutable,
        environment: childEnvironment,
        onOutput: (channel, chunk) => {
          if (channel !== "stdout") return;
          parser.feed(chunk);
          if (
            stop === undefined && parser.state.assistantTurns > request.maxTurns
          ) {
            stop = "max_turns";
            stopper.abort();
          }
        },
        args,
      });
    } finally {
      signal.removeEventListener("abort", relay);
    }
    parser.finish();
    recordClaudeRun(parser.state, model);
    if (
      run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
    ) return harnessTeardownFault("CLAUDE", run.teardown);
    // The caller's own abort wins over every bound: nothing is published for
    // work somebody asked to stop.
    if (signal.aborted) return harnessCanceledOutcome(run.teardown);
    if (stop === undefined && run.timedOut) stop = "timeout";
    const record = parser.state.resultRecord;
    if (
      stop === undefined && (
        record?.subtype === "error_max_budget_usd" ||
        (parser.state.totalCostUsd ?? 0) > request.maxCostUsd
      )
    ) stop = "max_cost";
    const quota = parser.state.quota;
    if (
      stop === undefined && quota !== undefined &&
      parser.state.terminal !== "success"
    ) {
      return claudeHarnessFault(
        "quota_exceeded",
        `The Claude Code provider reported exhausted quota or rate limit.${
          quotaResetDetail(quota.resetsAt)
        }`,
        429,
        false,
        parser.state.apiRetryEvents,
      );
    }
    if (
      stop === undefined && (
        run.code !== 0 || parser.state.malformed || parser.state.truncated ||
        parser.state.contradictory || !parser.state.initialized ||
        parser.state.terminalRecords !== 1 ||
        parser.state.terminal !== "success"
      )
    ) {
      return claudeHarnessFault(
        "CLAUDE_HARNESS_EXIT_NONZERO",
        claudeStreamFaultDetail(parser.state, [
          run.code !== 0 && `claude exited with code ${run.code}`,
        ]),
        502,
        false,
        parser.state.apiRetryEvents,
      );
    }
    let answer = claudeFinalText(parser.state);
    for (const secret of secrets) {
      if (secret.length >= 8) answer = answer.replaceAll(secret, "[redacted]");
    }
    const changed = await changedContextFault(context, CLAUDE_FREEFORM_NAMING);
    if (changed) return changed;
    let files: readonly FreeformFile[] = [];
    if (outDir !== undefined) {
      const collected = await collectFreeformFiles(outDir, assignment);
      if (isFreeformFileFault(collected)) return collected;
      files = redactFreeformFiles(collected, secrets);
    }
    return await freeformOutcome({
      assignment,
      publish: options.publishFor(assignment),
      signal,
      bytes: renderFreeformAnswer({
        answer,
        stop,
        turns: parser.state.assistantTurns,
        limits: request,
      }),
      answer,
      route: request.route,
      stop,
      limits: request,
      source: "claude-harness",
      extra: {
        claudeCodeVersion: parser.state.claudeCodeVersion ?? null,
        model: parser.state.model ?? null,
        telemetry: { total_cost_usd: parser.state.totalCostUsd },
      },
      files,
    });
  } finally {
    await designGateway?.close().catch(() => undefined);
    await rm(config.root, { recursive: true }).catch(() => undefined);
  }
}

function mcpServersOf(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const servers = config["mcpServers"];
  return servers !== null && typeof servers === "object" &&
      !Array.isArray(servers)
    ? servers as Record<string, unknown>
    : {};
}

export const CLAUDE_MODEL_KEY_VARIABLES: ModelKeyVariables = {
  anthropic: "ANTHROPIC_API_KEY",
};

function claudeCredentials(
  options: ClaudeHarnessOptions,
  configPath: string,
  assignment: JobAssignment,
  step: Pick<ClaudeLoginNeed, "timeLimitMs" | "signal">,
): Promise<HarnessCredentials> {
  const source = accountSourceDir(
    options.accountHomeFor,
    assignment,
    options.authSourceDir,
    "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
  );
  const credentials = harnessCredentials({
    assignment,
    readModelKey: options.readModelKey,
    variables: CLAUDE_MODEL_KEY_VARIABLES,
    prepareNative: async () =>
      prepareClaudeAuth(await source(), configPath, {
        ...step,
        renewer: options.loginRenewer,
        onRefused: options.onSignInExpired,
      }),
    nativeSecrets: async () =>
      claudeCredentialSecrets(join(await source(), CLAUDE_AUTH_ALLOWLIST[0])),
    unavailable: () =>
      harnessCredentialUnavailable(
        "CLAUDE",
        "Claude Code",
        "The Claude Code harness could not complete the bounded task",
      ),
    nativeUnavailableMessage: "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    nativeFailed: () =>
      claudeHarnessFault(
        "CLAUDE_HARNESS_INPUT_INVALID",
        "Claude native authentication preparation was unavailable.",
        500,
        false,
      ),
  });
  return credentials.then((result) =>
    !result.ok && step.signal.aborted
      ? { ok: false, outcome: provenCanceledOutcome() }
      : result
  );
}

export const CLAUDE_START_UNAVAILABLE_REASON =
  "Claude could not start on this machine. Run `claude --version` there to see why.";
const CLAUDE_START_OK_TTL_MS = 300_000;
const CLAUDE_START_FAIL_TTL_MS = 15_000;
const CLAUDE_START_WAIT_MS = 5_000;

export async function claudeStarts(
  options: ClaudeHarnessOptions,
): Promise<boolean> {
  let home: string | undefined;
  try {
    home = await mkdtemp(join(tmpdir(), "bakery-claude-start-"));
    const probe = await probeHarnessVersion(
      options.claudeExecutable ?? "claude",
      options.repository ?? home,
      { HOME: await prepareHarnessHome(home) },
      new AbortController().signal,
      CLAUDE_START_WAIT_MS,
    );
    return probe.version !== undefined;
  } catch {
    return false;
  } finally {
    if (home !== undefined) await rm(home, { recursive: true, force: true });
  }
}

function cachedClaudeStart(
  options: ClaudeHarnessOptions,
): () => Promise<boolean> {
  let last: { readonly ok: boolean; readonly at: number } | undefined;
  let pending: Promise<boolean> | undefined;
  return async () => {
    const now = Date.now();
    if (
      last !== undefined &&
      now - last.at <
        (last.ok ? CLAUDE_START_OK_TTL_MS : CLAUDE_START_FAIL_TTL_MS)
    ) {
      return last.ok;
    }
    pending ??= claudeStarts(options).then((ok) => {
      last = { ok, at: Date.now() };
      return ok;
    }).finally(() => {
      pending = undefined;
    });
    return await pending;
  };
}

async function claudeModelCheck(
  options: ClaudeHarnessOptions,
  starts: () => Promise<boolean>,
  loginHold: ClaudeLoginHold,
): Promise<WorkerInventoryCheck> {
  const available = await anyAccountHomeReady(
    options.accountHomes,
    options.authSourceDir,
    claudeAuthSourceAvailable,
  );
  const started = available ? await starts() : true;
  const reason = !available
    ? CLAUDE_AUTH_UNAVAILABLE_REASON
    : started
    ? await loginHold()
    : CLAUDE_START_UNAVAILABLE_REASON;
  return {
    checkId: CLAUDE_MODEL_CHECK_ID,
    checkVersion: CLAUDE_MODEL_CHECK_VERSION,
    status: reason === undefined ? "pass" : "fail",
    ...(reason === undefined ? {} : { reason }),
    observedAt: new Date().toISOString(),
  };
}

function callsModel(action: string): boolean {
  return action === COORDINATOR_TURN_ACTION ||
    workerActionCapabilities(action).includes("model");
}

/**
 * Opt-in real Claude Code executor. Unsupported actions remain delegated to
 * the wrapped deterministic/native executor.
 */
export function createClaudeHarnessExecutor(
  options: ClaudeHarnessOptions,
): WorkerExecutor {
  if (
    options.effort !== undefined &&
    !(CLAUDE_EFFORT_LEVELS as readonly string[]).includes(options.effort)
  ) {
    throw new Error(
      `CLAUDE_HARNESS_EFFORT_INVALID:${CLAUDE_EFFORT_LEVELS.join("|")}`,
    );
  }
  if (
    options.coordinatorEffort !== undefined &&
    !(CLAUDE_EFFORT_LEVELS as readonly string[]).includes(
      options.coordinatorEffort,
    )
  ) {
    throw new Error(
      `CLAUDE_COORDINATOR_EFFORT_INVALID:${CLAUDE_EFFORT_LEVELS.join("|")}`,
    );
  }
  const inner = options.inner;
  const harnessBusy = createHarnessBusyLatch(options.repository);
  const guard = harnessWorktreeGuard(options);
  const claudeStart = cachedClaudeStart(options);
  const loginHold = claudeLoginHold({
    accountHomes: options.accountHomes,
    authSourceDir: options.authSourceDir,
    timeLimitMs: Math.max(
      options.timeLimitMs ?? HARNESS_DEFAULT_TIME_LIMIT_MS,
      options.coordinatorTimeLimitMs ??
        CLAUDE_COORDINATOR_DEFAULT_TIME_LIMIT_MS,
    ),
    renewer: options.loginRenewer,
    onRefused: options.onSignInExpired,
  });
  return {
    supportedActions: [
      ...new Set([
        ...(inner?.supportedActions ?? CLAUDE_HARNESS_SUPPORTED_ACTIONS),
        HARNESS_REPAIR_ACTION,
        FREEFORM_ACTION,
        COORDINATOR_TURN_ACTION,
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
    async credentialRedactionSecrets(assignment) {
      if (callsModel(assignment.action)) {
        const metered = await meteredModelKey(
          assignment,
          options.readModelKey,
          CLAUDE_MODEL_KEY_VARIABLES,
        );
        if (metered !== null) return metered.secrets;
      }
      if (
        !isHarnessEditAction(assignment.action) &&
        assignment.action !== FREEFORM_ACTION &&
        !isRpiFreeformAction(assignment.action) &&
        assignment.action !== RPI_RESEARCH_ACTION
      ) {
        return await inner?.credentialRedactionSecrets?.(assignment) ?? [];
      }
      const source = await redactionSourceDir(
        options.accountHomeFor,
        assignment,
        options.authSourceDir,
      );
      await ensureClaudeLoginFresh(source, {
        timeLimitMs: options.timeLimitMs ?? FREEFORM_MAX_TIMEOUT_MS,
        signal: new AbortController().signal,
        renewer: options.loginRenewer,
      });
      return await claudeCredentialSecrets(
        join(source, CLAUDE_AUTH_ALLOWLIST[0]),
      );
    },
    async readinessChecks() {
      const delegated = await inner?.readinessChecks?.() ?? [];
      const checks = [
        ...delegated.filter((check) => check.checkId !== CLAUDE_MODEL_CHECK_ID),
        await claudeModelCheck(options, claudeStart, loginHold),
      ];
      return await harnessReadinessChecks(checks, guard, harnessBusy);
    },
    execute(assignment, signal, output, preparedSkills) {
      const attempt = { ...options, preparedSkills };
      if (assignment.action === COORDINATOR_TURN_ACTION) {
        if (!harnessBusy.acquire()) {
          return Promise.resolve(
            commonHarnessFault(
              "CLAUDE_COORDINATOR_BUSY",
              "The Claude Code harness is already running one bounded assignment; ask again later.",
              503,
              false,
              "The Claude Code coordinator could not complete the turn",
            ),
          );
        }
        return executeClaudeCoordinatorTurn(assignment, signal, options, output)
          .finally(harnessBusy.release);
      }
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
            executeClaudeFreeform(
              given,
              signal,
              output,
              attempt,
              workspace,
              workspace === undefined ? undefined : null,
            ),
        );
      }
      if (assignment.action === RPI_RESEARCH_ACTION) {
        // Research reads the shared repository, so it waits for and holds the
        // same latch an edit does: no edit runs in the tree while it reads.
        return harnessBusy.settled().then(() => {
          if (!harnessBusy.acquire()) {
            return Promise.resolve(
              claudeHarnessFault(
                "CLAUDE_HARNESS_BUSY",
                "The Claude Code harness is already running one bounded assignment against this repository; retry later.",
                503,
                true,
              ),
            );
          }
          return (async () =>
            await executeRpiResearch(assignment, {
              worktree: await options.repositoryFor(assignment),
              failurePrefix: "CLAUDE_HARNESS",
              webTools: FREEFORM_WEB_TOOLS,
              runFreeform: (derived, workspace) =>
                executeClaudeFreeform(
                  derived,
                  signal,
                  output,
                  attempt,
                  workspace,
                ),
            }))().finally(harnessBusy.release);
        });
      }
      if (isRpiFreeformAction(assignment.action)) {
        // A design or a plan is a bounded freeform session over a pinned artifact.
        // With a tool gateway, the design tool is a capability binding (#436):
        // the gateway opens first, and a design step whose session lists no
        // tool (no Paper connection bound to it) has no design tool.
        if (options.toolGateway === undefined) {
          return executeRpiFreeform(
            assignment,
            (derived) =>
              executeClaudeFreeform(derived, signal, output, attempt),
            {
              designToolAvailable: options.designToolAvailable,
              webTools: FREEFORM_WEB_TOOLS,
            },
          );
        }
        const openGateway = options.toolGateway;
        return (async () => {
          const gateway = await openGateway(assignment, signal).catch(() =>
            null
          );
          try {
            return await executeRpiFreeform(
              assignment,
              (derived) =>
                executeClaudeFreeform(
                  derived,
                  signal,
                  output,
                  attempt,
                  undefined,
                  gateway,
                ),
              {
                designToolAvailable: (gateway?.tools.length ?? 0) > 0,
                webTools: FREEFORM_WEB_TOOLS,
              },
            );
          } finally {
            await gateway?.close();
          }
        })();
      }
      if (!isHarnessEditAction(assignment.action)) {
        if (!inner) {
          return Promise.resolve(
            claudeHarnessFault(
              "CLAUDE_HARNESS_ACTION_UNSUPPORTED",
              `The Claude Code harness supports only ${CLAUDE_ACTION} and ${HARNESS_REPAIR_ACTION}.`,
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
            claudeHarnessFault(
              "CLAUDE_HARNESS_BUSY",
              "The Claude Code harness is already running one bounded assignment against this repository; retry later.",
              503,
              true,
            ),
          );
        }
        return withHarnessRestore(
          (restore) =>
            executeClaudeHarness(assignment, signal, output, attempt, restore),
          guard?.stateDir,
          {
            jobId: assignment.jobId,
            fence: assignment.fence,
            stepScope: harnessStepScope(assignment),
          },
        ).finally(harnessBusy.release);
      });
    },
  };
}
