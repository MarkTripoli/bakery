import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNotFound } from "@bakery/config/process";
import { MERGE_CONFLICT_FILE_LIMITS } from "../../../packages/contracts/src/merge-conflict-limits.ts";
import { RepositoryExecutionContextSchema } from "../../../packages/contracts/src/repository-inspection.ts";
import { WorkerRequestError } from "./client.ts";
import {
  boundedNativeDiagnostic,
  enforceWorkerFixedPolicy,
  type ExecutionOutcome,
  type WorkerExecutor,
} from "./executor.ts";
import {
  BAKERY_COMMITTER,
  type BaseBundleReader,
  baseSupplierFor,
  HARNESS_BUNDLE_MEDIA_TYPE,
  harnessBundleFits,
  harnessCanceledOutcome,
  harnessFault,
  type MergeBaseReader,
  mergeBaseSupplierFor,
  mergeTreeTakesMergeBase,
  runHarnessGit,
  sha256Hex,
  supplyMissingCommit,
} from "./harness-common.ts";
import { type PublishArtifact, publishFailureOutcome } from "./task-brief.ts";
import type { JobAssignment } from "./types.ts";

export const MERGE_TARGET_ACTION = "delivery.merge_target";

export const MERGE_TARGET_MESSAGE =
  "chore: merge the target branch into the run branch";

export const MERGED_TARGET_REFS = "refs/bakery/merged-target/";

const BUNDLE_REF = "refs/bakery/candidate";
const FAULT_TITLE = "The target branch could not be merged";
const SHA = /^[0-9a-f]{40}$/;

export type TargetHeadReader = (
  assignment: JobAssignment,
  destination: string,
  signal?: AbortSignal,
) => Promise<string | null>;

export type MergeTargetOptions = {
  readonly repository: string;
  readonly readTargetHead: TargetHeadReader;
  readonly readBaseBundle?: BaseBundleReader;
  readonly readMergeBase?: MergeBaseReader;
  readonly publishFor: (assignment: JobAssignment) => PublishArtifact;
};

type MergeRequest = {
  readonly repositoryId: string;
  readonly headSha: string;
  readonly pinnedSha: string | null;
};

function refusal(
  code: string,
  detail: string,
  status = 409,
  retryable = true,
): ExecutionOutcome {
  return harnessFault(code, detail, status, retryable, FAULT_TITLE);
}

class MergeRefused extends Error {
  readonly outcome: ExecutionOutcome;

