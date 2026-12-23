import { isGitBranchName } from "@bakery/contracts/continued-pull-request";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  type ConnectedRepositoryDependencies,
  type ConnectedSource,
  fetchConnectedSnapshot,
  openConnectedSource,
  prepareConnectedSource,
} from "./connected-source.ts";

export type StartBranchRequest = Readonly<{
  executionMode: string;
  startFresh?: boolean;
  startBranch?: string;
  startSha?: string;
}>;

export type ResolvedStartBranch = Readonly<{
  repositoryId: string;
  branch: string;
  startSha: string;
  headSha: string;
}>;

export type StartBranchScope = Readonly<{
  organizationId: string;
  applicationId: string;
  repositoryId: string;
}>;

const FULL_SHA = /^[0-9a-f]{40}$/;

function refuse(
  field: "startBranch" | "startSha",
  code: string,
  message: string,
): never {
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: { issues: [{ path: [field], code, message }] },
  });
}

export function startBranchUnverifiable(): never {
  throw new StandardError({
    code: "DEPENDENCY_UNAVAILABLE",
    params: { reason: "start_branch_unverifiable" },
  });
}

export function assertStartBranchRequest(input: StartBranchRequest): void {
  const { startBranch, startSha } = input;
  if (startBranch === undefined && startSha === undefined) return;
  const field = startBranch === undefined ? "startSha" : "startBranch";
  if (input.executionMode !== "repository") {
    refuse(
      field,
      "start_branch_needs_repository",
      "Only a repository run can start from a branch.",
    );
  }
  if (input.startFresh === true) {
    refuse(
      field,
      "start_branch_conflicts_with_start_fresh",
      "A run cannot start both fresh and from a branch.",
    );
  }
  if (startBranch === undefined) {
    refuse(
      "startSha",
      "start_sha_needs_branch",
      "Name the branch that holds the commit.",
    );
  }
  if (startSha !== undefined && !FULL_SHA.test(startSha)) {
    refuse(
      "startSha",
      "start_sha_invalid",
      "Give the full commit id as 40 lowercase hex characters.",
    );
  }
  if (!isGitBranchName(startBranch)) {
    refuse(
      "startBranch",
      "branch_name_invalid",
      "This is not a branch name Git accepts.",
    );
  }
}

async function headOfBranch(
  source: ConnectedSource,
  connected: ConnectedRepositoryDependencies,
  scope: StartBranchScope,
  branch: string,
  signal: AbortSignal,
): Promise<string> {
  const snapshot = await fetchConnectedSnapshot(
    source,
    connected,
    scope,
    signal,
    branch,
  );
  await snapshot.cleanup();
  return snapshot.snapshotSha;
}

async function assertOnBranch(
  source: ConnectedSource,
  connected: ConnectedRepositoryDependencies,
  commits: { base: string; head: string },
  signal: AbortSignal,
): Promise<void> {
  if (connected.readMergeBase === undefined) startBranchUnverifiable();
  const mergeBase = await connected.readMergeBase(
    { token: source.token, owner: source.row.owner, name: source.row.name },
    commits,
    signal,
  );
  if (mergeBase !== commits.base) {
    refuse(
      "startSha",
      "start_sha_not_on_branch",
      "The named branch does not contain this commit.",
    );
  }
}

export async function prepareStartBranch(
  transaction: PgTransactionClient,
  connected: ConnectedRepositoryDependencies | undefined,
  scope: StartBranchScope,
  input: StartBranchRequest & Readonly<{ startBranch: string }>,
  signal: AbortSignal,
): Promise<() => Promise<ResolvedStartBranch>> {
  if (connected === undefined) startBranchUnverifiable();
  const prepared = await prepareConnectedSource(transaction, connected, scope)
    .catch((error: unknown) => {
      if (
        error instanceof StandardError &&
        error.params?.reason === "source_unreadable"
      ) startBranchUnverifiable();
      throw error;
    });
  const branch = input.startBranch;
  if (branch === prepared.row.defaultBranch) {
    refuse(
      "startBranch",
      "start_branch_is_default",
      "A run already starts from the default branch; name another one.",
    );
  }
  return async () => {
    const source = await openConnectedSource(prepared, signal);
    const headSha = await headOfBranch(
      source,
      connected,
      scope,
      branch,
      signal,
    );
    const startSha = input.startSha ?? headSha;
    if (startSha !== headSha) {
      await assertOnBranch(
        source,
        connected,
        { base: startSha, head: headSha },
        signal,
      );
    }
    return { repositoryId: scope.repositoryId, branch, startSha, headSha };
  };
}
