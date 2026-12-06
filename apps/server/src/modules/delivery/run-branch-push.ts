export type RunBranchPushRequest = Readonly<{
  bundleBytes: Uint8Array;
  headSha: string;
  branch: string;
  remoteUrl: string;
  token: string;
}>;

export type RunBranchRefusal =
  | "RUN_BUNDLE_TIPS_MISMATCH"
  | "RUN_BUNDLE_BASE_MISSING"
  | "RUN_BRANCH_EXISTS";

export type RunBranchPushResult =
  | { readonly kind: "pushed" }
  | { readonly kind: "already_pushed" }
  | { readonly kind: "refused"; readonly code: RunBranchRefusal }
  | { readonly kind: "unavailable" };

export type GitCommandResult = Readonly<{
  code: number;
  stdout: Uint8Array;
}>;

export type GitCommandRunner = (
  args: readonly string[],
  options: Readonly<{ cwd: string; env: Readonly<Record<string, string>> }>,
) => Promise<GitCommandResult>;

export type RunBranchPushDependencies = Readonly<{
  runGit?: GitCommandRunner;
  makeTempDir?: () => Promise<string>;
}>;

export const RUN_BRANCH_TOKEN_ENV = "BAKERY_PUSH_TOKEN";

const GIT_COMMAND_DEADLINE_MS = 120_000;

const CANDIDATE_REF = "refs/bakery/candidate";

const CREDENTIAL_HELPER =
  `!f() { echo username=x-access-token; echo "password=$${RUN_BRANCH_TOKEN_ENV}"; }; f`;

const SHA = /^[0-9a-f]{40}$/;

export const defaultGitCommandRunner: GitCommandRunner = async (
  args,
  options,
) => {
  const output = await new Command("git", {
    args: [...args],
    cwd: options.cwd,
    env: { ...options.env },
    clearEnv: true,
    stdin: "null",
    stdout: "piped",
    stderr: "null",
    signal: AbortSignal.timeout(GIT_COMMAND_DEADLINE_MS),
  }).output();
  return { code: output.code, stdout: output.stdout };
};

export function bundlePrerequisites(bundle: Uint8Array): string[] | null {
  const text = new TextDecoder("latin1").decode(
    bundle.subarray(0, Math.min(bundle.byteLength, 1 << 20)),
  );
  const lines = text.split("\n");
  if (!/^# v[23] git bundle$/.test(lines[0] ?? "")) return null;
  const prerequisites: string[] = [];
  for (const line of lines.slice(1)) {
    if (line === "") return prerequisites;
    if (line.startsWith("@")) continue;
    if (line.startsWith("-")) {
      const sha = line.slice(1, 41);
      if (!SHA.test(sha)) return null;
      prerequisites.push(sha);
    }
  }
  return null;
}

function parseHeads(stdout: Uint8Array): { sha: string; ref: string }[] {
  return new TextDecoder().decode(stdout).split("\n").filter(Boolean).map(
    (line) => {
      const [sha = "", ref = ""] = line.split(" ");
      return { sha, ref };
    },
  );
}

function childEnvironment(home: string, token: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ALLOW_PROTOCOL: "https:file",
    [RUN_BRANCH_TOKEN_ENV]: token,
  };
}

function withCredentialHelper(args: readonly string[]): string[] {
  return [
    "-c",
    "credential.helper=",
    "-c",
    `credential.helper=${CREDENTIAL_HELPER}`,
    ...args,
  ];
}

async function remoteBranchSha(
  git: (args: readonly string[]) => Promise<GitCommandResult>,
  remoteUrl: string,
  branch: string,
): Promise<string | null | "unavailable"> {
  const listed = await git(
    withCredentialHelper(["ls-remote", remoteUrl, `refs/heads/${branch}`]),
  );
  if (listed.code !== 0) return "unavailable";
  const line = new TextDecoder().decode(listed.stdout).split("\n")
    .find((entry) => entry.endsWith(`\trefs/heads/${branch}`));
  if (line === undefined) return null;
  const sha = line.split("\t")[0] ?? "";
  return SHA.test(sha) ? sha : "unavailable";
}

function settledBy(
  existing: string | null | "unavailable",
  headSha: string,
): RunBranchPushResult | null {
  if (existing === "unavailable") return { kind: "unavailable" };
  if (existing === null) return null;
  return existing === headSha
    ? { kind: "already_pushed" }
    : { kind: "refused", code: "RUN_BRANCH_EXISTS" };
}

export async function pushRunBranch(
  request: RunBranchPushRequest,
  dependencies: RunBranchPushDependencies = {},
): Promise<RunBranchPushResult> {
  const runGit = dependencies.runGit ?? defaultGitCommandRunner;
  const root = await (dependencies.makeTempDir ??
    (() => mkdtemp(join(tmpdir(), "bakery-push-"))))();
  try {
    const repository = `${root}/repository.git`;
    const bundleFile = `${root}/run.bundle`;
    await writeFile(bundleFile, request.bundleBytes, { mode: 0o600 });
    const env = childEnvironment(root, request.token);
    const git = (args: readonly string[]) =>
      runGit(args, { cwd: repository, env });
    const initialized = await runGit(["init", "--bare", repository], {
      cwd: root,
      env,
    });
    if (initialized.code !== 0) return { kind: "unavailable" };

    const listed = await git(["bundle", "list-heads", bundleFile]);
    if (listed.code !== 0) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }
    const heads = parseHeads(listed.stdout);
    if (
      heads.length !== 1 || heads[0]!.sha !== request.headSha ||
      !heads[0]!.ref.startsWith("refs/")
    ) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }
    const prerequisites = bundlePrerequisites(request.bundleBytes);
    if (prerequisites === null) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }

    const before = settledBy(
      await remoteBranchSha(git, request.remoteUrl, request.branch),
      request.headSha,
    );
    if (before !== null) return before;

    for (const base of prerequisites) {
      const fetched = await git(
        withCredentialHelper([
          "fetch",
          "--quiet",
          "--depth=1",
          request.remoteUrl,
          base,
        ]),
      );
      if (fetched.code !== 0) {
        return { kind: "refused", code: "RUN_BUNDLE_BASE_MISSING" };
      }
    }

    const unbundled = await git([
      "fetch",
      "--quiet",
      bundleFile,
      `${heads[0]!.ref}:${CANDIDATE_REF}`,
    ]);
    if (unbundled.code !== 0) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }
    const candidate = await git(["rev-parse", "--verify", CANDIDATE_REF]);
    if (
      candidate.code !== 0 ||
      new TextDecoder().decode(candidate.stdout).trim() !== request.headSha
    ) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }

    const pushed = await git(
      withCredentialHelper([
        "push",
        "--quiet",
        request.remoteUrl,
        `${request.headSha}:refs/heads/${request.branch}`,
      ]),
    );
    if (pushed.code === 0) return { kind: "pushed" };
    return settledBy(
      await remoteBranchSha(git, request.remoteUrl, request.branch),
      request.headSha,
    ) ?? { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  } finally {
    await rm(root, { recursive: true }).catch(() => undefined);
  }
}
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Command } from "@bakery/config/process";
