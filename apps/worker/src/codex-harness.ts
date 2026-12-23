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
import process from "node:process";
import { quotaResetDetail } from "../../../packages/contracts/src/quota-reset.ts";
import {
  codexRecordError,
  type CodexUsageLimit,
  codexUsageLimit,
  createCodexErrorLineReader,
} from "./codex-usage-limit.ts";
import { addTokens, recordProviderRun } from "./measured-usage.ts";
import { isNotFound } from "@bakery/config/process";
import { join, resolve } from "node:path";
import { sessionEnvironment } from "./session-credential-file.ts";
import { LARGE_INPUT_TOOL_NAME, offersLargeInputRead } from "./large-inputs.ts";
import {
  TOOL_GATEWAY_SERVER_NAME,
  type ToolGatewayFactory,
} from "./tool-gateway.ts";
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
  createJsonlReader,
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
import { enforceWorkerFixedPolicy, type WorkerExecutor } from "./executor.ts";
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
  createHarnessBusyLatch,
  HARNESS_REPAIR_ACTION,
  harnessCanceledOutcome,
  harnessCredentialSecrets,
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
  keepTimedOutWork,
  stepBoundTimeLimitMs,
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
  sweepAttemptRootOnce,
  traceEnvironment,
  withHarnessRestore,
} from "./harness-common.ts";
import {
  CHECKPOINT_EVERY_MS,
  checkpointWhile,
  harnessCheckpoints,
} from "./harness-checkpoints.ts";
import { provenCanceledOutcome, type PublishArtifact } from "./task-brief.ts";
import type { JobAssignment, PreparedSkillContext } from "./types.ts";
import { HARNESS_DEFAULT_TIME_LIMIT_MS } from "./types.ts";
import type { JudgeCallUsage, JudgeTransport } from "./bounded-judge.ts";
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

const CODEX_ACTION = "harness.implement";
const CODEX_AUTH_FILE = "auth.json";
const MAX_CODEX_AUTH_BYTES = 64 * 1024;
/** Only actions proven by the pinned batch interface. */
export const CODEX_HARNESS_SUPPORTED_ACTIONS = [
  CODEX_ACTION,
  HARNESS_REPAIR_ACTION,
] as const;
const CODEX_FAULT_TITLE =
  "The Codex harness could not complete the bounded task";
const CODEX_FAULT_NAMING = Object.freeze({
  prefix: "CODEX_HARNESS",
  title: CODEX_FAULT_TITLE,
});
/** Batch execution only: no steer/resume/interrupt advertisement (AC3). */
export const CODEX_HARNESS_CAPABILITIES: readonly string[] = Object.freeze([]);

export type CodexHarnessOptions = {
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
  /** Publishes artifacts for one assignment through the worker byte boundary. */
  readonly publishFor: (assignment: JobAssignment) => PublishArtifact;
  /** Resolves the prepared repository worktree the assignment runs against. */
  readonly repositoryFor: (
    assignment: JobAssignment,
  ) => string | Promise<string>;
  readonly readBaseBundle?: BaseBundleReader;
  readonly readMergeBase?: MergeBaseReader;
  /** Explicit wall-clock limit for one bounded run. */
  readonly timeLimitMs?: number;
  /** Pinned `codex` executable; defaults to the operator's PATH. */
  readonly codexExecutable?: string;
  /** Private worker state root; holds the durable restore marker. */
  readonly stateDir?: string;
  /**
   * Explicit source of the operator's Codex auth.json; never passed to the
   * child. Required: a run without credentials fails closed before spawn.
   */
  readonly authSourceDir: string;
  readonly accountHomeFor?: AccountHomeFor;
  readonly toolGateway?: ToolGatewayFactory;
  /**
   * Fixed harness repository. With `stateDir`, a durable restore marker lets a
   * restarted worker recover an interrupted run and report a dirty clone.
   */
  readonly repository?: string;
  /** Remaining unsupported actions delegate to this executor. */
  readonly inner?: WorkerExecutor;
};

function codexHarnessFault(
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
    "The Codex harness could not complete the bounded task",
  );
}

function codexQuotaFault(limit: CodexUsageLimit): ExecutionOutcome {
  return codexHarnessFault(
    "quota_exceeded",
    `The Codex provider reported exhausted quota or rate limit.${
      quotaResetDetail(limit.resetsAt)
    }`,
    429,
    false,
  );
}

function hostTimeZone(): Record<string, string> {
  const zone = process.env.TZ;
  return zone === undefined ? {} : { TZ: zone };
}

