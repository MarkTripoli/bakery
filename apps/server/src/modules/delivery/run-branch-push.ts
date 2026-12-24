import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collected } from "@bakery/config/process";
import {
  fixedLauncherCommand,
  gitLauncherArgs,
  type RunBranchGitOperation,
  runBranchLauncherArgs,
  SERVER_GIT_LAUNCHER,
} from "../../platform/server-exec.ts";
import { approveAddress } from "../catalog/source-adapters.ts";
import { nodeResolver } from "../../platform/telemetry-destinations/address-policy.ts";

export type RunBundle = Readonly<{
  bytes: Uint8Array;
  headSha: string;
}>;

export type RunBranchPushRequest = Readonly<{
  bundleBytes: Uint8Array;
  headSha: string;
  earlierBundles?: readonly RunBundle[];
  branch: string;
  replaces?: string;
  advancesFrom?: readonly string[];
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
  | {
    readonly kind: "failed";
    readonly command: string;
    readonly exitCode: number;
    readonly stderrTail: string;
  }
  | { readonly kind: "unavailable"; readonly reason: string };

export type GitCommandResult = Readonly<{
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}>;

export type GitLauncherRunner = (
  args: readonly string[],
  stdin?: string,
) => Promise<GitCommandResult>;

export type RunBranchPushDependencies = Readonly<{
  runLauncher?: GitLauncherRunner;
  approveRemote?: (remoteUrl: string) => Promise<string>;
  makeTempDir?: () => Promise<string>;
}>;

const GIT_COMMAND_DEADLINE_MS = 120_000;

const CANDIDATE_REF = "refs/bakery/candidate";

const BUNDLE_FILE = "run.bundle";

const SHA = /^[0-9a-f]{40}$/;

const GIT_ANSWERS = new Set([0, 1, 128]);

const REMOTE_LACKS_OBJECT =
  /not our ref|couldn't find remote ref|unadvertised object/;

export const brokeredGitLauncher: GitLauncherRunner = async (args, stdin) => {
  const command = fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
    args: [...args],
    clearEnv: true,
    env: {},
    stdin: stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
    signal: AbortSignal.timeout(GIT_COMMAND_DEADLINE_MS),
  });
  if (stdin === undefined) {
    const output = await command.output();
    return {
      code: output.code,
      stdout: output.stdout,
      stderr: output.stderr,
    };
  }
  const child = command.spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(`${stdin}\n`));
  await writer.close();
  const [stdout, stderr, status] = await Promise.all([
    collected(child.stdout),
    collected(child.stderr),
    child.status,
  ]);
  return { code: status.code, stdout, stderr };
};

export async function approvedRemotePin(remoteUrl: string): Promise<string> {
  const approved = await approveAddress(
    { resolveHost: nodeResolver, publicAddressesOnly: true },
    remoteUrl,
  );
  return approved.curlResolve;
}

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

type RunBranchGit = Readonly<{
  local: (args: readonly string[]) => Promise<GitCommandResult>;
  operation: (
    operation: RunBranchGitOperation,
    stdin?: string,
  ) => Promise<GitCommandResult>;
}>;

async function remoteBranchSha(
  git: RunBranchGit,
  remote: Readonly<{ url: string; pin: string; token: string }>,
  branch: string,
): Promise<string | null | RunBranchPushResult> {
  const listed = await git.operation({
    kind: "ls-remote-auth",
    url: remote.url,
    pin: remote.pin,
    ref: `refs/heads/${branch}`,
  }, remote.token);
  if (listed.code !== 0) {
    return {
      kind: "unavailable",
      reason: `remote_branch_read_exit_${listed.code}`,
    };
  }
  const line = new TextDecoder().decode(listed.stdout).split("\n")
    .find((entry) => entry.endsWith(`\trefs/heads/${branch}`));
  if (line === undefined) return null;
  const sha = line.split("\t")[0] ?? "";
  return SHA.test(sha)
    ? sha
    : { kind: "unavailable", reason: "remote_branch_read_unparsed" };
}

function settledBy(
  existing: string | null | RunBranchPushResult,
  headSha: string,
  replaceable: readonly (string | undefined)[] = [],
): RunBranchPushResult | null {
  if (typeof existing === "object" && existing !== null) return existing;
  if (existing === null || replaceable.includes(existing)) return null;
  return existing === headSha
    ? { kind: "already_pushed" }
    : { kind: "refused", code: "RUN_BRANCH_EXISTS" };
}

const STDERR_TAIL_LINES = 8;

const STDERR_TAIL_CHARS = 1000;

const REDACTED = "[redacted]";

const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

type PushRemote = Readonly<{ url: string; pin: string; token: string }>;

function scrubbed(text: string, remote: PushRemote): string {
  let result = text;
  for (const secret of [remote.token, remote.pin]) {
    if (secret !== "") result = result.split(secret).join(REDACTED);
  }
  return result.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
}

function redactedPushCommand(
  request: RunBranchPushRequest,
  remote: PushRemote,
): string {
  return scrubbed(
    `git push ${request.remoteUrl} ${request.headSha}:refs/heads/${request.branch}`,
    remote,
  );
}

function scrubbedTail(stderr: Uint8Array, remote: PushRemote): string {
  const lines = scrubbed(new TextDecoder().decode(stderr), remote)
    .split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
  return lines.slice(-STDERR_TAIL_LINES).join("\n").slice(-STDERR_TAIL_CHARS);
}

