import { BAKERY_COMMITTER, runHarnessGit } from "./harness-common.ts";

const MERGE_TARGET_MESSAGE = "Merge the target branch into the run branch";

export type MergeTargetOutcome =
  | { readonly kind: "current"; readonly headSha: string }
  | { readonly kind: "merged"; readonly headSha: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] };

export type MergeTargetRequest = Readonly<{
  repository: string;
  headSha: string;
  targetSha: string;
  suppliedMergeBase?: string;
}>;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function gitFailure(command: string, stderr: Uint8Array): Error {
  return new Error(
    `MERGE_TARGET_FAILED: git ${command}: ${decode(stderr).trim()}`,
  );
}

async function targetIsInHead(
  { repository, headSha, targetSha }: MergeTargetRequest,
): Promise<boolean> {
  const ancestry = await runHarnessGit(repository, [
    "merge-base",
    "--is-ancestor",
    targetSha,
    headSha,
  ]);
  return ancestry.code === 0;
}

async function mergeBaseArguments(
  { repository, headSha, targetSha, suppliedMergeBase }: MergeTargetRequest,
): Promise<readonly string[]> {
  const local = await runHarnessGit(repository, [
    "merge-base",
    headSha,
    targetSha,
  ]);
  return local.code === 0 || suppliedMergeBase === undefined
    ? []
    : [`--merge-base=${suppliedMergeBase}`];
}

async function commitMergedTree(
  { repository, headSha, targetSha }: MergeTargetRequest,
  tree: string,
): Promise<string> {
  const commit = await runHarnessGit(repository, [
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
  if (commit.code !== 0) throw gitFailure("commit-tree", commit.stderr);
  return decode(commit.stdout).trim();
}

export async function mergeTarget(
  request: MergeTargetRequest,
): Promise<MergeTargetOutcome> {
  if (await targetIsInHead(request)) {
    return { kind: "current", headSha: request.headSha };
  }
  const merged = await runHarnessGit(request.repository, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    ...await mergeBaseArguments(request),
    request.headSha,
    request.targetSha,
  ]);
  const [tree, ...files] = decode(merged.stdout).split("\0").filter(Boolean);
  if (tree === undefined || (merged.code !== 0 && merged.code !== 1)) {
    throw gitFailure("merge-tree", merged.stderr);
  }
  return merged.code === 1
    ? { kind: "conflict", files }
    : { kind: "merged", headSha: await commitMergedTree(request, tree) };
}
