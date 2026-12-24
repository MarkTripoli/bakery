import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  isNotFound,
  isPermissionDenied,
  type SpawnedChild,
} from "@bakery/config/process";
import {
  CHECK_EVIDENCE_SCHEMA,
  CHECK_OBSERVATION_MAX_ITEMS,
  CHECK_REVISION_PATTERN,
  type CheckReason,
  type CheckResult,
  deriveCheckVerdict,
  effectivePolicyDigest,
} from "../../../packages/contracts/src/check-evidence.ts";
import { workerActionOutputSchema } from "../../../packages/contracts/src/contracts.ts";
import {
  RepositoryExecutionContextSchema,
  type RepositoryVersionedProfileConfig,
} from "../../../packages/contracts/src/repository-inspection.ts";
import type {
  PinnedRepositoryRules,
  RepositoryRuleKey,
} from "../../../packages/contracts/src/repository-rules.ts";
import { canonicalJson } from "../../../packages/contracts/src/workflow-compiler/canonical.ts";
import {
  addStandaloneCheckout,
  ATTEMPT_WORKTREE_LIMITS,
  type AttemptLayout,
  type AttemptScope,
  prepareAttemptRoot,
  removeAttempt,
  sweepAttempts,
} from "./attempt-worktree.ts";
import {
  type ArtifactRef,
  type AttemptContextSlice,
  type AttemptProof,
  attemptProofOf,
} from "./client.ts";
import {
  type ContextSeeding,
  describeSeedingFault,
  fetcherForAttempt,
  seedContext,
  servedBytes,
} from "./context-seed.ts";
import type { ContextDocument } from "./context-document.ts";
import { contextChangeDetail } from "./harness-context.ts";
import {
  CHECK_HOSTS_INVALID_CODE,
  extractBlockedHosts,
  readCheckHosts,
} from "./check-hosts.ts";
import {
  abortableDelay,
  CHECK_INSTALL_ENVIRONMENT,
  CHECK_INSTALL_RETRY,
  type InstallRetry,
  installBackoffMs,
  findNetworkFetchFailure,
  isDependencyInstall,
} from "./check-install-retry.ts";
import {
  affectedTestsReport,
  integrationArgv,
  integrationDatabaseCreatedNotice,
  integrationDatabaseRemovedNotice,
  integrationTestsNotRunNotice,
  integrationTestsReport,
  laneOwnsIntegration,
  planAffectedTests,
  planIntegrationTests,
} from "./check-affected-tests.ts";
import type { IntegrationDatabaseProvider } from "./integration-database.ts";
import {
  type BaseTestRunRecord,
  baseTestRunPreamble,
  baseTestRunReport,
  planBaseSource,
  putBaseSource,
  putHeadSource,
} from "./check-base-run.ts";
import {
  changedPaths,
  changedTestLane,
  changedTestsReport,
  changedTestsSkippedNotice,
  changedTestsUnavailableNotice,
  selectChangedTests,
  withChangedTests,
} from "./check-changed-tests.ts";
import {
  changesVisibleUi,
  stillsDirectoryOf,
  stillViewportsOf,
} from "./browser-stills.ts";
import {
  browserSpecsLaneFailedNotice,
  browserSpecsNotRunNotice,
  browserSpecsOverLimitNotice,
  type BrowserSpecRunner,
  browserSpecStatusReport,
  browserSpecVerdicts,
  planBrowserSpecs,
} from "./check-browser-specs.ts";
import {
  type CheckLaunch,
  type CheckNetwork,
  type CheckNetworkSession,
  CheckNetworkUnavailableError,
  prepareCheckCache,
} from "./check-network.ts";
import {
  formatFilesReport,
  formatListArgv,
  listedFormatFiles,
} from "./check-format-files.ts";
import {
  linkPackageManagerShims,
  pathWithToolBin,
} from "./check-package-manager.ts";
import {
  checkoutScriptPresence,
  isGonePnpmScript,
} from "./check-script-presence.ts";
import {
  CHECK_SETUP_FAILURE_CODE,
  findSetupFailure,
} from "./check-setup-failure.ts";
import {
  enforceWorkerFixedPolicy,
  type ExecutionOutcome,
  NativeExecutorError,
  type WorkerExecutor,
} from "./executor.ts";
import {
  harnessCanceledOutcome,
  harnessFault,
  type HarnessGroupTeardown,
  HarnessKillTracker,
  harnessTeardownFault,
  killHarnessProcessGroup,
  pumpHarnessOutput,
  sha256Hex,
  spawnHarnessProcess,
  type BaseBundleReader,
  baseSupplierFor,
  supplyMissingCommit,
} from "./harness-common.ts";
import type { GroupSignal } from "./process-group.ts";
import type { NativeOutputChannel, NativeOutputSink } from "./native-output.ts";
import {
  provenCanceledOutcome,
  type PublishArtifact,
  publishFailureOutcome,
} from "./task-brief.ts";
import type { JobAssignment, JsonValue } from "./types.ts";

const CHECK_ACTION = "quality.check";
/** Where the runner keeps its attempt roots and how it names an unsafe one. */
const CHECK_ATTEMPT_SCOPE: AttemptScope = Object.freeze({
  directory: "checks",
  unsafeRootCode: "CHECK_ATTEMPT_ROOT_UNSAFE",
});
const CHECK_FAULT_TITLE = "The check executor could not run the checks";

export function setupFailureOutcome(failure: string): ExecutionOutcome {
  return harnessFault(
    CHECK_SETUP_FAILURE_CODE,
    `The check worktree failed during environment setup (${failure}), not in the code under test. Another attempt can run.`,
    503,
    true,
    CHECK_FAULT_TITLE,
  );
}

function setupFailureOf(run: CommandRun): string | undefined {
  if (
    run.kind !== "finished" || run.breach !== null || run.signal !== null ||
    run.code === 0
  ) return undefined;
  const decoder = new TextDecoder();
  const decoded = [run.stdout, run.stderr].map((tail) =>
    decoder.decode(tail.bytes())
  ).join("\n");
  return findSetupFailure(decoded);
}
/**
 * What a check attempt's context index says the step is for.
 *
 * A check runs the repository's fixed policy argv; it produces no artifact and
 * decides nothing beyond pass or fail. The goal states that plainly rather than
 * leaving an empty string, which would read as "no purpose declared" instead of
 * "run the pinned checks".
 */
const CHECK_CONTEXT_GOAL =
  "Run the repository's pinned quality checks against the candidate commit.";
/** Stable key for the step this attempt's context index describes. */
const CHECK_CONTEXT_STEP_KEY = "quality.check";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_DURATION_MS = 86_400_000;
const REDACTION_MARKER = "[REDACTED]";

/** Environment variable that names the one pinned rule binding the command. */
export const CHECK_RULE_KEY_ENV = "BAKERY_CHECK_RULE_KEY";
/** Environment variable holding the canonical JSON options of that pinned rule. */
export const CHECK_RULE_OPTIONS_ENV = "BAKERY_CHECK_RULE_OPTIONS";

/**
 * Text-search tools that cannot honestly check a language-aware rule. A magic
 * value rule bound to one of these is `unsupported_checker`, never a pass.
 */
