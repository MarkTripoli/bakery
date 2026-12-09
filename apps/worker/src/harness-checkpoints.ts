import { createHash } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ArtifactRef } from "./client.ts";
import { runHarnessGit } from "./harness-common.ts";
import { secretNeedleVariants } from "./native-output.ts";
import type { PublishArtifact } from "./task-brief.ts";
import type { JobAssignment } from "./types.ts";
import { MAX_ARTIFACT_BYTES } from "../../../packages/contracts/src/catalog-literals.ts";

export type HarnessCheckpointOptions = {
  readonly assignment: JobAssignment;
  readonly repository: string;
  readonly baseSha: string;
  readonly publish: PublishArtifact;
  readonly source: string;
  readonly secrets: () => readonly string[];
  readonly signal: AbortSignal;
};

export type HarnessCheckpoints = {
  readonly request: () => void;
  readonly settle: () => Promise<void>;
};

export const CHECKPOINT_EDIT_TOOLS: ReadonlySet<string> = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
  "Bash",
]);

export const CHECKPOINT_EVERY_MS = 15_000;

export function liveChangesArtifactName(
  jobId: string,
  fence: string | number,
): string {
  return `live-changes-${jobId}-${fence}.diff`;
}

export function harnessCheckpoints(
  options: HarnessCheckpointOptions,
): HarnessCheckpoints {
  let chain: Promise<void> = Promise.resolve();
  let queued = false;
  let stopped = false;
  let step = 0;
  let parent: ArtifactRef | undefined;
  let lastDigest: string | undefined;
  const { jobId, fence } = options.assignment;

  const publishCheckpoint = async () => {
    queued = false;
    if (stopped || options.signal.aborted) return;
    const patch = await workingTreePatch(options.repository, options.baseSha);
    if (patch === null || patch.length === 0) return;
    if (patch.length > MAX_ARTIFACT_BYTES) return;
    if (holdsSecret(patch, options.secrets())) {
      stopped = true;
      return;
    }
    const digest = createHash("sha256").update(patch).digest("hex");
    if (digest === lastDigest) return;
    const next = step + 1;
    parent = await options.publish({
      idempotencyKey: `patch-checkpoint:${jobId}:${fence}:${next}`,
      artifactType: "patch",
      mediaType: "text/x-diff",
      name: liveChangesArtifactName(jobId, fence),
      bytes: patch,
      subjectBaseSha: options.baseSha,
      metadata: { source: options.source, checkpoint: next },
      ...(parent === undefined ? {} : { parentVersionId: parent.versionId }),
    }, options.signal);
    step = next;
    lastDigest = digest;
  };

  return {
    request() {
      if (queued || stopped) return;
      queued = true;
      chain = chain.then(publishCheckpoint).catch(() => {
        stopped = true;
      });
    },
    settle() {
      stopped = true;
      return chain;
    },
  };
}

export async function checkpointWhile<T>(
  checkpoints: HarnessCheckpoints,
  everyMs: number,
  work: () => Promise<T>,
): Promise<T> {
  const timer = setInterval(checkpoints.request, everyMs);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    await checkpoints.settle();
  }
}

function holdsSecret(patch: Uint8Array, secrets: readonly string[]): boolean {
  const text = new TextDecoder("latin1").decode(patch);
  const encoder = new TextEncoder();
  return secretNeedleVariants(secrets).some((needle) =>
    needle.length > 0 &&
    text.includes(new TextDecoder("latin1").decode(encoder.encode(needle)))
  );
}

async function workingTreePatch(
  repository: string,
  baseSha: string,
): Promise<Uint8Array | null> {
  const indexPath = await runHarnessGit(repository, [
    "rev-parse",
    "--git-path",
    "index",
  ]);
  if (indexPath.code !== 0) return null;
  const scratch = await mkdtemp(join(tmpdir(), "bakery-checkpoint-"));
  try {
    const index = join(scratch, "index");
    await copyFile(
      resolve(repository, new TextDecoder().decode(indexPath.stdout).trim()),
      index,
    );
    const env = { GIT_INDEX_FILE: index };
    const staged = await runHarnessGit(repository, ["add", "-A"], { env });
    if (staged.code !== 0) return null;
    const diff = await runHarnessGit(repository, [
      "diff",
      "--cached",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      baseSha,
    ], { env });
    return diff.code === 0 ? diff.stdout : null;
  } catch {
    return null;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