const REMOTE_ADDRESS_REFUSED = "remote_address_refused";

const SPAWN_ERROR_NAMES = new Set(["NotFound", "PermissionDenied"]);

const TIMEOUT_ERROR_NAMES = new Set(["TimeoutError", "AbortError"]);

function unavailableReason(error: unknown): string {
  if (!(error instanceof Error)) return "git_launcher_failed";
  if (TIMEOUT_ERROR_NAMES.has(error.name)) return "git_launcher_timeout";
  if (SPAWN_ERROR_NAMES.has(error.name)) return "git_launcher_spawn_failed";
  return error.message === REMOTE_ADDRESS_REFUSED ||
      /^[A-Z0-9_]+$/.test(error.message)
    ? error.message
    : "git_launcher_failed";
}

export async function pushRunBranch(
  request: RunBranchPushRequest,
  dependencies: RunBranchPushDependencies = {},
): Promise<RunBranchPushResult> {
  const launcher = dependencies.runLauncher ?? brokeredGitLauncher;
  const runLauncher: GitLauncherRunner = async (args, stdin) => {
    const result = await launcher(args, stdin);
    if (!GIT_ANSWERS.has(result.code)) {
      throw new Error(`RUN_BRANCH_GIT_EXIT_${result.code}`);
    }
    return result;
  };
  const root = await (dependencies.makeTempDir ??
    (() => mkdtemp(join(tmpdir(), "bakery-push-"))))();
  try {
    const repository = `${root}/repository.git`;
    const git: RunBranchGit = {
      local: (args) => runLauncher(gitLauncherArgs(repository, args)),
      operation: (operation, stdin) =>
        runLauncher(runBranchLauncherArgs(repository, operation), stdin),
    };
    const initialized = await git.local(["init", "--bare"]);
    if (initialized.code !== 0) {
      return {
        kind: "unavailable",
        reason: `local_init_exit_${initialized.code}`,
      };
    }
    const bundles: readonly RunBundle[] = [
      ...request.earlierBundles ?? [],
      { bytes: request.bundleBytes, headSha: request.headSha },
    ];
    const load = (bundle: RunBundle) =>
      writeFile(`${repository}/${BUNDLE_FILE}`, bundle.bytes, { mode: 0o600 });
    const needs = new Map<RunBundle, readonly string[]>();
    for (const bundle of bundles) {
      await load(bundle);
      const listed = await git.operation({ kind: "bundle-heads" });
      const heads = parseHeads(listed.stdout);
      const prerequisites = bundlePrerequisites(bundle.bytes);
      if (
        listed.code !== 0 || heads.length !== 1 ||
        heads[0]!.sha !== bundle.headSha || heads[0]!.ref !== CANDIDATE_REF ||
        prerequisites === null
      ) {
        return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
      }
      needs.set(bundle, prerequisites);
    }

    const remote = {
      url: request.remoteUrl,
      pin: await (dependencies.approveRemote ?? approvedRemotePin)(
        request.remoteUrl,
      ).catch(() => {
        throw new Error(REMOTE_ADDRESS_REFUSED);
      }),
      token: request.token,
    };
    const before = settledBy(
      await remoteBranchSha(git, remote, request.branch),
      request.headSha,
      [request.replaces, ...request.advancesFrom ?? []],
    );
    if (before !== null) return before;

    for (const [bundle, prerequisites] of needs) {
      for (const base of prerequisites) {
        const held = await git.local([
          "rev-parse",
          "--verify",
          `${base}^{commit}`,
        ]);
        if (held.code === 0) continue;
        const fetched = await git.operation({
          kind: "fetch-auth",
          url: remote.url,
          pin: remote.pin,
          sha: base,
        }, remote.token);
        if (fetched.code !== 0) {
          return REMOTE_LACKS_OBJECT.test(
              new TextDecoder().decode(fetched.stderr),
            )
            ? { kind: "refused", code: "RUN_BUNDLE_BASE_MISSING" }
            : {
              kind: "unavailable",
              reason: `base_fetch_exit_${fetched.code}`,
            };
        }
      }
      await load(bundle);
      const unbundled = await git.operation({ kind: "fetch-bundle" });
      if (unbundled.code !== 0) {
        return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
      }
    }
    const candidate = await git.local([
      "rev-parse",
      "--verify",
      `${CANDIDATE_REF}^{commit}`,
    ]);
    if (
      candidate.code !== 0 ||
      new TextDecoder().decode(candidate.stdout).trim() !== request.headSha
    ) {
      return { kind: "refused", code: "RUN_BUNDLE_TIPS_MISMATCH" };
    }

    const pushed = await git.operation({
      kind: "push-auth",
      url: remote.url,
      pin: remote.pin,
      sha: request.headSha,
      branch: request.branch,
    }, remote.token);
    if (pushed.code === 0) return { kind: "pushed" };
    return settledBy(
      await remoteBranchSha(git, remote, request.branch),
      request.headSha,
    ) ?? {
      kind: "failed",
      command: redactedPushCommand(request, remote),
      exitCode: pushed.code,
      stderrTail: scrubbedTail(pushed.stderr, remote),
    };
  } catch (error) {
    return { kind: "unavailable", reason: unavailableReason(error) };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() =>
      undefined
    );
  }
}