export const CHECK_UNSUPPORTED_EXECUTABLES: readonly string[] = Object.freeze([
  "grep",
  "egrep",
  "fgrep",
  "ggrep",
  "rg",
  "ag",
  "ack",
  "sed",
  "gsed",
  "awk",
  "gawk",
  "mawk",
  "nawk",
]);

/** Code-owned ceilings; assignment data cannot enlarge them. */
export const CHECK_RUNNER_LIMITS = Object.freeze({
  /** Combined stdout and stderr one command may write before it is cut off. */
  outputBytes: 4 * 1024 * 1024,
  /** Most bytes of each stream kept (the tail) in the evidence artifact. */
  evidenceStreamBytes: 128 * 1024,
  /** Deadline of each git call that prepares or removes the worktree. */
  gitMs: ATTEMPT_WORKTREE_LIMITS.gitMs,
  /** Deadline of the worktree checkout itself, which can be large. */
  checkoutMs: ATTEMPT_WORKTREE_LIMITS.checkoutMs,
  /** Budget of a whole attempt: checkout, tool probes and every command. */
  attemptMs: 4 * 60 * 60 * 1000,
  /** Deadline of the tool-resolution probe. */
  probeMs: 5_000,
  /** How long to wait for output pumps after the process group was cut. */
  pumpDrainMs: 2_000,
});
export type CheckRunnerLimits = {
  -readonly [K in keyof typeof CHECK_RUNNER_LIMITS]: number;
};

export type CheckExecutorOptions = {
  /** The operator repository that holds the candidate commit (the harness repository). */
  readonly repository: string;
  /** Private worker state root; attempt roots live in its `checks` subdirectory. */
  readonly stateDir: string;
  /** Publishes artifacts for one assignment through the worker byte boundary. */
  readonly publishFor: (assignment: JobAssignment) => PublishArtifact;
  readonly readBaseBundle?: BaseBundleReader;
  /** Wall-clock deadline of each command, in milliseconds. */
  readonly commandTimeLimitMs: number;
  /** Values that must never reach the captured evidence (configured secrets). */
  readonly redactionSecrets?: readonly string[];
  /**
   * Credential and state files of the worker. The attempt root must sit
   * outside and beside none of them and no child environment value may name one.
   */
  readonly credentialPaths?: readonly string[];
  /** Test seam: overrides of the code-owned limits. */
  readonly limits?: Partial<CheckRunnerLimits>;
  readonly groupKillExecutable?: string;
  /**
   * Reads the attempt's pinned inputs, when the caller has a worker client.
   *
   * Injected rather than imported so a check executor without one still runs:
   * a check whose assignment pins no inputs needs no bytes, and demanding a
   * client to run an argv would make every existing caller construct one.
   */
  readonly readAttemptContext?: (
    attemptId: string,
    proof: AttemptProof,
  ) => Promise<AttemptContextSlice>;
  readonly killGroup?: (pid: number, signal: GroupSignal) => void;
  readonly checkNetwork?: CheckNetwork;
  readonly installRetry?: InstallRetry;
  readonly nodePath?: string;
  readonly browserSpecs?: BrowserSpecRunner;
  readonly integrationDatabase?: IntegrationDatabaseProvider | null;
  readonly integrationCommand?: readonly string[];
};

type FixedPolicy = NonNullable<
  Extract<RepositoryVersionedProfileConfig, { schemaVersion: 2 }>["fixedPolicy"]
>;

/** One selected check after it was matched to the pinned policy and rules. */
export type PlannedCheck = {
  readonly checkId: string;
  /** Argv taken from the fixed policy; null when the policy has no such command. */
  readonly argv: readonly string[] | null;
  /** The one enabled pinned rule that binds this command, or null. */
  readonly ruleKey: RepositoryRuleKey | null;
  /** Canonical JSON of that rule's options, or null. */
  readonly ruleOptions: string | null;
  /** Reason the command must not run at all, or null when it may run. */
  readonly unavailable: CheckReason | null;
};

/** What the report says about one check, wire shape of `CheckObservation`. */
export type CheckObservation = {
  readonly checkRunId: string;
  readonly checkId: string;
  readonly kind: "command";
  readonly ruleKey: RepositoryRuleKey | null;
  readonly result: CheckResult;
  readonly reason: CheckReason;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly outputDigest: string;
  readonly evidence: ArtifactRef;
  readonly blockedHosts?: readonly string[];
  readonly baseExitCode?: number | null;
};

/** Artifact name for one check of one attempt; unique per job, fence and check. */
export function checkArtifactName(
  jobId: string,
  fence: string | number,
  checkId: string,
): string {
  return `check-${jobId}-${fence}-${checkId}.json`;
}

function executableBasename(argv0: string): string {
  const slash = argv0.lastIndexOf("/");
  return slash < 0 ? argv0 : argv0.slice(slash + 1);
}

/**
 * Matches every selected check to the pinned fixed policy and rules. Argv comes
 * from the policy only. A rule binds a command when it is enabled and its
 * `checkBinding` names the command: exactly one binding passes the rule key and
 * options to the command, more than one is ambiguous and a text-search tool
 * cannot check a language-aware rule. Nothing here starts a process.
 */
export function planChecks(
  policy: FixedPolicy,
  rules: PinnedRepositoryRules | undefined,
  checkIds: readonly string[],
): PlannedCheck[] {
  const commands = new Map(
    policy.commands.map((command) => [command.id, command.argv]),
  );
  return checkIds.map((checkId): PlannedCheck => {
    const argv = commands.get(checkId) ?? null;
    if (argv === null) {
      return {
        checkId,
        argv,
        ruleKey: null,
        ruleOptions: null,
        unavailable: "policy_missing",
      };
    }
    const bound = (rules?.entries ?? []).filter((entry) =>
      entry.enabled && "checkBinding" in entry.options &&
      entry.options.checkBinding === checkId
    );
    if (bound.length > 1) {
      return {
        checkId,
        argv,
        ruleKey: null,
        ruleOptions: null,
        unavailable: "rule_binding_ambiguous",
      };
    }
    const rule = bound[0];
    if (rule === undefined) {
      return {
        checkId,
        argv,
        ruleKey: null,
        ruleOptions: null,
        unavailable: null,
      };
    }
    return {
      checkId,
      argv,
      ruleKey: rule.ruleKey,
      ruleOptions: canonicalJson(rule.options),
      unavailable: CHECK_UNSUPPORTED_EXECUTABLES.includes(
          executableBasename(argv[0]!),
        )
        ? "unsupported_checker"
        : null,
    };
  });
}

function checkFault(
  code: string,
  detail: string,
  status = 422,
): ExecutionOutcome {
  return harnessFault(code, detail, status, false, CHECK_FAULT_TITLE);
}

function networkFetchFailure(
  run: CommandRun,
  allowed: readonly string[],
): string | undefined {
  if (
    run.kind !== "finished" || run.breach !== null || run.signal !== null ||
    run.code === 0
  ) return undefined;
  const decoder = new TextDecoder();
  const decoded = [run.stdout, run.stderr].map((tail) =>
    decoder.decode(tail.bytes())
  ).join("\n");
  return extractBlockedHosts(decoded, allowed).length > 0
    ? undefined
    : findNetworkFetchFailure(decoded);
}