function safeStateSegment(value: string | undefined): value is string {
  return value !== undefined && value !== "." && value !== ".." &&
    /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

async function sweepCodexAttemptDirectories(stateDir: string): Promise<void> {
  const root = join(stateDir, "codex-harness");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    await rm(join(root, entry.name), { recursive: true }).catch(
      (error) => {
        if (!isNotFound(error)) throw error;
      },
    );
  }
}

/**
 * Creates the per-attempt Codex layout: `home/` is the child HOME and
 * `codex/` is CODEX_HOME. The whole root is removed when the attempt ends;
 * Codex never resumes, so nothing is retained.
 */
async function codexAttemptDirectory(
  options: Pick<CodexHarnessOptions, "stateDir">,
  assignment: JobAssignment,
): Promise<{ root: string; codexHome: string; home: string }> {
  let root: string;
  if (options.stateDir) {
    if (!safeStateSegment(assignment.attemptId)) {
      throw new Error("CODEX_HARNESS_ATTEMPT_ID_INVALID");
    }
    const stateDir = options.stateDir;
    await sweepAttemptRootOnce(
      resolve(stateDir, "codex-harness"),
      () => sweepCodexAttemptDirectories(stateDir),
    );
    root = join(options.stateDir, "codex-harness", assignment.attemptId);
    await mkdir(root, { recursive: true, mode: 0o700 });
  } else {
    root = await mkdtemp(join(tmpdir(), "bakery-codex-harness-"));
  }
  try {
    await chmod(root, 0o700);
    const codexHome = join(root, "codex");
    await mkdir(codexHome, { recursive: true, mode: 0o700 });
    await chmod(codexHome, 0o700);
    return { root, codexHome, home: await prepareHarnessHome(root) };
  } catch (error) {
    await rm(root, { recursive: true }).catch(() => undefined);
    throw error;
  }
}