  constructor(outcome: ExecutionOutcome) {
    super("MERGE_TARGET_REFUSED");
    this.outcome = outcome;
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const ran = await runHarnessGit(cwd, args);
  if (ran.code !== 0) {
    throw new MergeRefused(refusal(
      "MERGE_TARGET_GIT_FAILED",
      `git ${
        args.find((arg) => !arg.startsWith("-") && !arg.includes("="))
      } failed: ${boundedNativeDiagnostic(ran.stderr)}`,
      500,
    ));
  }
  return new TextDecoder().decode(ran.stdout).trim();
}

async function succeeds(
  cwd: string,
  args: readonly string[],
): Promise<boolean> {
  return (await runHarnessGit(cwd, args)).code === 0;
}

function readRequest(assignment: JobAssignment): MergeRequest | null {
  const input = assignment.input !== null &&
      typeof assignment.input === "object" && !Array.isArray(assignment.input)
    ? assignment.input as Record<string, unknown>
    : {};
  const profile = RepositoryExecutionContextSchema.safeParse(
    input.repositoryProfile,
  );
  const { headSha } = input;
  if (typeof headSha !== "string" || !SHA.test(headSha)) return null;
  if (!profile.success) return null;
  return {
    repositoryId: profile.data.repositoryId,
    headSha,
    pinnedSha: profile.data.baseSha,
  };
}

async function supplyRunHead(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  headSha: string,
): Promise<void> {
  const missing = await supplyMissingCommit(
    options.repository,
    headSha,
    baseSupplierFor(options.readBaseBundle, assignment),
  );
  if (missing !== null) {
    throw new MergeRefused(refusal(
      "MERGE_TARGET_REVISION_UNAVAILABLE",
      `This machine could not get the run's commit ${headSha}: ${missing}.`,
    ));
  }
}

function targetHeadUnavailable(cause: string): MergeRefused {
  return new MergeRefused(refusal(
    "MERGE_TARGET_HEAD_UNAVAILABLE",
    `This machine could not get the target branch head: ${cause}.`,
  ));
}

function refuseUnreadTargetHead(error: unknown, signal: AbortSignal): never {
  if (signal.aborted || !(error instanceof WorkerRequestError)) throw error;
  throw targetHeadUnavailable(
    error.reason === undefined ? error.code : `${error.code}: ${error.reason}`,
  );
}

async function supplyTargetHead(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  signal: AbortSignal,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-target-"));
  try {
    const bundle = join(directory, "target.bundle");
    const targetSha = await options.readTargetHead(assignment, bundle, signal)
      .catch((error: unknown) => refuseUnreadTargetHead(error, signal));
    const missing = targetSha === null
      ? "there is no worker session to ask with"
      : await supplyMissingCommit(
        options.repository,
        targetSha,
        async (_wanted, destination) => {
          await copyFile(bundle, destination);
          return true;
        },
      );
    if (targetSha === null || missing !== null) {
      throw targetHeadUnavailable(String(missing));
    }
    return targetSha;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function supplyServerMergeBase(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  headSha: string,
): Promise<string | null> {
  const read = mergeBaseSupplierFor(options.readMergeBase, assignment);
  const mergeBase = await read?.(headSha).catch(() => null) ?? null;
  if (mergeBase === null) return null;
  const missing = await supplyMissingCommit(
    options.repository,
    mergeBase,
    baseSupplierFor(options.readBaseBundle, assignment),
  );
  return missing === null ? mergeBase : null;
}

async function explicitMergeBase(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  request: MergeRequest,
  targetSha: string,
): Promise<string | null> {
  const { repository } = options;
  if (await succeeds(repository, ["merge-base", request.headSha, targetSha])) {
    return null;
  }
  const { pinnedSha } = request;
  if (
    pinnedSha !== null && await succeeds(repository, [
      "merge-base",
      "--is-ancestor",
      pinnedSha,
      request.headSha,
    ])
  ) return pinnedSha;
  const served = await supplyServerMergeBase(
    options,
    assignment,
    request.headSha,
  );
  if (served !== null) return served;
  throw new MergeRefused(refusal(
    "MERGE_TARGET_BASE_UNKNOWN",
    "This machine's copy has no shared history with the target branch, the run's commit does not contain its pinned base and the server supplied no merge base, so there is nothing to merge from.",
  ));
}

function boundedPath(path: string): string {
  const { pathCharacters } = MERGE_CONFLICT_FILE_LIMITS;
  if (path.length <= pathCharacters) return path;
  const kept = path.slice(0, pathCharacters - 1)
    .replace(/[\uD800-\uDBFF]$/, "");
  return `${kept}…`;
}

export function listedConflicts(files: readonly string[]): {
  conflictingFiles: string[];
  omittedConflictingFiles: number;
} {
  const listed: string[] = [];
  let characters = 0;
  for (const path of files.map(boundedPath)) {
    characters += path.length;
    if (
      listed.length === MERGE_CONFLICT_FILE_LIMITS.files ||
      characters > MERGE_CONFLICT_FILE_LIMITS.listedCharacters
    ) break;
    listed.push(path);
  }
  return {
    conflictingFiles: listed,
    omittedConflictingFiles: files.length - listed.length,
  };
}

type MergedTree =
  | { readonly tree: string }
  | { readonly conflicts: readonly string[] };

async function mergedTree(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  request: MergeRequest,
  targetSha: string,
): Promise<MergedTree> {
  const { repository } = options;
  const mergeBase = await explicitMergeBase(
    options,
    assignment,
    request,
    targetSha,
  );
  const ran = await runHarnessGit(repository, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    ...(mergeBase === null ? [] : [`--merge-base=${mergeBase}`]),
    request.headSha,
    targetSha,
  ]);
  const [tree = "", ...files] = new TextDecoder().decode(ran.stdout)
    .split("\0").filter((part) => part !== "");
  if (ran.code === 0) return { tree };
  if (ran.code === 1 && files.length > 0) return { conflicts: files };
  const version = await git(repository, ["version"]);
  throw new MergeRefused(
    mergeBase !== null && !mergeTreeTakesMergeBase(version)
      ? refusal(
        "MERGE_TARGET_GIT_TOO_OLD",
        `${version} is older than 2.40, so this machine cannot merge on a shallow copy; update git there.`,
      )
      : refusal(
        "MERGE_TARGET_GIT_FAILED",
        `git merge-tree failed: ${boundedNativeDiagnostic(ran.stderr)}`,
        500,
      ),
  );
}

async function renderMergeBundle(
  repository: string,
  merged: string,
  parents: readonly string[],
): Promise<Uint8Array> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-merge-"));
  try {
    const common = await git(repository, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const scratch = join(directory, "scratch.git");
    await git(directory, ["init", "--bare", "--quiet", scratch]);
    await writeFile(
      join(scratch, "objects", "info", "alternates"),
      `${join(common, "objects")}\n`,
    );
    await copyFile(join(common, "shallow"), join(scratch, "shallow")).catch(
      (error: unknown) => {
        if (!isNotFound(error)) throw error;
      },
    );
    await git(scratch, ["update-ref", BUNDLE_REF, merged]);
    const file = join(directory, "merge.bundle");
    await git(scratch, [
      "bundle",
      "create",
      file,
      BUNDLE_REF,
      ...parents.map((parent) => `^${parent}`),
    ]);
    return new Uint8Array(await readFile(file));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function publishMerge(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  signal: AbortSignal,
  commits: { merged: string; previous: string; target: string },
): Promise<void> {
  const bytes = await renderMergeBundle(options.repository, commits.merged, [
    commits.previous,
    commits.target,
  ]);
  if (!harnessBundleFits(bytes.byteLength)) {
    throw new MergeRefused(refusal(
      "MERGE_TARGET_BUNDLE_TOO_LARGE",
      "The merge does not fit one bundle, so nothing was published.",
      422,
      false,
    ));
  }
  const published = await options.publishFor(assignment)({
    idempotencyKey: `bundle:${assignment.jobId}:${assignment.fence}`,
    artifactType: "other",
    mediaType: HARNESS_BUNDLE_MEDIA_TYPE,
    name: `merge-target-${assignment.jobId}.bundle`,
    bytes,
    subjectHeadSha: commits.merged,
    subjectBaseSha: commits.previous,
    metadata: { source: MERGE_TARGET_ACTION, immutable: true },
  }, signal).catch((error: unknown) => {
    throw new MergeRefused(publishFailureOutcome(error, signal));
  });
  if (published.sha256 !== await sha256Hex(bytes)) {
    throw new MergeRefused(refusal(
      "MERGE_TARGET_ARTIFACT_DIGEST_MISMATCH",
      "The published bundle digest differs from the rendered bytes.",
      500,
      false,
    ));
  }
}

export async function mergeTarget(
  options: MergeTargetOptions,
  assignment: JobAssignment,
  signal: AbortSignal,
): Promise<ExecutionOutcome> {
  await enforceWorkerFixedPolicy(assignment);
  const request = readRequest(assignment);
  if (request === null) {
    return refusal(
      "MERGE_TARGET_INPUT_INVALID",
      "The job needs a full headSha and a repository profile.",
      422,
      false,
    );
  }
  const { repository } = options;
  const { repositoryId, headSha } = request;
  try {
    await supplyRunHead(options, assignment, headSha);
    const targetSha = await supplyTargetHead(options, assignment, signal);
    const completed = (
      mergedHead: string,
      conflicts: readonly string[] = [],
    ): ExecutionOutcome => ({
      status: "completed",
      result: {
        repositoryId,
        headSha: mergedHead,
        previousHeadSha: headSha,
        targetSha,
        changed: mergedHead !== headSha,
        ...listedConflicts(conflicts),
      },
    });
    const contained = await succeeds(repository, [
      "merge-base",
      "--is-ancestor",
      targetSha,
      headSha,
    ]);
    if (contained) return completed(headSha);
    const merge = await mergedTree(options, assignment, request, targetSha);
    if ("conflicts" in merge) return completed(headSha, merge.conflicts);
    const { tree } = merge;
    if (tree === await git(repository, ["rev-parse", `${headSha}^{tree}`])) {
      return completed(headSha);
    }
    if (signal.aborted) return harnessCanceledOutcome("not-needed");
    const merged = await git(repository, [
      ...BAKERY_COMMITTER,
      "commit-tree",
      tree,
      "-p",
      headSha,
      "-p",
      targetSha,
      "-m",
      MERGE_TARGET_MESSAGE,
    ]);
    await git(repository, [
      "update-ref",
      `${MERGED_TARGET_REFS}${assignment.jobId}`,
      merged,
    ]);
    await publishMerge(options, assignment, signal, {
      merged,
      previous: headSha,
      target: targetSha,
    });
    return completed(merged);
  } catch (error) {
    if (error instanceof MergeRefused) return error.outcome;
    throw error;
  }
}

export function createMergeTargetExecutor(
  inner: WorkerExecutor,
  options: MergeTargetOptions,
): WorkerExecutor {
  return {
    supportedActions: [
      ...new Set([...(inner.supportedActions ?? []), MERGE_TARGET_ACTION]),
    ],
    capturesNativeOutput: inner.capturesNativeOutput ?? true,
    initialize: inner.initialize?.bind(inner),
    readinessChecks: inner.readinessChecks?.bind(inner),
    control: inner.control?.bind(inner),
    credentialRedactionSecrets: inner.credentialRedactionSecrets?.bind(inner),
    attemptEnded: inner.attemptEnded?.bind(inner),
    execute(assignment, signal, output, preparedSkills) {
      return assignment.action === MERGE_TARGET_ACTION
        ? mergeTarget(options, assignment, signal)
        : inner.execute(assignment, signal, output, preparedSkills);
    },
  };
}