async function markInstallRetry(
  output: NativeOutputSink | undefined,
  attempt: number,
  attempts: number,
  failure: string,
): Promise<void> {
  await output?.write(
    "stderr",
    new TextEncoder().encode(
      `\n[bakery] dependency install attempt ${attempt} of ${attempts}, after a network error: ${failure}\n`,
    ),
  );
}

async function markStartRetry(
  output: NativeOutputSink | undefined,
  what: string,
): Promise<void> {
  await output?.write(
    "stderr",
    new TextEncoder().encode(
      `\n[bakery] ${what}, trying once more\n`,
    ),
  );
}

function installNetworkFault(
  checkId: string,
  tries: number,
  failure: string,
): ExecutionOutcome {
  return harnessFault(
    "CHECK_DEPENDENCY_FETCH_FAILED",
    `The ${checkId} check could not download dependencies after ${tries} tries because of a network error (${failure}). Nothing is wrong with the code; another attempt can run.`,
    503,
    true,
    CHECK_FAULT_TITLE,
  );
}

function safeSegment(value: string | undefined): value is string {
  return value !== undefined && value !== "." && value !== ".." &&
    SAFE_SEGMENT.test(value);
}

/** The last bytes of a stream, bounded; the head is dropped as new bytes arrive. */
export class TailBuffer {
  #chunks: Uint8Array[] = [];
  #size = 0;
  #truncated = false;

  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }

  push(chunk: Uint8Array): void {
    this.#chunks.push(chunk);
    this.#size += chunk.byteLength;
    while (
      this.#chunks.length > 1 &&
      this.#size - this.#chunks[0]!.byteLength >= this.limit
    ) {
      this.#size -= this.#chunks.shift()!.byteLength;
      this.#truncated = true;
    }
  }

  get truncated(): boolean {
    return this.#truncated || this.#size > this.limit;
  }

  bytes(): Uint8Array {
    const merged = new Uint8Array(this.#size);
    let offset = 0;
    for (const chunk of this.#chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged.byteLength > this.limit
      ? merged.subarray(merged.byteLength - this.limit)
      : merged;
  }
}

export type CommandRun =
  | { readonly kind: "not_started" }
  | {
    readonly kind: "aborted";
    readonly teardown: HarnessGroupTeardown | "not-needed";
  }
  | {
    readonly kind: "finished";
    readonly code: number;
    readonly signal: string | null;
    readonly breach: "deadline" | "output_limit" | null;
    readonly durationMs: number;
    readonly stdout: TailBuffer;
    readonly stderr: TailBuffer;
    /** Whether the group cut after the leader exited was confirmed empty. */
    readonly teardown: HarnessGroupTeardown;
  };

type CommandOptions = {
  readonly argv: readonly string[];
  readonly preamble?: string;
  readonly cwd: string;
  readonly environment: { readonly HOME: string } & Record<string, string>;
  readonly deadlineMs: number;
  readonly outputLimitBytes: number;
  readonly tailBytes: number;
  readonly drainMs: number;
  readonly signal: AbortSignal;
  readonly output?: NativeOutputSink;
  readonly groupKillExecutable?: string;
  /** Test seam: forwarded to the teardown so a refusal can be injected. */
  readonly killGroup?: (pid: number, signal: GroupSignal) => void;
  readonly launch?: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => CheckLaunch;
};

/** Resolves when `work` settles or after `milliseconds`, whichever is first. */
async function settleWithin(
  work: Promise<unknown>,
  milliseconds: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, milliseconds);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * Runs one argv in its own process group under a deadline and an output cap.
 * The result is the process status and limit breaches only. After the leader
 * exits the whole group is cut, so a background process cannot hold the pipes
 * open, outlive the check or write into the worktree being removed.
 */
async function runCommand(options: CommandOptions): Promise<CommandRun> {
  const startedAt = performance.now();
  let child: SpawnedChild;
  try {
    const launched = options.launch?.(options.argv, options.environment);
    const executable = launched?.executable ?? options.argv[0]!;
    if (executable.startsWith("/")) await stat(executable);
    child = await spawnHarnessProcess({
      executable,
      args: launched?.args ?? options.argv.slice(1),
      cwd: options.cwd,
      environment: options.environment,
    });
  } catch (error) {
    if (isNotFound(error) || isPermissionDenied(error)) {
      return { kind: "not_started" };
    }
    throw error;
  }
  // The checked command never reads input.
  await child.stdin.close().catch(() => undefined);

  const kills = new HarnessKillTracker();
  void child.status.then(() => kills.markExited(), () => undefined);
  let teardown: Promise<HarnessGroupTeardown> | undefined;
  let breach: "deadline" | "output_limit" | null = null;
  const terminate = () => {
    kills.markKilled();
    teardown ??= killHarnessProcessGroup(
      child,
      options.groupKillExecutable,
      options.killGroup,
    );
  };
  const timer = setTimeout(() => {
    breach ??= "deadline";
    terminate();
  }, options.deadlineMs);
  options.signal.addEventListener("abort", terminate, { once: true });
  if (options.signal.aborted) terminate();

  const stdout = new TailBuffer(options.tailBytes);
  const stderr = new TailBuffer(options.tailBytes);
  let total = 0;
  const onChunk = (channel: NativeOutputChannel, chunk: Uint8Array) => {
    (channel === "stdout" ? stdout : stderr).push(chunk);
    total += chunk.byteLength;
    if (total > options.outputLimitBytes && breach === null) {
      breach = "output_limit";
      terminate();
    }
  };
  if (options.preamble !== undefined) {
    const lead = new TextEncoder().encode(options.preamble);
    stdout.push(lead);
    await options.output?.write("stdout", lead);
  }
  const pumps = Promise.allSettled([
    pumpHarnessOutput(
      child.stdout,
      "stdout",
      options.output,
      kills.cutLiveLeader,
      onChunk,
    ),
    pumpHarnessOutput(
      child.stderr,
      "stderr",
      options.output,
      kills.cutLiveLeader,
      onChunk,
    ),
  ]);
  try {
    const status = await child.status;
    clearTimeout(timer);
    // The leader is gone: cut whatever it left behind so the pipes close.
    terminate();
    await settleWithin(pumps, options.drainMs);
    const closed = await teardown!;
    if (options.signal.aborted) return { kind: "aborted", teardown: closed };
    return {
      kind: "finished",
      code: status.code,
      signal: status.signal,
      breach,
      durationMs: Math.max(
        0,
        Math.min(MAX_DURATION_MS, Math.round(performance.now() - startedAt)),
      ),
      stdout,
      stderr,
      teardown: closed,
    };
  } catch (error) {
    clearTimeout(timer);
    terminate();
    await teardown;
    await child.status.catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", terminate);
  }
}

const TEMP_UNUSABLE_EXIT_CODE = 73;

const PREFLIGHT_SCRIPT = [
  'case "$1" in',
  '  */*) [ -f "$1" ] && [ -x "$1" ] || exit 1 ;;',
  '  *) found=$(command -v "$1") && [ "${found#/}" != "$found" ] || exit 1 ;;',
  "esac",
  'probe=$(/usr/bin/mktemp -d "$TMPDIR/bakery-probe.XXXXXX") &&',
  '  : > "$probe/file" &&',
  '  /bin/rm -rf "$probe" ||',
  `  exit ${TEMP_UNUSABLE_EXIT_CODE}`,
].join("\n");

type Preflight =
  | "ready"
  | "tool_missing"
  | "temp_unusable"
  | { readonly teardown: HarnessGroupTeardown | "not-needed" };

async function preflightCommand(
  argv0: string,
  command: Omit<CommandOptions, "argv" | "outputLimitBytes" | "tailBytes">,
  limits: CheckRunnerLimits,
): Promise<Preflight> {
  if (argv0.startsWith("-")) return "tool_missing";
  const probe = await runCommand({
    ...command,
    argv: ["/bin/sh", "-c", PREFLIGHT_SCRIPT, "sh", argv0],
    deadlineMs: limits.probeMs,
    outputLimitBytes: 4_096,
    tailBytes: 1,
    output: undefined,
  });
  if (probe.kind === "aborted") return { teardown: probe.teardown };
  if (
    probe.kind !== "finished" || probe.signal !== null || probe.breach !== null
  ) return "tool_missing";
  if (probe.code === 0) return "ready";
  return probe.code === TEMP_UNUSABLE_EXIT_CODE
    ? "temp_unusable"
    : "tool_missing";
}

function redactText(text: string, secrets: readonly string[]): string {
  const needles = new Set<string>();
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    needles.add(secret);
    const json = JSON.stringify(secret).slice(1, -1);
    if (json.length > 0) needles.add(json);
  }
  let redacted = text;
  for (
    const needle of [...needles].sort((a, b) => b.length - a.length)
  ) redacted = redacted.replaceAll(needle, REDACTION_MARKER);
  return redacted;
}

