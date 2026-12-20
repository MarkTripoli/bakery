import { readdir } from "node:fs/promises";
import {
  addWorktree,
  ATTEMPT_WORKTREE_LIMITS,
  type AttemptLayout,
  type AttemptScope,
  type AttemptWorktreeOptions,
  prepareAttemptRoot,
  removeAttempt,
  removeEscapingSymlinks,
  sweepAttempts,
  UnaddressableCheckoutName,
  worktreeState,
} from "./attempt-worktree.ts";
import { CHECK_REVISION_PATTERN } from "../../../packages/contracts/src/check-evidence.ts";
import type { ExecutionOutcome } from "./executor.ts";
import {
  harnessFault,
  type PinnedBaseSupplier,
  supplyMissingCommit,
} from "./harness-common.ts";
import { provenCanceledOutcome } from "./task-brief.ts";
import type { JobAssignment, JsonValue } from "./types.ts";

export const FREEFORM_CHECKOUT_SCOPE: AttemptScope = Object.freeze({
  directory: "freeform-checkouts",
  unsafeRootCode: "FREEFORM_CHECKOUT_ROOT_UNSAFE",
});

export type FreeformCheckoutHost = Readonly<{
  repository: () => Promise<string>;
  stateDir: string | undefined;
  supplyRevision?: PinnedBaseSupplier;
}>;

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const TITLE = "The step could not read the code it reviews";

function fault(
  code: string,
  detail: string,
  status: number,
  retryable: boolean,
): ExecutionOutcome {
  return harnessFault(code, detail, status, retryable, TITLE);
}

async function checkoutIsListable(worktree: string): Promise<boolean> {
  try {
    const entries = await readdir(worktree);
    return entries.some((name) => name !== ".git");
  } catch {
    return false;
  }
}

export async function sweepFreeformCheckouts(
  repository: string | undefined,
  stateDir: string | undefined,
): Promise<void> {
  if (repository === undefined || stateDir === undefined) return;
  await sweepAttempts({ repository, stateDir }, FREEFORM_CHECKOUT_SCOPE);
}

async function inCheckout(
  assignment: JobAssignment,
  revision: string,
  host: FreeformCheckoutHost,
  signal: AbortSignal,
  run: (workspace: string) => Promise<ExecutionOutcome>,
  tolerateChanges = false,
): Promise<ExecutionOutcome> {
  if (
    host.stateDir === undefined || !SAFE_SEGMENT.test(assignment.attemptId)
  ) {
    return fault(
      "FREEFORM_CHECKOUT_UNAVAILABLE",
      "This worker has no private state directory for a read-only checkout; no model started.",
      500,
      false,
    );
  }
  const attempt: AttemptWorktreeOptions = {
    repository: await host.repository(),
    stateDir: host.stateDir,
  };
  const layout: AttemptLayout = await prepareAttemptRoot(
    attempt,
    FREEFORM_CHECKOUT_SCOPE,
    assignment.attemptId,
  );
  let added = false;
  try {
    const missing = await supplyMissingCommit(
      attempt.repository,
      revision,
      host.supplyRevision,
    );
    const worktree = await addWorktree(attempt, layout, revision, signal);
    added = worktree.added;
    if (worktree.state === "aborted") return provenCanceledOutcome();
    if (worktree.state === "unavailable") {
      return fault(
        "FREEFORM_CHECKOUT_REVISION_UNAVAILABLE",
        missing === null
          ? "The commit to read could not be checked out of the harness repository; no model started."
          : `This machine does not have commit ${
            revision.slice(0, 12)
          } and the server did not supply it (${missing}); no model started.`,
        422,
        false,
      );
    }
    try {
      await removeEscapingSymlinks(layout.worktree);
    } catch (error) {
      return error instanceof UnaddressableCheckoutName
        ? fault(
          "FREEFORM_CHECKOUT_UNSAFE",
          "The checkout holds a name that is not valid UTF-8 or contains U+FFFD, so its links cannot be checked; no model started.",
          422,
          false,
        )
        : fault(
          "FREEFORM_CHECKOUT_UNAVAILABLE",
          "The checkout could not be made safe to read; no model started.",
          503,
          true,
        );
    }
    if (!await checkoutIsListable(layout.worktree)) {
      return fault(
        "FREEFORM_CHECKOUT_UNREADABLE",
        `No readable task repository at base commit ${revision}; no model started.`,
        422,
        false,
      );
    }
    const gitMs = ATTEMPT_WORKTREE_LIMITS.gitMs;
    const before = await worktreeState(layout.worktree, gitMs);
    if (before === undefined) {
      return fault(
        "FREEFORM_CHECKOUT_UNAVAILABLE",
        "The checkout state could not be verified; no model started.",
        503,
        true,
      );
    }
    const outcome = await run(layout.worktree);
    return tolerateChanges ||
        await worktreeState(layout.worktree, gitMs) === before
      ? outcome
      : fault(
        "FREEFORM_CHECKOUT_CHANGED",
        "The read-only session left changes in the checkout, so its answer is not reported.",
        502,
        false,
      );
  } finally {
    await removeAttempt(attempt, layout, added);
  }
}

export async function withWritableCheckout(
  assignment: JobAssignment,
  revision: string,
  host: FreeformCheckoutHost,
  signal: AbortSignal,
  run: (workspace: string) => Promise<ExecutionOutcome>,
): Promise<ExecutionOutcome> {
  if (!CHECK_REVISION_PATTERN.test(revision)) {
    return fault(
      "FREEFORM_CHECKOUT_REVISION_UNAVAILABLE",
      "The preview names no valid commit to check out; the command did not start.",
      422,
      false,
    );
  }
  return await inCheckout(assignment, revision, host, signal, run, true);
}

function field(value: JsonValue | undefined, key: string) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value[key]
    : undefined;
}

export async function withFreeformWorkspace(
  assignment: JobAssignment,
  host: FreeformCheckoutHost,
  signal: AbortSignal,
  run: (workspace: string | undefined) => Promise<ExecutionOutcome>,
): Promise<ExecutionOutcome> {
  if (field(assignment.input, "repositoryId") === undefined) {
    return await run(undefined);
  }
  const revision = field(assignment.input, "revision") ??
    field(field(assignment.input, "repositoryProfile"), "baseSha");
  if (typeof revision !== "string" || !CHECK_REVISION_PATTERN.test(revision)) {
    return fault(
      "FREEFORM_CHECKOUT_REVISION_UNAVAILABLE",
      "The step names a repository but no commit to read; no model started.",
      422,
      false,
    );
  }
  return await inCheckout(assignment, revision, host, signal, run);
}