/** Copies only the operator's auth.json into the attempt CODEX_HOME. */
async function prepareCodexAuth(
  sourceRoot: string,
  codexHome: string,
): Promise<void> {
  const sourceInfo = await lstat(sourceRoot).catch((error) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  if (!sourceInfo) throw new Error("CODEX_HARNESS_AUTH_UNAVAILABLE");
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
    throw new Error("CODEX_HARNESS_AUTH_SOURCE_INVALID");
  }
  const source = join(sourceRoot, CODEX_AUTH_FILE);
  const info = await lstat(source).catch((error) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
  if (!info) throw new Error("CODEX_HARNESS_AUTH_UNAVAILABLE");
  if (
    info.isSymbolicLink() || !info.isFile() || info.size > MAX_CODEX_AUTH_BYTES
  ) {
    throw new Error("CODEX_HARNESS_AUTH_FILE_INVALID");
  }
  const destination = join(codexHome, CODEX_AUTH_FILE);
  await copyFile(source, destination);
  await chmod(destination, 0o600);
}

type CodexAttemptOptions =
  & CodexHarnessOptions
  & Readonly<{ preparedSkills?: PreparedSkillContext }>;

async function executeCodexHarness(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: CodexAttemptOptions,
  restore: HarnessRestoreTarget,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const input = assignment.input as Record<string, unknown> | null;
  const repair = assignment.action === HARNESS_REPAIR_ACTION
    ? readRepairInput(assignment, CODEX_FAULT_NAMING)
    : undefined;
  if (repair !== undefined && "status" in repair) return repair;
  const planArtifact = input !== null && typeof input === "object"
    ? input.planArtifact
    : undefined;
  const profile = RepositoryExecutionContextSchema.safeParse(
    input?.repositoryProfile,
  );
  if (
    repair === undefined &&
    (typeof planArtifact !== "string" || !profile.success)
  ) {
    return codexHarnessFault(
      "CODEX_HARNESS_INPUT_INVALID",
      "The Codex harness needs a plan artifact and a repository profile.",
      500,
      false,
    );
  }
  if (options.stateDir && !safeStateSegment(assignment.attemptId)) {
    return codexHarnessFault(
      "CODEX_HARNESS_INPUT_INVALID",
      "The Codex harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const worktree = await options.repositoryFor(assignment);
  const dirty = await requireCleanHarnessWorktree(worktree, "CODEX_HARNESS");
  if (dirty) return dirty;
  const baseMerge = watchBaseMerge();
  const fresh = await startFreshFromPinnedBase(
    worktree,
    assignment.input,
    assignment.attemptId,
    "CODEX_HARNESS",
    baseSupplierFor(options.readBaseBundle, assignment),
    {
      readMergeBase: mergeBaseSupplierFor(options.readMergeBase, assignment),
      onBaseNotMerged: baseMerge.onBaseNotMerged,
    },
  );
  if (fresh) return fresh;
  const startHead = await harnessHeadRevision(worktree, "CODEX_HARNESS");
  const repairStart = repair === undefined
    ? { restored: startHead }
    : await restoreRepairRevision(
      CODEX_FAULT_NAMING,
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
    commitUserName: "Bakery Codex Harness",
    artifactName: `codex-patch-${assignment.jobId}-${assignment.fence}.diff`,
    source: "codex-harness",
    commitFailureCode: "CODEX_HARNESS_COMMIT_FAILED",
    digestMismatchCode: "CODEX_HARNESS_ARTIFACT_DIGEST_MISMATCH",
    gitFailurePrefix: "CODEX_HARNESS",
    secrets: restore.secrets,
    restoreTarget: restore,
    restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
    faultTitle: "The Codex harness could not complete the bounded task",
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

  const codexExecutable = options.codexExecutable ?? "codex";
  const dirs = await codexAttemptDirectory(options, assignment);
  const answerPath = join(dirs.root, "repair-answer.txt");
  try {
    const context = await prepareHarnessContext({
      assignment,
      attemptRoot: dirs.root,
      goal: repair !== undefined
        ? "Repair the blocking findings named in the prompt."
        : implementGoal(planArtifact, input),
      workDir: worktree,
      readAttemptContext: options.readAttemptContext,
      stateDir: options.stateDir,
      preparedSkills: options.preparedSkills,
    });
    if (!context.ok) {
      return codexHarnessFault(
        `CODEX_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const credentials = await codexCredentials(
      options,
      dirs.codexHome,
      assignment,
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    restore.secrets = [...(restore.secrets ?? []), ...credentialSecrets];
    const childEnvironment = {
      ...codexChildEnvironment(dirs, assignment),
      ...hostTimeZone(),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
    };
    const versionProbe = await probeHarnessVersion(
      codexExecutable,
      worktree,
      childEnvironment,
      signal,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("CODEX", versionProbe.teardown);
    }
    if (versionProbe.timedOut) {
      return codexHarnessFault(
        "CODEX_HARNESS_TIMEOUT",
        "The pinned Codex CLI version probe exceeded its startup deadline.",
        504,
        true,
      );
    }
    const codexVersion = versionProbe.version;
    if (!codexVersion) {
      return codexHarnessFault(
        "CODEX_HARNESS_EXIT_NONZERO",
        "The pinned Codex CLI version probe did not complete successfully.",
        502,
        false,
      );
    }

    const errorLines = createCodexErrorLineReader();
    const checkpoints = harnessCheckpoints({
      assignment,
      repository: worktree,
      baseSha,
      publish: options.publishFor(assignment),
      source: "codex-harness",
      secrets: async () => [
        ...(restore.secrets ?? []),
        ...credentialSecrets,
        ...await harnessCredentialSecrets(
          join(dirs.codexHome, CODEX_AUTH_FILE),
        ),
      ],
      signal,
    });
    let retried = false;
    let turnPrompt = `${prompt}${context.promptSection}`;
    let patchSecrets: string[] = [];
    let answer = "";
    for (;;) {
      const codexRun = runBoundedHarness({
        executable: codexExecutable,
        cwd: worktree,
        onOutput: (channel, chunk) => {
          if (channel === "stderr") errorLines.feed(chunk);
        },
        prompt: turnPrompt,
        timeLimitMs: stepBoundTimeLimitMs(
          options.timeLimitMs ?? HARNESS_DEFAULT_TIME_LIMIT_MS,
          assignment.input,
        ),
        signal,
        output,
        groupKillExecutable: options.groupKillExecutable,
        environment: childEnvironment,
        args: [
          "exec",
          "--cd",
          worktree,
          "--skip-git-repo-check",
          "--sandbox",
          "workspace-write",
          "-c",
          "sandbox_workspace_write.writable_roots=[]",
          "-c",
          "sandbox_workspace_write.exclude_tmpdir_env_var=true",
          "-c",
          "sandbox_workspace_write.exclude_slash_tmp=true",
          "--color",
          "never",
          ...(repair === undefined
            ? []
            : ["--output-last-message", answerPath]),
          "-",
        ],
      });
      const run = await checkpointWhile(
        checkpoints,
        CHECKPOINT_EVERY_MS,
        () => codexRun,
      );
      recordProviderRun({
        provider: "openai",
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      });
      if (signal.aborted) return harnessCanceledOutcome(run.teardown);
      if (run.timedOut) {
        if (
          run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
        ) {
          return harnessTeardownFault("CODEX", run.teardown);
        }
        const timedOutSecrets = [
          assignment.leaseToken,
          ...(assignment.sessionCredential === undefined
            ? []
            : [assignment.sessionCredential]),
          ...(options.redactionSecrets ?? []),
          ...credentialSecrets,
          ...await harnessCredentialSecrets(
            join(dirs.codexHome, CODEX_AUTH_FILE),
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
            commitUserName: "Bakery Codex Harness",
            artifactName:
              `codex-patch-${assignment.jobId}-${assignment.fence}.diff`,
            source: "codex-harness",
            commitFailureCode: "CODEX_HARNESS_COMMIT_FAILED",
            digestMismatchCode: "CODEX_HARNESS_ARTIFACT_DIGEST_MISMATCH",
            gitFailurePrefix: "CODEX_HARNESS",
            secrets: timedOutSecrets,
            restoreTarget: restore,
            restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
            faultTitle: "The Codex harness could not complete the bounded task",
          },
          codexHarnessFault(
            "CODEX_HARNESS_TIMEOUT",
            "The pinned Codex batch run exceeded its explicit time limit and was stopped.",
            504,
            true,
          ),
        );
      }
      if (run.code !== 0) {
        const limit = codexUsageLimit(errorLines.last());
        if (limit) return codexQuotaFault(limit);
        return codexHarnessFault(
          "CODEX_HARNESS_EXIT_NONZERO",
          `codex exec exited with code ${run.code}.`,
          502,
          false,
        );
      }

      const changed = await changedContextFault(context, CODEX_FAULT_NAMING);
      if (changed) return changed;
      let refreshedSecrets: readonly string[];
      try {
        refreshedSecrets = await harnessCredentialSecrets(
          join(dirs.codexHome, CODEX_AUTH_FILE),
        );
      } catch {
        return harnessCredentialUnavailable(
          "CODEX",
          "Codex",
          "The Codex harness could not complete the bounded task",
        );
      }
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
      answer = repair === undefined ? "" : await lastMessage(answerPath);
      if (repair !== undefined) {
        const stale = await applyRepairMoves(
          worktree,
          answer,
          { prefix: "CODEX_HARNESS" },
          repair,
        );
        if (stale) return stale;
        const missed = await untouchedFixedFindings(worktree, answer, repair);
        if (missed.length > 0) {
          if (retried) {
            return untouchedFindingsFault(CODEX_FAULT_NAMING, missed);
          }
          retried = true;
          turnPrompt = `${prompt}${context.promptSection}\n\n${
            buildUntouchedFindingsPrompt(missed)
          }`;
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
      commitUserName: "Bakery Codex Harness",
      artifactName: `codex-patch-${assignment.jobId}-${assignment.fence}.diff`,
      source: "codex-harness",
      commitFailureCode: "CODEX_HARNESS_COMMIT_FAILED",
      digestMismatchCode: "CODEX_HARNESS_ARTIFACT_DIGEST_MISMATCH",
      gitFailurePrefix: "CODEX_HARNESS",
      requireChanges: repairMustChangeFiles(repair, input),
      noChangesDetail: repairNoChangesDetail(
        repairWithOutput,
        answer,
        patchSecrets,
      ),
      repair: repairWithOutput,
      secrets: patchSecrets,
      restoreTarget: restore,
      restoreStateDir: harnessWorktreeGuard(options)?.stateDir,
      faultTitle: "The Codex harness could not complete the bounded task",
    });
    if ("status" in publication) return publication;

    return {
      status: "completed",
      result: {
        baseSha,
        headSha: publication.headSha,
        sessionId: assignment.agentSessionId!,
        codexVersion,
        artifacts: publication.artifacts,
        ...(baseMerge.skipped() === null
          ? {}
          : { events: baseNotMergedEvents(baseMerge.skipped()) }),
        ...repairDisputeResult(
          repair,
          answer,
          patchSecrets,
        ),
      },
    };
  } finally {
    await rm(dirs.root, { recursive: true }).catch(() => undefined);
  }
}

function lastMessage(path: string): Promise<string> {
  return readFile(path, "utf8").catch(() => "");
}

/** Read-only tools a freeform session may ask for; Codex realizes them as its read-only sandbox. */
export const CODEX_FREEFORM_TOOLS = ["Read", "Glob", "Grep"] as const;
const CODEX_NO_PROJECT_DOCS = ["--config", "project_doc_max_bytes=0"];
const CODEX_FREEFORM_NAMING = Object.freeze({
  prefix: "CODEX_HARNESS",
  title: "The Codex harness could not complete the bounded task",
});

/**
 * Runs one `agent.freeform` session through `codex exec` in its read-only
 * sandbox, in an empty directory beside the step's pinned inputs. Codex has no
 * turn or cost flag, so both are read from the JSONL stream: a turn is a
 * completed item that is not reasoning, and cost is the conservative price of
 * the tokens a completed turn reports. The cost is only known when a turn ends,
 * so one long turn can pass its ceiling before it is seen; time and turns are
 * enforced live.
 */
async function executeCodexFreeform(
  assignment: JobAssignment,
  signal: AbortSignal,
  output: NativeOutputSink | undefined,
  options: CodexAttemptOptions,
  /** A repository to read, for a step that reads one; otherwise an empty directory. */
  workspace?: string,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const request = readFreeformRequest(assignment, CODEX_FREEFORM_NAMING);
  if (isFreeformFault(request)) return request;
  const tools = freeformTools(
    request,
    CODEX_FREEFORM_TOOLS,
    CODEX_FREEFORM_NAMING,
  );
  if (!Array.isArray(tools)) return tools as ExecutionOutcome;
  if (tools.length === 0) {
    // Codex always has a shell in its sandbox; a step that asked for no tools
    // cannot be given none.
    return codexHarnessFault(
      "CODEX_HARNESS_FREEFORM_TOOL_REFUSED",
      "This harness cannot run a freeform step with no tools; it was asked for none.",
      500,
      false,
    );
  }
  if (options.stateDir && !safeStateSegment(assignment.attemptId)) {
    return codexHarnessFault(
      "CODEX_HARNESS_INPUT_INVALID",
      "The Codex harness needs a safe attempt identifier.",
      500,
      false,
    );
  }
  if (assignment.agentSessionId === undefined) {
    return codexHarnessFault(
      "CODEX_HARNESS_INPUT_INVALID",
      "A freeform step needs the server-created agent session.",
      500,
      false,
    );
  }
  if (signal.aborted) return provenCanceledOutcome();

  const dirs = await codexAttemptDirectory(options, assignment);
  const gateway = options.toolGateway
    ? await options.toolGateway(assignment, signal).catch(() => null)
    : null;
  const readsByRange = gateway !== null && offersLargeInputRead(gateway);
  try {
    const workDir = workspace ?? join(dirs.root, "work");
    if (workspace === undefined) {
      await mkdir(workDir, { recursive: true, mode: 0o700 });
    }
    const context = await prepareHarnessContext({
      assignment,
      attemptRoot: dirs.root,
      goal:
        "Answer the prompt below; the step's inputs are the files listed here.",
      workDir,
      readAttemptContext: options.readAttemptContext,
      stateDir: options.stateDir,
      preparedSkills: options.preparedSkills,
      readsLargeInputsOnDemand: readsByRange,
    });
    if (!context.ok) {
      return codexHarnessFault(
        `CODEX_HARNESS_${context.code}`,
        context.detail,
        context.status,
        context.retryable,
      );
    }
    const credentials = await codexCredentials(
      options,
      dirs.codexHome,
      assignment,
    );
    if (!credentials.ok) return credentials.outcome;
    const credentialSecrets = credentials.secrets;
    const childEnvironment = {
      ...codexChildEnvironment(dirs, assignment),
      ...hostTimeZone(),
      ...sessionEnvironment(options.stateDir, options.gatewayUrl, assignment),
      ...credentials.environment,
      ...(readsByRange ? { [LARGE_INPUT_TOKEN_VARIABLE]: gateway.token } : {}),
    };
    const codexExecutable = options.codexExecutable ?? "codex";
    const versionProbe = await probeHarnessVersion(
      codexExecutable,
      workDir,
      childEnvironment,
      signal,
    );
    if (signal.aborted) return harnessCanceledOutcome(versionProbe.teardown);
    if (
      versionProbe.teardown !== "not-needed" &&
      versionProbe.teardown.status === "unconfirmed"
    ) {
      return harnessTeardownFault("CODEX", versionProbe.teardown);
    }
    if (versionProbe.timedOut || !versionProbe.version) {
      return codexHarnessFault(
        "CODEX_HARNESS_EXIT_NONZERO",
        "The pinned Codex CLI version probe did not complete successfully.",
        502,
        false,
      );
    }

    const answerPath = join(dirs.root, "answer.txt");
    // A turn is what Codex itself delimits, not an item: one turn holds every
    // command, file read and message the model produces while it works, so
    // counting items would stop a session after a few real turns. A turn is
    // counted when it starts (the bound is hit the moment one too many starts,
    // as on the other harnesses); `turn.completed` also counts, so a stream that
    // reports only the end of a turn is still counted.
    let turnsStarted = 0;
    let turnsCompleted = 0;
    let turns = 0;
    let tokens = 0;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let stop: FreeformStop | undefined;
    let usageLimit: CodexUsageLimit | undefined;
    const stopper = new AbortController();
    const relay = () => stopper.abort();
    signal.addEventListener("abort", relay, { once: true });
    const reader = createJsonlReader((record) => {
      usageLimit ??= codexUsageLimit(codexRecordError(record));
      if (record.type === "turn.started") {
        turnsStarted++;
      } else if (record.type === "turn.completed") {
        turnsCompleted++;
        const usage = record.usage;
        if (usage !== null && typeof usage === "object") {
          const reported = usage as Record<string, unknown>;
          inputTokens = addTokens(inputTokens, [reported.input_tokens]);
          outputTokens = addTokens(outputTokens, [reported.output_tokens]);
          for (const value of Object.values(usage as Record<string, unknown>)) {
            if (typeof value === "number" && Number.isFinite(value)) {
              tokens += value;
            }
          }
        }
      }
      turns = Math.max(turnsStarted, turnsCompleted);
      if (stop !== undefined) return;
      if (turns > request.maxTurns) stop = "max_turns";
      else if (conservativeCostUsd(tokens) > request.maxCostUsd) {
        stop = "max_cost";
      }
      if (stop !== undefined) stopper.abort();
    });
    let run;
    try {
      run = await runBoundedHarness({
        executable: codexExecutable,
        cwd: workDir,
        prompt: `${request.prompt}${context.promptSection}`,
        timeLimitMs: Math.min(
          request.timeoutMs,
          options.timeLimitMs ?? FREEFORM_MAX_TIMEOUT_MS,
        ),
        signal: stopper.signal,
        output,
        groupKillExecutable: options.groupKillExecutable,
        environment: childEnvironment,
        onOutput: (channel, chunk) => {
          if (channel === "stdout") reader.feed(chunk);
        },
        args: [
          "exec",
          "--cd",
          workDir,
          "--skip-git-repo-check",
          ...(workspace === undefined ? [] : CODEX_NO_PROJECT_DOCS),
          ...(readsByRange ? largeInputReadArgs(gateway.url) : []),
          "--sandbox",
          "read-only",
          "--json",
          "--output-last-message",
          answerPath,
          "--color",
          "never",
          "-",
        ],
      });
    } finally {
      signal.removeEventListener("abort", relay);
    }
    reader.finish();
    recordProviderRun({
      provider: "openai",
      inputTokens,
      outputTokens,
      costUsd: null,
    });
    if (
      run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
    ) return harnessTeardownFault("CODEX", run.teardown);
    if (signal.aborted) return harnessCanceledOutcome(run.teardown);
    if (stop === undefined && run.timedOut) stop = "timeout";
    const answerText = await readFile(answerPath, "utf8").catch(() => "");
    if (stop === undefined && (run.code !== 0 || answerText.trim() === "")) {
      if (usageLimit) return codexQuotaFault(usageLimit);
      return codexHarnessFault(
        "CODEX_HARNESS_EXIT_NONZERO",
        run.code !== 0
          ? `codex exec exited with code ${run.code}.`
          : "codex exec finished without a final message.",
        502,
        false,
      );
    }
    let answer = answerText;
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
    const changed = await changedContextFault(context, CODEX_FREEFORM_NAMING);
    if (changed) return changed;
    return await freeformOutcome({
      assignment,
      publish: options.publishFor(assignment),
      signal,
      bytes: renderFreeformAnswer({ answer, stop, turns, limits: request }),
      answer,
      route: request.route,
      stop,
      limits: request,
      source: "codex-harness",
      extra: {
        codexVersion: versionProbe.version,
        telemetry: { tokens },
      },
    });
  } finally {
    await gateway?.close();
    await rm(dirs.root, { recursive: true }).catch(() => undefined);
  }
}

const LARGE_INPUT_TOKEN_VARIABLE = "BAKERY_TOOL_GATEWAY_TOKEN";

function largeInputReadArgs(url: string): string[] {
  const server = `mcp_servers.${TOOL_GATEWAY_SERVER_NAME}`;
  return [
    "--config",
    `${server}.url=${JSON.stringify(url)}`,
    "--config",
    `${server}.bearer_token_env_var=${
      JSON.stringify(LARGE_INPUT_TOKEN_VARIABLE)
    }`,
    "--config",
    `${server}.enabled_tools=${JSON.stringify([LARGE_INPUT_TOOL_NAME])}`,
  ];
}

const CODEX_MODEL_KEY_VARIABLES: ModelKeyVariables = {
  openai: "CODEX_API_KEY",
};

function codexCredentials(
  options: Pick<
    CodexHarnessOptions,
    "accountHomeFor" | "authSourceDir" | "readModelKey"
  >,
  destination: string,
  assignment: JobAssignment,
): Promise<HarnessCredentials> {
  const source = accountSourceDir(
    options.accountHomeFor,
    assignment,
    options.authSourceDir,
    "CODEX_HARNESS_AUTH_UNAVAILABLE",
  );
  return harnessCredentials({
    assignment,
    readModelKey: options.readModelKey,
    variables: CODEX_MODEL_KEY_VARIABLES,
    prepareNative: async () => prepareCodexAuth(await source(), destination),
    nativeSecrets: async () =>
      harnessCredentialSecrets(join(await source(), CODEX_AUTH_FILE)),
    unavailable: () =>
      harnessCredentialUnavailable(
        "CODEX",
        "Codex",
        "The Codex harness could not complete the bounded task",
      ),
    nativeUnavailableMessage: "CODEX_HARNESS_AUTH_UNAVAILABLE",
    nativeFailed: () =>
      codexHarnessFault(
        "CODEX_HARNESS_INPUT_INVALID",
        "Codex native authentication preparation was unavailable.",
        500,
        false,
      ),
  });
}

/**
 * Opt-in real harness executor. `harness.implement` runs the pinned
 * `codex exec` batch interface; every other action delegates to the wrapped
 * executor (the deterministic/native default). Production defaults stay on
 * the deterministic executor; this adapter activates only through explicit
 * configuration.
 */
export function createCodexHarnessExecutor(
  options: CodexHarnessOptions,
): WorkerExecutor {
  const inner = options.inner;
  // A single fixed repository cannot run two assignments concurrently: while
  // one bounded run stages and commits, another run's `add -A` would sweep
  // the first run's edits into its own commit. Overlapping claims are
  // rejected with a retryable fault, mirroring the spool/capacity codes.
  const harnessBusy = createHarnessBusyLatch(options.repository);
  const guard = harnessWorktreeGuard(options);
  return {
    supportedActions: [
      ...new Set([
        ...(inner?.supportedActions ?? CODEX_HARNESS_SUPPORTED_ACTIONS),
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
        CODEX_MODEL_KEY_VARIABLES,
      );
      if (metered !== null) return metered.secrets;
      const source = await redactionSourceDir(
        options.accountHomeFor,
        assignment,
        options.authSourceDir,
      );
      return await harnessCredentialSecrets(join(source, CODEX_AUTH_FILE));
    },
    readinessChecks: guard
      ? async () =>
        await harnessReadinessChecks(
          await inner?.readinessChecks?.() ?? [],
          guard,
          harnessBusy,
        )
      : inner?.readinessChecks?.bind(inner),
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
            executeCodexFreeform(
              given,
              signal,
              output,
              attempt,
              workspace,
            ),
        );
      }
      if (assignment.action === RPI_RESEARCH_ACTION) {
        // Research reads the shared repository, so it waits for and holds the
        // same latch an edit does: no edit runs in the tree while it reads.
        return harnessBusy.settled().then(() => {
          if (!harnessBusy.acquire()) {
            return Promise.resolve(
              codexHarnessFault(
                "CODEX_HARNESS_BUSY",
                "The Codex harness is already running one bounded assignment against this repository; retry later.",
                503,
                true,
              ),
            );
          }
          return (async () =>
            await executeRpiResearch(assignment, {
              worktree: await options.repositoryFor(assignment),
              failurePrefix: "CODEX_HARNESS",
              runFreeform: (derived, workspace) =>
                executeCodexFreeform(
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
        return executeRpiFreeform(
          assignment,
          (derived) => executeCodexFreeform(derived, signal, output, attempt),
          { designToolAvailable: options.designToolAvailable },
        );
      }
      if (!isHarnessEditAction(assignment.action)) {
        if (!inner) {
          return Promise.resolve(
            codexHarnessFault(
              "CODEX_HARNESS_ACTION_UNSUPPORTED",
              `The Codex harness supports only ${CODEX_ACTION} and ${HARNESS_REPAIR_ACTION}.`,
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
            codexHarnessFault(
              "CODEX_HARNESS_BUSY",
              "The Codex harness is already running one bounded assignment against this repository; retry later.",
              503,
              true,
            ),
          );
        }
        return withHarnessRestore(
          (restore) =>
            executeCodexHarness(assignment, signal, output, attempt, restore),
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

/**
 * The child environment for one Codex turn. Named and exported so a test can
 * assert what the adapter launches with; inlined, a mutant that dropped the
 * trace spread passed every test.
 */
export function codexChildEnvironment(
  dirs: { readonly home: string; readonly codexHome: string },
  assignment: { readonly traceparent?: string },
): Readonly<{ HOME: string; CODEX_HOME: string }> & Record<string, string> {
  return {
    HOME: dirs.home,
    CODEX_HOME: dirs.codexHome,
    // The harness continues the trace that caused this work.
    ...traceEnvironment(assignment),
  };
}

export type CodexJudgeOptions =
  & Pick<
    CodexHarnessOptions,
    | "accountHomeFor"
    | "authSourceDir"
    | "readModelKey"
    | "stateDir"
    | "codexExecutable"
    | "groupKillExecutable"
  >
  & Readonly<{ model?: string }>;

type CodexJudgeStream = {
  threadId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
};

export function createCodexJudgeTransport(
  options: CodexJudgeOptions,
): JudgeTransport {
  return async (call) => {
    const dirs = await codexAttemptDirectory(options, call.assignment);
    try {
      const credentials = await codexCredentials(
        options,
        dirs.codexHome,
        call.assignment,
      );
      if (!credentials.ok) {
        return {
          kind: "unavailable",
          reason: "Codex credentials are unavailable to the worker",
        };
      }
      const workDir = join(dirs.root, "work");
      await mkdir(workDir, { recursive: true, mode: 0o700 });
      const schemaPath = join(dirs.root, "answer-schema.json");
      const answerPath = join(dirs.root, "answer.json");
      await writeFile(schemaPath, JSON.stringify(call.answerSchema));
      const stream: CodexJudgeStream = {
        threadId: null,
        inputTokens: null,
        outputTokens: null,
      };
      const reader = createJsonlReader((record) => {
        if (
          record.type === "thread.started" &&
          typeof record.thread_id === "string"
        ) stream.threadId = record.thread_id;
        if (
          record.type === "turn.completed" && record.usage !== null &&
          typeof record.usage === "object"
        ) {
          const usage = record.usage as Record<string, unknown>;
          stream.inputTokens = addTokens(stream.inputTokens, [
            usage.input_tokens,
          ]);
          stream.outputTokens = addTokens(stream.outputTokens, [
            usage.output_tokens,
          ]);
        }
      });
      const model = call.assignment.billing?.model ?? call.model ??
        options.model;
      const run = await runBoundedHarness({
        executable: options.codexExecutable ?? "codex",
        cwd: workDir,
        prompt: call.prompt,
        timeLimitMs: call.timeLimitMs,
        signal: call.signal,
        output: undefined,
        groupKillExecutable: options.groupKillExecutable,
        environment: {
          ...codexChildEnvironment(dirs, call.assignment),
          ...credentials.environment,
        },
        onOutput: (channel, chunk) => {
          if (channel === "stdout") reader.feed(chunk);
        },
        args: [
          "exec",
          "--cd",
          workDir,
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "--json",
          "--output-schema",
          schemaPath,
          "--output-last-message",
          answerPath,
          "--color",
          "never",
          ...(model ? ["--model", model] : []),
          "-",
        ],
      });
      reader.finish();
      recordProviderRun({
        provider: "openai",
        model,
        inputTokens: stream.inputTokens,
        outputTokens: stream.outputTokens,
        costUsd: null,
      });
      if (call.signal.aborted) return { kind: "canceled" };
      if (run.timedOut) return { kind: "timeout" };
      const usage: JudgeCallUsage = {
        providerCallId: stream.threadId ?? call.assignment.attemptId,
        inputTokens: stream.inputTokens,
        outputTokens: stream.outputTokens,
        costUsd: null,
      };
      if (
        run.teardown !== "not-needed" && run.teardown.status === "unconfirmed"
      ) {
        return {
          kind: "failed",
          reason: "the codex process could not be confirmed stopped",
          usage,
        };
      }
      if (run.code !== 0) {
        return {
          kind: "failed",
          reason: `codex exited with code ${run.code}`,
          usage,
        };
      }
      const text = await readFile(answerPath, "utf8").catch(() => "");
      try {
        return { kind: "answered", answer: JSON.parse(text), usage };
      } catch {
        return {
          kind: "failed",
          reason: "codex finished without a JSON answer",
          usage,
        };
      }
    } finally {
      await rm(dirs.root, { recursive: true }).catch(() => undefined);
    }
  };
}