/** JSON the media sniffer cannot read as markup: `<`, `>`, `&` and DEL are escaped. */
function evidenceJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u007f]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export type Observed = {
  readonly result: CheckResult;
  readonly reason: CheckReason;
  readonly exitCode: number | null;
  readonly signalName: string | null;
  readonly durationMs: number;
  readonly stdout: TailBuffer | null;
  readonly stderr: TailBuffer | null;
  readonly blockedHosts?: readonly string[];
  readonly baseExitCode?: number | null;
};

function notRun(reason: CheckReason): Observed {
  return {
    result: "unavailable",
    reason,
    exitCode: null,
    signalName: null,
    durationMs: 0,
    stdout: null,
    stderr: null,
  };
}

/** Maps process facts to a result. Output text is not an input. */
function observedFrom(
  run: Extract<CommandRun, { kind: "finished" }>,
): Observed {
  const base = {
    signalName: run.signal,
    durationMs: run.durationMs,
    stdout: run.stdout,
    stderr: run.stderr,
  };
  if (run.breach !== null) {
    return { ...base, result: "failed", reason: run.breach, exitCode: null };
  }
  if (run.signal !== null) {
    return { ...base, result: "failed", reason: "signal", exitCode: null };
  }
  if (run.code === 0) {
    return { ...base, result: "passed", reason: "verified", exitCode: 0 };
  }
  return {
    ...base,
    result: "failed",
    reason: "exit_nonzero",
    exitCode: run.code >= 1 && run.code <= 255 ? run.code : null,
  };
}

export function observedWithSetup(
  run: Extract<CommandRun, { kind: "finished" }>,
  allowed: readonly string[],
): Observed {
  const observed = observedFrom(run);
  if (setupFailureOf(run) === undefined) {
    return withBlockedHosts(observed, allowed);
  }
  return {
    ...observed,
    result: "unavailable",
    reason: "setup_failed",
    exitCode: null,
  };
}

export function reportedOutcome(
  { result, reason, exitCode, durationMs }: Observed,
): Pick<
  CheckObservation,
  "result" | "reason" | "exitCode" | "durationMs"
> {
  return {
    result,
    reason,
    exitCode,
    durationMs: result === "unavailable" ? 0 : durationMs,
  };
}

function withBlockedHosts(
  observed: Observed,
  allowed: readonly string[],
): Observed {
  if (observed.result !== "failed" || observed.reason !== "exit_nonzero") {
    return observed;
  }
  const decoded = [observed.stdout, observed.stderr].map((tail) =>
    tail === null ? "" : new TextDecoder().decode(tail.bytes())
  ).join("\n");
  const blockedHosts = extractBlockedHosts(decoded, allowed);
  return blockedHosts.length === 0
    ? observed
    : { ...observed, reason: "blocked_host", blockedHosts };
}

type InputCheck = {
  readonly revision: string;
  readonly checks: readonly string[];
};

function readCheckInput(
  input: Record<string, unknown> | null,
): InputCheck | ExecutionOutcome {
  const revision = input?.revision;
  if (typeof revision !== "string" || !CHECK_REVISION_PATTERN.test(revision)) {
    return checkFault(
      "CHECK_REVISION_INVALID",
      "quality.check needs a full 40-character lowercase commit SHA; no process started.",
    );
  }
  const checks = input?.checks;
  if (
    !Array.isArray(checks) || checks.length === 0 ||
    checks.length > CHECK_OBSERVATION_MAX_ITEMS ||
    checks.some((check) => typeof check !== "string") ||
    new Set(checks).size !== checks.length
  ) {
    return checkFault(
      "CHECK_INPUT_INVALID",
      "quality.check needs between one and 32 distinct check ids; no process started.",
    );
  }
  return { revision, checks: checks as string[] };
}

async function executeCheck(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: CheckExecutorOptions,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const input = assignment.input !== null &&
      typeof assignment.input === "object" && !Array.isArray(assignment.input)
    ? assignment.input as Record<string, unknown>
    : null;
  const profile = RepositoryExecutionContextSchema.safeParse(
    input?.repositoryProfile,
  );
  const policy = profile.success && profile.data.config.schemaVersion === 2
    ? profile.data.config.fixedPolicy
    : undefined;
  if (
    !profile.success || policy === undefined ||
    profile.data.baseSha === null ||
    profile.data.fixedPolicyDigest === undefined ||
    profile.data.trustedCheckerConfigDigest === undefined
  ) {
    return checkFault(
      "CHECK_POLICY_MISSING",
      "quality.check runs only the argv of a fixed repository policy; the job carries no repository profile with one. No process started.",
    );
  }
  const parsed = readCheckInput(input);
  if ("status" in parsed) return parsed;
  const { revision, checks } = parsed;
  const hostsRead = readCheckHosts(input?.checkHosts);
  if (!hostsRead.ok) {
    return checkFault(CHECK_HOSTS_INVALID_CODE, hostsRead.detail);
  }
  const hosts = hostsRead.hosts;
  if (hosts.length > 0 && options.checkNetwork === undefined) {
    return checkFault(
      "CHECK_NETWORK_UNAVAILABLE",
      "The job lists hosts the checks may reach but this worker has no check boundary to enforce them; no process started.",
      500,
    );
  }
  if (!safeSegment(assignment.attemptId)) {
    return checkFault(
      "CHECK_INPUT_INVALID",
      "quality.check needs a safe attempt identifier; no process started.",
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const limits: CheckRunnerLimits = {
    ...CHECK_RUNNER_LIMITS,
    ...options.limits,
  };
  // The attempt budget starts before the checkout and is shared by everything.
  const startedAt = performance.now();
  const remainingMs = () => limits.attemptMs - (performance.now() - startedAt);
  const plan = planChecks(policy, profile.data.repositoryRules, checks);
  const secrets = [assignment.leaseToken, ...(options.redactionSecrets ?? [])];
  const publish = options.publishFor(assignment);
  const baseSha = profile.data.baseSha;
  const credentialPaths = options.credentialPaths ?? [];

  let layout: AttemptLayout;
  try {
    layout = await prepareAttemptRoot(
      options,
      CHECK_ATTEMPT_SCOPE,
      assignment.attemptId,
    );
  } catch (error) {
    if (
      error instanceof NativeExecutorError &&
      error.message === "CHECK_ATTEMPT_ROOT_UNSAFE"
    ) {
      return checkFault(
        "CHECK_ATTEMPT_ROOT_UNSAFE",
        "The attempt root would sit beside or under a worker credential file; no process started.",
        500,
      );
    }
    if (signal.aborted) return provenCanceledOutcome();
    return setupFailureOutcome(
      error instanceof Error ? error.message : String(error),
    );
  }
  // Before the worktree and before any process: a step that starts with some of
  // its inputs cannot tell which ones are missing, so seeding either completes
  // or the attempt is refused. This runs on the assignment's pins, not on a
  // re-read of the repository.
  let pinned: ContextDocument | undefined;
  if ((assignment.contextInputs ?? []).length > 0) {
    if (options.readAttemptContext === undefined) {
      return checkFault(
        "CHECK_CONTEXT_READER_MISSING",
        "The assignment pins context inputs but this executor has no reader for them; no process started.",
        500,
      );
    }
    const proof = attemptProofOf(assignment);
    if (proof === null) {
      return checkFault(
        "CHECK_CONTEXT_READER_MISSING",
        "The assignment pins context inputs but carries no lease proof to read them with; no process started.",
        500,
      );
    }
    let seeding: ContextSeeding;
    try {
      const read = options.readAttemptContext;
      const slice = await read(assignment.attemptId, proof);
      const fetch = await fetcherForAttempt(() =>
        Promise.resolve(servedBytes(slice))
      );
      seeding = await seedContext(
        {
          // The assignment names a job and an attempt, never a run: a worker
          // is not told which run it is serving, so the job id is the most
          // specific identifier it holds. The index is for the step's own use,
          // and the job id is what an operator traces it back through.
          runId: assignment.jobId,
          stepKey: CHECK_CONTEXT_STEP_KEY,
          goal: CHECK_CONTEXT_GOAL,
          outputs: [],
          facts: slice.facts?.facts ?? [],
          factsOmitted: slice.facts?.omitted ?? 0,
          seatMemory: slice.seatMemory ?? null,
          contextDir: layout.context,
          outputDir: layout.home,
        },
        assignment.contextInputs,
        fetch,
      );
    } catch (error) {
      // The reader throwing is the host talking, not the run: the route could
      // not be read at all, so nothing was materialized and nothing is claimed
      // about the pins.
      return checkFault(
        "CHECK_CONTEXT_UNREADABLE",
        `The attempt's pinned inputs could not be read: ${
          error instanceof Error ? error.message : String(error)
        }`,
        503,
      );
    }
    if (!seeding.ok) {
      return checkFault(
        "CHECK_CONTEXT_UNMATERIALIZABLE",
        seeding.faults.map(describeSeedingFault).join("; "),
      );
    }
    pinned = seeding.document;
  }
  let worktreeAdded = false;
  try {
    await supplyMissingCommit(
      options.repository,
      revision,
      baseSupplierFor(options.readBaseBundle, assignment),
    );
    const worktree = await addStandaloneCheckout(
      options,
      layout,
      revision,
      signal,
    );
    worktreeAdded = worktree.added;
    if (worktree.state === "aborted") return provenCanceledOutcome();
    if (worktree.state === "unavailable") {
      return harnessFault(
        "CHECK_REVISION_UNAVAILABLE",
        "This machine does not have the commit to check; no process started. Another attempt can run on a machine that has it.",
        409,
        true,
        CHECK_FAULT_TITLE,
      );
    }
    const cache = await prepareCheckCache(options.stateDir, {
      repositoryId: profile.data.repositoryId,
      revision,
      baseSha,
    });
    const shimDirectory = join(layout.root, "bin");
    const nodePath = options.nodePath ?? process.execPath;
    const toolPath = pathWithToolBin(
      await linkPackageManagerShims(shimDirectory, nodePath),
      process.env.PATH,
    );
    const environment = {
      HOME: layout.home,
      TMPDIR: layout.tmp,
      ...(toolPath === undefined ? {} : { PATH: toolPath }),
      ...cache.environment,
      ...CHECK_INSTALL_ENVIRONMENT,
    };
    if (
      Object.values(environment).some((value) =>
        credentialPaths.some((path) => value.includes(path))
      )
    ) {
      return checkFault(
        "CHECK_ATTEMPT_ROOT_UNSAFE",
        "A child environment value would name a worker credential file; no process started.",
        500,
      );
    }

    const scriptPresence = await checkoutScriptPresence(layout.worktree);
    const observations: CheckObservation[] = [];
    let browserSpecsHandled = false;
    let affectedCommandHandled = false;
    let integrationHandled = false;
    const affectedCommandId = profile.data.config.workflow
      .affectedTestsCommandId;
    const stillViewports = stillViewportsOf(
      profile.data.config.workflow.stills,
    );
    const affectedCommandArgv = affectedCommandId === undefined
      ? null
      : policy.commands.find((command) => command.id === affectedCommandId)
        ?.argv ?? null;
    for (const planned of plan) {
      if (signal.aborted) return provenCanceledOutcome();
      let observed: Observed;
      if (planned.unavailable !== null) {
        observed = notRun(planned.unavailable);
      } else if (remainingMs() <= 0) {
        // The attempt budget is spent: nothing more may start.
        observed = notRun("skipped");
      } else if (
        await isGonePnpmScript(planned.argv!, scriptPresence)
      ) {
        observed = notRun("command_missing");
      } else if (
        affectedCommandId !== undefined && affectedCommandArgv === null &&
        await changedTestLane(
            planned.checkId,
            planned.argv!,
            layout.worktree,
          ) !==
          undefined
      ) {
        observed = notRun("command_missing");
      } else {
        const argv = planned.argv!;
        const lane = await changedTestLane(
          planned.checkId,
          argv,
          layout.worktree,
        );
        const changed = lane === undefined ? null : await changedPaths(
          layout.worktree,
          baseSha,
          revision,
          limits.gitMs,
          signal,
        );
        if (changed === "aborted") return provenCanceledOutcome();
        const selection = lane === undefined || changed === null ||
            changed === "unavailable"
          ? null
          : selectChangedTests(changed, lane);
        const affected = lane === undefined || changed === null ||
            typeof changed !== "object" || affectedCommandHandled
          ? null
          : await planAffectedTests({
            worktree: layout.worktree,
            lane,
            changed,
            configuredArgv: affectedCommandArgv,
            gitMs: limits.gitMs,
            signal,
          });
        if (affected === "aborted") return provenCanceledOutcome();
        const affectedCommand = affected?.kind === "command"
          ? affected.argv
          : null;
        if (affectedCommand !== null) affectedCommandHandled = true;
        const runFiles = affectedCommand !== null ? [] : [
          ...new Set([
            ...(selection?.run ?? []),
            ...(affected?.kind === "tests" ? affected.files : []),
          ]),
        ].sort();
        const extraArgv = runFiles.length > 0
          ? withChangedTests(argv, runFiles)
          : affectedCommand;
        const extraPreamble = [
          selection === null ? undefined : changedTestsReport(selection),
          affected === null ? undefined : affectedTestsReport(affected),
        ].filter((part) => part !== undefined).join("") || undefined;
        const selectedOnly = runFiles.length > 0;
        const preamble = changed === "unavailable"
          ? changedTestsUnavailableNotice()
          : extraArgv === null || selectedOnly
          ? extraPreamble
          : undefined;
        const primaryArgv = selectedOnly
          ? withChangedTests(argv, runFiles)
          : argv;
        const followUpArgv = selectedOnly ? null : extraArgv;
        let session: CheckNetworkSession | undefined;
        try {
          session = await options.checkNetwork?.open({
            hosts,
            attemptRoot: layout.root,
            worktree: layout.worktree,
            cacheDirectory: cache.directory,
            repository: options.repository,
          });
        } catch (error) {
          if (error instanceof CheckNetworkUnavailableError) {
            return checkFault(
              "CHECK_NETWORK_UNAVAILABLE",
              `${error.message}; no process started.`,
              500,
            );
          }
          throw error;
        }
        try {
          const probe = () =>
            preflightCommand(argv[0]!, {
              cwd: layout.worktree,
              launch: session?.launch,
              environment,
              deadlineMs: limits.probeMs,
              drainMs: limits.pumpDrainMs,
              signal,
              groupKillExecutable: options.groupKillExecutable,
              killGroup: options.killGroup,
            }, {
              ...limits,
              probeMs: Math.min(
                limits.probeMs,
                Math.max(1, Math.floor(remainingMs())),
              ),
            });
          let preflight = await probe();
          if (
            preflight === "tool_missing" && !signal.aborted && remainingMs() > 0
          ) {
            await markStartRetry(
              output,
              `the ${planned.checkId} tool was not found`,
            );
            preflight = await probe();
          }
          if (typeof preflight === "object") {
            return harnessCanceledOutcome(preflight.teardown);
          }
          if (preflight === "tool_missing") {
            observed = notRun("tool_missing");
          } else if (preflight === "temp_unusable") {
            observed = notRun("setup_failed");
          } else {
            const ruleEnvironment: Record<string, string> =
              planned.ruleKey !== null && planned.ruleOptions !== null
                ? {
                  [CHECK_RULE_KEY_ENV]: planned.ruleKey,
                  [CHECK_RULE_OPTIONS_ENV]: planned.ruleOptions,
                }
                : {};
            const runOnce = async (
              runArgv: readonly string[] = primaryArgv,
              runPreamble: string | undefined = preamble,
              runEnvironment: Readonly<Record<string, string>> = {},
              runLaunch: CheckNetworkSession["launch"] | undefined = session
                ?.launch,
            ) => {
              await linkPackageManagerShims(shimDirectory, nodePath);
              return await runCommand({
                argv: runArgv,
                preamble: runPreamble,
                cwd: layout.worktree,
                launch: runLaunch,
                environment: {
                  ...environment,
                  ...ruleEnvironment,
                  ...runEnvironment,
                },
                deadlineMs: Math.min(
                  options.commandTimeLimitMs,
                  Math.max(1, Math.floor(remainingMs())),
                ),
                outputLimitBytes: limits.outputBytes,
                tailBytes: limits.evidenceStreamBytes,
                drainMs: limits.pumpDrainMs,
                signal,
                output,
                groupKillExecutable: options.groupKillExecutable,
                killGroup: options.killGroup,
              });
            };
            const runStarting = async (
              runArgv: readonly string[] = primaryArgv,
              runPreamble: string | undefined = preamble,
            ) => {
              let started = await runOnce(runArgv, runPreamble);
              if (
                started.kind === "not_started" && !signal.aborted &&
                remainingMs() > 0
              ) {
                await markStartRetry(
                  output,
                  `the ${planned.checkId} command did not start`,
                );
                started = await runOnce(runArgv, runPreamble);
              }
              return started;
            };
            const installing = isDependencyInstall(argv);
            const retry = options.installRetry ?? CHECK_INSTALL_RETRY;
            let run = await runStarting();
            for (let failedTries = 1; installing; failedTries += 1) {
              const failure = networkFetchFailure(run, hosts);
              if (failure === undefined) break;
              const backoff = installBackoffMs(retry, failedTries);
              if (failedTries >= retry.attempts || backoff >= remainingMs()) {
                return installNetworkFault(
                  planned.checkId,
                  failedTries,
                  failure,
                );
              }
              await abortableDelay(backoff, signal);
              if (signal.aborted) return provenCanceledOutcome();
              await markInstallRetry(
                output,
                failedTries + 1,
                retry.attempts,
                failure,
              );
              run = await runStarting();
            }
            if (run.kind === "aborted") {
              return harnessCanceledOutcome(run.teardown);
            }
            if (
              run.kind === "finished" && run.breach !== null &&
              run.teardown.status === "unconfirmed"
            ) return harnessTeardownFault("CHECK", run.teardown);
            observed = run.kind === "finished"
              ? observedWithSetup(run, hosts)
              : notRun("command_not_started");
            if (
              followUpArgv !== null && run.kind === "finished" &&
              observed.result === "passed" && remainingMs() <= 0
            ) {
              await output?.write(
                "stderr",
                new TextEncoder().encode(
                  changedTestsSkippedNotice(Math.max(1, runFiles.length)),
                ),
              );
            }
            if (
              followUpArgv !== null && run.kind === "finished" &&
              observed.result === "passed" && remainingMs() > 0
            ) {
              const extra = await runStarting(followUpArgv, extraPreamble);
              if (extra.kind === "aborted") {
                return harnessCanceledOutcome(extra.teardown);
              }
              if (
                extra.kind === "finished" && extra.breach !== null &&
                extra.teardown.status === "unconfirmed"
              ) return harnessTeardownFault("CHECK", extra.teardown);
              if (extra.kind === "not_started") {
                observed = notRun("command_not_started");
              }
              if (extra.kind === "finished") {
                const extraObserved = observedWithSetup(extra, hosts);
                observed = {
                  ...extraObserved,
                  durationMs: observed.durationMs + extraObserved.durationMs,
                };
              }
            }
            if (
              lane !== undefined && !integrationHandled &&
              affectedCommandArgv === null && !laneOwnsIntegration(lane) &&
              Array.isArray(changed) && run.kind === "finished" &&
              observed.result === "passed" && remainingMs() > 0
            ) {
              integrationHandled = true;
              const integration = await planIntegrationTests({
                worktree: layout.worktree,
                changed,
                gitMs: limits.gitMs,
                signal,
              });
              if (integration === "aborted") return provenCanceledOutcome();
              if (integration.files.length > 0) {
                const lease = await options.integrationDatabase?.acquire(
                  signal,
                ) ?? null;
                if (signal.aborted && lease !== null) await lease.release();
                if (signal.aborted) return provenCanceledOutcome();
                const stdout = observed.stdout ??
                  new TailBuffer(limits.evidenceStreamBytes);
                if (lease === null) {
                  const notice = new TextEncoder().encode(
                    `\n${integrationTestsNotRunNotice(integration)}`,
                  );
                  await output?.write("stdout", notice);
                  stdout.push(notice);
                  observed = { ...observed, stdout };
                } else {
                  const loopbackLaunch = session?.launchLoopback;
                  const integrationLaunch = lease.loopbackPorts.length > 0 &&
                      loopbackLaunch !== undefined
                    ? (
                      launchArgv: readonly string[],
                      launchEnvironment: Readonly<Record<string, string>>,
                    ) =>
                      loopbackLaunch(
                        launchArgv,
                        launchEnvironment,
                        lease.loopbackPorts,
                      )
                    : session?.launch;
                  let removed = false;
                  try {
                    const integrationRun = await runOnce(
                      integrationArgv(
                        integration.files,
                        options.integrationCommand,
                      ),
                      `\n${integrationTestsReport(integration) ?? ""}${
                        lease.name === null
                          ? ""
                          : integrationDatabaseCreatedNotice(lease.name)
                      }`,
                      lease.environment,
                      integrationLaunch,
                    );
                    if (integrationRun.kind === "aborted") {
                      return harnessCanceledOutcome(integrationRun.teardown);
                    }
                    if (
                      integrationRun.kind === "finished" &&
                      integrationRun.breach !== null &&
                      integrationRun.teardown.status === "unconfirmed"
                    ) {
                      return harnessTeardownFault(
                        "CHECK",
                        integrationRun.teardown,
                      );
                    }
                    if (integrationRun.kind === "not_started") {
                      observed = notRun("tool_missing");
                    } else {
                      const integrationObserved = withBlockedHosts(
                        observedFrom(integrationRun),
                        hosts,
                      );
                      observed = {
                        ...integrationObserved,
                        durationMs: observed.durationMs +
                          integrationObserved.durationMs,
                      };
                    }
                  } finally {
                    removed = await lease.release();
                  }
                  if (lease.name !== null) {
                    const removal = new TextEncoder().encode(
                      integrationDatabaseRemovedNotice(lease.name, removed),
                    );
                    await output?.write("stdout", removal);
                    const tail = observed.stdout ?? stdout;
                    tail.push(removal);
                    observed = { ...observed, stdout: tail };
                  }
                }
              }
            }
            const changedTestFiles = selection?.run ?? [];
            if (
              changedTestFiles.length > 0 && run.kind === "finished" &&
              observed.result === "passed" && remainingMs() > 0
            ) {
              const source = await planBaseSource(
                layout.worktree,
                baseSha,
                revision,
                limits.gitMs,
                signal,
              );
              if (source === "aborted") return provenCanceledOutcome();
              const baseArgv = withChangedTests(argv, changedTestFiles);
              const command = baseArgv.join(" ");
              let baseOutput: Uint8Array | null = null;
              let baseRun: BaseTestRunRecord = {
                baseSha: typeof source === "object" ? source.baseSha : baseSha,
                command,
                exitCode: null,
                result: "unavailable",
              };
              if (typeof source === "object") {
                const swapped = await putBaseSource(
                  layout.worktree,
                  source,
                  limits.gitMs,
                  signal,
                );
                const ran = swapped === "ok"
                  ? await runOnce(
                    baseArgv,
                    baseTestRunPreamble(
                      source.baseSha,
                      changedTestFiles,
                      source.changes.length,
                    ),
                  )
                  : null;
                const restored = await putHeadSource(
                  layout.worktree,
                  source,
                  revision,
                  limits.gitMs,
                );
                if (restored !== "ok") {
                  return checkFault(
                    "CHECK_HEAD_SOURCE_UNRESTORED",
                    "The change's source files could not be put back after the base run; no later command may run on a mixed tree.",
                    500,
                  );
                }
                if (ran?.kind === "aborted") {
                  return harnessCanceledOutcome(ran.teardown);
                }
                if (swapped === "aborted" || signal.aborted) {
                  return provenCanceledOutcome();
                }
                if (
                  ran?.kind === "finished" && ran.breach !== null &&
                  ran.teardown.status === "unconfirmed"
                ) return harnessTeardownFault("CHECK", ran.teardown);
                if (ran?.kind === "finished") {
                  const baseObserved = observedFrom(ran);
                  baseOutput = ran.stdout.bytes();
                  baseRun = {
                    ...baseRun,
                    exitCode: baseObserved.exitCode,
                    result: baseObserved.result === "passed"
                      ? "passed"
                      : baseObserved.reason === "exit_nonzero"
                      ? "failed"
                      : "unavailable",
                  };
                  observed = {
                    ...observed,
                    durationMs: observed.durationMs + baseObserved.durationMs,
                  };
                }
              }
              const report = new TextEncoder().encode(
                baseTestRunReport(baseRun),
              );
              await output?.write("stdout", report);
              const stdout = observed.stdout ??
                new TailBuffer(limits.evidenceStreamBytes);
              if (baseOutput !== null) stdout.push(baseOutput);
              stdout.push(report);
              observed = {
                ...observed,
                stdout,
                baseExitCode: baseRun.result === "unavailable"
                  ? null
                  : baseRun.exitCode,
              };
            }
            const listArgv = observed.result === "failed" &&
                observed.reason === "exit_nonzero" && remainingMs() > 0
              ? formatListArgv(planned.checkId, argv)
              : undefined;
            if (listArgv !== undefined) {
              const listing = await runOnce(listArgv, undefined);
              if (listing.kind === "aborted") {
                return harnessCanceledOutcome(listing.teardown);
              }
              if (listing.kind === "finished" && listing.breach === null) {
                const report = new TextEncoder().encode(
                  formatFilesReport(
                    listedFormatFiles(
                      new TextDecoder().decode(listing.stdout.bytes()),
                    ),
                  ),
                );
                if (report.byteLength > 0) {
                  await output?.write("stdout", report);
                  const stdout = observed.stdout ??
                    new TailBuffer(limits.evidenceStreamBytes);
                  stdout.push(report);
                  observed = { ...observed, stdout };
                }
              }
            }
            const plannedBrowserSpecs = lane === undefined ||
                browserSpecsHandled || typeof changed !== "object" ||
                changed === null
              ? null
              : await planBrowserSpecs({
                worktree: layout.worktree,
                changed,
                gitMs: limits.gitMs,
                signal,
              });
            if (plannedBrowserSpecs === "aborted") {
              return provenCanceledOutcome();
            }
            const browserSelection = plannedBrowserSpecs;
            const browserSpecs = browserSelection?.run ?? [];
            if (browserSpecs.length > 0) browserSpecsHandled = true;
            const browser = browserSpecs.length === 0 ||
                observed.result !== "passed" ||
                options.browserSpecs === undefined
              ? null
              : await options.browserSpecs.run({
                worktree: layout.worktree,
                specs: browserSpecs,
                environment,
                launch: session?.launchLoopback,
                deadlineMs: Math.max(1, Math.floor(remainingMs())),
                signal,
                changedPaths: Array.isArray(changed) ? changed : [],
                headSha: revision,
                ...(stillViewports !== null && Array.isArray(changed) &&
                    changesVisibleUi(changed)
                  ? {
                    stillsDir: stillsDirectoryOf(layout.worktree),
                    stillsViewports: stillViewports,
                  }
                  : {}),
              });
            if (browser?.outcome === "aborted") {
              return provenCanceledOutcome();
            }
            if (browser?.outcome === "teardown_failed") {
              return checkFault(
                "CHECK_BROWSER_STACK_TEARDOWN",
                browser.report.trim(),
                500,
              );
            }
            if (browser?.stills !== undefined && browser.stills.length > 0) {
              const stillsDir = stillsDirectoryOf(layout.worktree);
              for (const still of browser.stills) {
                try {
                  await publish({
                    idempotencyKey:
                      `still:${assignment.jobId}:${assignment.fence}:${still.file}`,
                    artifactType: "other",
                    mediaType: "image/png",
                    name: still.file,
                    bytes: await readFile(join(stillsDir, still.file)),
                    subjectHeadSha: revision,
                    subjectBaseSha: baseSha,
                    metadata: { kind: "pr-evidence-still" },
                  }, signal);
                } catch (error) {
                  return publishFailureOutcome(error, signal);
                }
              }
            }
            if (browserSpecs.length > 0) {
              const notice = browser !== null
                ? browser.report
                : observed.result !== "passed"
                ? browserSpecsLaneFailedNotice(browserSpecs.length)
                : browserSpecsNotRunNotice(browserSpecs.length);
              const report = new TextEncoder().encode(
                `${notice}${
                  browserSelection!.skipped > 0
                    ? browserSpecsOverLimitNotice(browserSelection!.skipped)
                    : ""
                }${
                  browserSpecStatusReport(
                    browserSpecVerdicts(
                      [
                        ...(Array.isArray(changed) ? changed : []),
                        ...browserSpecs,
                      ],
                      browser,
                      options.browserSpecs !== undefined,
                    ),
                  )
                }`,
              );
              await output?.write("stdout", report);
              const stdout = observed.stdout ??
                new TailBuffer(limits.evidenceStreamBytes);
              stdout.push(report);
              observed = {
                ...observed,
                stdout,
                durationMs: observed.durationMs + (browser?.durationMs ?? 0),
                ...(browser?.outcome === "failed"
                  ? {
                    result: "failed" as const,
                    reason: browser.timedOut
                      ? "deadline" as const
                      : "browser_spec_failed" as const,
                    exitCode: null,
                  }
                  : {}),
              };
            }
          }
        } finally {
          await session?.close();
        }
      }
      if (signal.aborted) return provenCanceledOutcome();
      const contextChange = pinned === undefined
        ? null
        : await contextChangeDetail(layout.context, pinned);
      if (contextChange !== null) {
        return checkFault("CHECK_CONTEXT_CHANGED", contextChange, 409);
      }

      const decode = (tail: TailBuffer | null) =>
        tail === null
          ? ""
          : redactText(new TextDecoder().decode(tail.bytes()), secrets);
      const bytes = new TextEncoder().encode(evidenceJson({
        schema: CHECK_EVIDENCE_SCHEMA,
        checkId: planned.checkId,
        kind: "command",
        result: observed.result,
        reason: observed.reason,
        exitCode: observed.exitCode,
        signal: observed.signalName,
        durationMs: observed.durationMs,
        headSha: revision,
        baseSha,
        stdout: decode(observed.stdout),
        stderr: decode(observed.stderr),
        stdoutTruncated: observed.stdout?.truncated ?? false,
        stderrTruncated: observed.stderr?.truncated ?? false,
      }));
      const outputDigest = await sha256Hex(bytes);
      let evidence: ArtifactRef;
      try {
        evidence = await publish({
          idempotencyKey:
            `check:${assignment.jobId}:${assignment.fence}:${planned.checkId}`,
          artifactType: "check",
          mediaType: "application/json",
          name: checkArtifactName(
            assignment.jobId,
            assignment.fence,
            planned.checkId,
          ),
          bytes,
          subjectHeadSha: revision,
          subjectBaseSha: baseSha,
          metadata: {
            checkId: planned.checkId,
            exitCode: observed.exitCode,
            reason: observed.reason,
          },
        }, signal);
      } catch (error) {
        return publishFailureOutcome(error, signal);
      }
      if (evidence.sha256 !== outputDigest) {
        return checkFault(
          "CHECK_ARTIFACT_DIGEST_MISMATCH",
          "The published check evidence digest differs from the captured bytes.",
          500,
        );
      }
      observations.push({
        checkRunId: crypto.randomUUID(),
        checkId: planned.checkId,
        kind: "command",
        ruleKey: planned.ruleKey,
        ...reportedOutcome(observed),
        outputDigest,
        evidence,
        ...(observed.blockedHosts === undefined
          ? {}
          : { blockedHosts: observed.blockedHosts }),
        ...(observed.baseExitCode === undefined
          ? {}
          : { baseExitCode: observed.baseExitCode }),
      });
    }

    const verdict = deriveCheckVerdict(observations, policy.decisions);
    const result = {
      allRequired: verdict.allRequired,
      checkRunIds: observations.map((observation) => observation.checkRunId),
      failedCheckIds: [...verdict.failedCheckIds],
      observations,
      headSha: revision,
      baseSha,
      policyDigest: await effectivePolicyDigest({
        fixedPolicyDigest: profile.data.fixedPolicyDigest,
        trustedCheckerConfigDigest: profile.data.trustedCheckerConfigDigest,
        entries: profile.data.repositoryRules?.entries ?? [],
      }),
    };
    if (!workerActionOutputSchema(CHECK_ACTION).safeParse(result).success) {
      return checkFault(
        "CHECK_OUTPUT_INVALID",
        "The check report does not satisfy the quality.check output contract.",
        500,
      );
    }
    return { status: "completed", result: result as unknown as JsonValue };
  } finally {
    await removeAttempt(options, layout, worktreeAdded);
  }
}

/**
 * Wraps `inner` so it also runs `quality.check`. Every other action goes to
 * the wrapped executor unchanged; `quality.check` never reaches it, so a
 * test-only override on the inner executor cannot shadow the real runner.
 */
export function createCheckExecutor(
  inner: WorkerExecutor,
  options: CheckExecutorOptions,
): WorkerExecutor {
  return {
    supportedActions: [
      ...new Set([...(inner.supportedActions ?? []), CHECK_ACTION]),
    ],
    capturesNativeOutput: inner.capturesNativeOutput ?? true,
    async initialize() {
      await inner.initialize?.();
      await sweepAttempts(options, CHECK_ATTEMPT_SCOPE);
      await options.checkNetwork?.sweep();
    },
    readinessChecks: inner.readinessChecks?.bind(inner),
    control: inner.control?.bind(inner),
    credentialRedactionSecrets: inner.credentialRedactionSecrets?.bind(inner),
    execute(assignment, signal, output, preparedSkills) {
      if (assignment.action !== CHECK_ACTION) {
        return inner.execute(assignment, signal, output, preparedSkills);
      }
      if (
        assignment.skillRefs.length > 0 ||
        (preparedSkills?.roots.length ?? 0) > 0
      ) {
        throw new NativeExecutorError(
          "PREPARED_SKILL_ROOTS_UNSUPPORTED:quality.check",
        );
      }
      return executeCheck(assignment, signal, output, options);
    },
  };
}
