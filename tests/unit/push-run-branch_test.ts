import { test } from "node:test";
import { isGitBranchName } from "../../apps/server/src/modules/integrations/github-app.ts";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  bundlePrerequisites,
  type GitLauncherRunner,
  pushRunBranch,
} from "../../apps/server/src/modules/delivery/run-branch-push.ts";
import { runBranchName } from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";
import { gitText } from "../helpers/harness.ts";
import {
  HARNESS_BUNDLE_MEDIA_TYPE,
  publishHarnessPatch,
  startFreshFromPinnedBase,
} from "../../apps/worker/src/harness-common.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { writeFile, stat, rm, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { MAX_ARTIFACT_BYTES } from "../../packages/contracts/src/catalog-literals.ts";
import { makeTempDir as makeScratchDir } from "../helpers/temp.ts";

const gitLauncher = await import(
  new URL("../../infra/server-exec/git.mjs", import.meta.url).href
);
const broker = await import(
  new URL("../../infra/server-exec/broker.mjs", import.meta.url).href
);

const STAND_IN_URL = "https://remote.test/r.git";
const STAND_IN_PIN = "remote.test:443:192.0.2.1";
const AUTH_OPERATIONS = new Set(["ls-remote-auth", "fetch-auth", "push-auth"]);

const TOKEN = "ghs_pushTokenThatMustNeverLeak0123456789";

type Fixture = {
  root: string;
  remote: string;
  remoteUrl: string;
  work: string;
  baseSha: string;
  headSha: string;
  otherSha: string;
};

async function commit(dir: string, name: string): Promise<string> {
  await writeFile(`${dir}/${name}`, name);
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-q", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function openFixture(): Promise<Fixture> {
  const root = await makeScratchDir({ prefix: "push-run-branch-" });
  const remote = `${root}/remote.git`;
  const work = `${root}/work`;
  await gitText(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await gitText(root, ["init", "-q", "-b", "main", work]);
  await gitText(work, ["config", "user.email", "push@bakery.local"]);
  await gitText(work, ["config", "user.name", "Push"]);
  const baseSha = await commit(work, "base.txt");
  await gitText(work, ["push", "-q", remote, "main"]);
  const headSha = await commit(work, "head.txt");
  await gitText(work, ["checkout", "-q", "-b", "other", baseSha]);
  const otherSha = await commit(work, "other.txt");
  return {
    root,
    remote,
    remoteUrl: `file://${remote}`,
    work,
    baseSha,
    headSha,
    otherSha,
  };
}

async function bundleOf(
  fixture: Fixture,
  tips: readonly string[],
  refs: readonly string[] = tips.map((_tip, index) =>
    index === 0 ? "refs/bakery/candidate" : `refs/bakery/tip${index}`
  ),
  base: string = fixture.baseSha,
): Promise<Uint8Array> {
  const file = `${fixture.root}/bundle-${crypto.randomUUID()}`;
  for (const [index, sha] of tips.entries()) {
    await gitText(fixture.work, ["update-ref", refs[index]!, sha]);
  }
  await gitText(fixture.work, [
    "bundle",
    "create",
    "-q",
    file,
    ...refs,
    `^${base}`,
  ]);
  for (const ref of refs) {
    await gitText(fixture.work, ["update-ref", "-d", ref]);
  }
  return await readFile(file);
}

type LauncherCall = {
  args: readonly string[];
  stdin: string | undefined;
  gitArgs: readonly string[];
  env: Record<string, string>;
};

function recording(remoteUrl: string) {
  const calls: LauncherCall[] = [];
  const dirs: string[] = [];
  const runLauncher: GitLauncherRunner = (args, stdin) => {
    const swapped = args.map((arg) => arg === remoteUrl ? STAND_IN_URL : arg);
    let plan = gitLauncher.gitPlan(swapped);
    if (!("refused" in plan) && "token" in plan) {
      plan = gitLauncher.withToken(plan, stdin ?? "");
    }
    if ("refused" in plan) {
      calls.push({ args, stdin, gitArgs: [], env: {} });
      return Promise.resolve({
        code: plan.refused,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
    const deadline = plan.command === "/usr/bin/timeout";
    if (deadline) {
      assertEquals(plan.args.slice(0, 3), [
        "--kill-after=5",
        "120",
        "/usr/bin/prlimit",
      ]);
    }
    const command = deadline ? plan.args[2] : plan.command;
    const gitArgs = (deadline ? plan.args.slice(3) : plan.args).map((
      arg: string,
    ) => arg === STAND_IN_URL ? remoteUrl : arg);
    const env = {
      ...plan.env,
      GIT_ALLOW_PROTOCOL: plan.env.GIT_ALLOW_PROTOCOL === "" ? "" : "file",
    };
    calls.push({ args, stdin, gitArgs, env });
    const run = spawnSync(command, gitArgs, { env });
    return Promise.resolve({
      code: run.status ?? 1,
      stdout: new Uint8Array(run.stdout),
      stderr: new Uint8Array(run.stderr),
    });
  };
  const approveRemote = (url: string) => {
    assertEquals(url, remoteUrl);
    return Promise.resolve(STAND_IN_PIN);
  };
  const makeTempDir = async () => {
    const dir = await makeScratchDir({ prefix: "bakery-push-test-" });
    dirs.push(dir);
    return dir;
  };
  return { calls, dirs, deps: { runLauncher, approveRemote, makeTempDir } };
}

function operations(record: ReturnType<typeof recording>): string[] {
  return record.calls.map((call) => call.args[0]!);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function remoteBranch(fixture: Fixture, branch: string) {
  const listed = await gitText(fixture.remote, [
    "for-each-ref",
    "--format=%(objectname)",
    `refs/heads/${branch}`,
  ]);
  return listed === "" ? null : listed;
}

async function assertCleanRun(
  record: ReturnType<typeof recording>,
  result: unknown,
) {
  for (const dir of record.dirs) assertFalse(await exists(dir), dir);
  assertFalse(JSON.stringify(result).includes(TOKEN));
  for (const call of record.calls) {
    assertFalse(call.args.some((arg) => arg.includes(TOKEN)), "token in argv");
    assertFalse(
      call.gitArgs.some((arg) => arg.includes(TOKEN)),
      "token in git",
    );
    const authenticated = AUTH_OPERATIONS.has(call.args[0]!);
    assertEquals(call.stdin, authenticated ? TOKEN : undefined);
    if (call.gitArgs.length === 0) continue;
    assertEquals(
      call.env[gitLauncher.PUSH_TOKEN_VARIABLE],
      authenticated ? TOKEN : undefined,
    );
    assertEquals(call.env.GIT_TERMINAL_PROMPT, "0");
    assertEquals(call.env.GIT_CONFIG_NOSYSTEM, "1");
  }
}

test("the run branch is pushed at the bundle's head, and a retry is a no-op", async () => {
  const fixture = await openFixture();
  try {
    const bundleBytes = await bundleOf(fixture, [fixture.headSha]);
    assertEquals(bundlePrerequisites(bundleBytes), [fixture.baseSha]);
    const request = {
      bundleBytes,
      headSha: fixture.headSha,
      branch: "bakery/run-1",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    };
    const first = recording(fixture.remoteUrl);
    const pushed = await pushRunBranch(request, first.deps);
    assertEquals(pushed, { kind: "pushed" });
    assertEquals(await remoteBranch(fixture, "bakery/run-1"), fixture.headSha);
    await assertCleanRun(first, pushed);
    assertEquals(operations(first), [
      "init-bare",
      "bundle-heads",
      "ls-remote-auth",
      "verify-commit",
      "fetch-auth",
      "fetch-bundle",
      "verify-commit",
      "push-auth",
    ]);

    const again = recording(fixture.remoteUrl);
    const retried = await pushRunBranch(request, again.deps);
    assertEquals(retried, { kind: "already_pushed" });
    await assertCleanRun(again, retried);
    assertFalse(operations(again).includes("push-auth"));
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a bundle with two tips is refused and nothing is pushed", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha, fixture.otherSha]),
      headSha: fixture.headSha,
      branch: "bakery/two-tips",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, {
      kind: "refused",
      code: "RUN_BUNDLE_TIPS_MISMATCH",
    });
    assertEquals(await remoteBranch(fixture, "bakery/two-tips"), null);
    assertFalse(operations(record).includes("push-auth"));
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a bundle whose tip is not the named head is refused", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.otherSha]),
      headSha: fixture.headSha,
      branch: "bakery/wrong-tip",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, {
      kind: "refused",
      code: "RUN_BUNDLE_TIPS_MISMATCH",
    });
    assertEquals(await remoteBranch(fixture, "bakery/wrong-tip"), null);
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a bundle of saved failed work is refused before the remote is asked", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha], [
        "refs/bakery/rescued/job-1",
      ]),
      headSha: fixture.headSha,
      branch: "bakery/saved-work",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, {
      kind: "refused",
      code: "RUN_BUNDLE_TIPS_MISMATCH",
    });
    assertEquals(await remoteBranch(fixture, "bakery/saved-work"), null);
    assertEquals(operations(record), ["init-bare", "bundle-heads"]);
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a run that continues a pull request moves that pull request's branch forward", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, [
      "push",
      "-q",
      fixture.remote,
      `${fixture.baseSha}:refs/heads/bakery/run-earlier`,
    ]);
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/run-earlier",
      replaces: fixture.baseSha,
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "pushed" });
    assertEquals(
      await remoteBranch(fixture, "bakery/run-earlier"),
      fixture.headSha,
    );
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a run that continues a pull request whose head moved is refused", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, [
      "push",
      "-q",
      fixture.remote,
      `${fixture.otherSha}:refs/heads/bakery/run-earlier`,
    ]);
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/run-earlier",
      replaces: fixture.baseSha,
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "refused", code: "RUN_BRANCH_EXISTS" });
    assertEquals(
      await remoteBranch(fixture, "bakery/run-earlier"),
      fixture.otherSha,
    );
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a run that continues a pull request starts from the pull request's head", async () => {
  const fixture = await openFixture();
  try {
    const copy = `${fixture.root}/copy`;
    await gitText(fixture.root, ["clone", "-q", fixture.work, copy]);
    await gitText(copy, ["fetch", "-q", "origin", fixture.headSha]);
    await gitText(copy, ["checkout", "-q", "--detach", fixture.baseSha]);
    const outcome = await startFreshFromPinnedBase(
      copy,
      {
        startFresh: true,
        continueFrom: fixture.headSha,
        repositoryProfile: { baseSha: fixture.baseSha },
      },
      "attempt-continue",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(copy, ["rev-parse", "HEAD"]), fixture.headSha);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a branch that already holds another commit is refused", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, [
      "push",
      "-q",
      fixture.remote,
      `${fixture.otherSha}:refs/heads/bakery/taken`,
    ]);
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/taken",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "refused", code: "RUN_BRANCH_EXISTS" });
    assertEquals(await remoteBranch(fixture, "bakery/taken"), fixture.otherSha);
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a remote without the bundle's base is refused", async () => {
  const fixture = await openFixture();
  const empty = `${fixture.root}/empty.git`;
  try {
    await gitText(fixture.root, ["init", "-q", "--bare", empty]);
    const record = recording(`file://${empty}`);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/no-base",
      remoteUrl: `file://${empty}`,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, {
      kind: "refused",
      code: "RUN_BUNDLE_BASE_MISSING",
    });
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("an unreachable remote is unavailable, not refused", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(`file://${fixture.root}/missing.git`);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/offline",
      remoteUrl: `file://${fixture.root}/missing.git`,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, {
      kind: "unavailable",
      reason: "remote_branch_read_exit_128",
    });
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("the launcher and broker accept exactly the branch names the step accepts", () => {
  const names = [
    "bakery/run-1",
    "feat/#12",
    "release+1",
    "x/-y",
    "a,b;c",
    "h\u00e9",
    "a{b}",
    "a".repeat(250),
    "a".repeat(251),
    "",
    "@",
    "-f",
    "a b",
    "a\tb",
    "a\u007fb",
    "a~b",
    "a^b",
    "a:b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
    "a..b",
    "a@{b",
    "a//b",
    "/a",
    "a/",
    "a.",
    ".a",
    "a/.b",
    "a.lock",
    "a.lock/b",
  ];
  const sha = "a".repeat(40);
  for (const name of names) {
    const accepted = isGitBranchName(name);
    const push = [
      "push-auth",
      "/tmp/bakery-push-a/repository.git",
      STAND_IN_URL,
      STAND_IN_PIN,
      sha,
      name,
    ];
    const listing = [
      "ls-remote-auth",
      "/r.git",
      STAND_IN_URL,
      STAND_IN_PIN,
      `refs/heads/${name}`,
    ];
    for (const argv of [push, listing]) {
      assertEquals(!("refused" in gitLauncher.gitPlan(argv)), accepted, name);
      assertEquals(broker.argumentsAllowed("git", argv), accepted, name);
    }
  }
});

test("a launcher that refuses, is unreachable or is killed leaves the push unavailable", async () => {
  const fixture = await openFixture();
  try {
    const bundleBytes = await bundleOf(fixture, [fixture.headSha]);
    for (const operation of ["bundle-heads", "fetch-auth", "fetch-bundle"]) {
      for (const code of [64, 70, 124, 137]) {
        const record = recording(fixture.remoteUrl);
        const result = await pushRunBranch({
          bundleBytes,
          headSha: fixture.headSha,
          branch: "bakery/no-launcher",
          remoteUrl: fixture.remoteUrl,
          token: TOKEN,
        }, {
          ...record.deps,
          runLauncher: (args, stdin) =>
            args[0] === operation
              ? Promise.resolve({
                code,
                stdout: new Uint8Array(),
                stderr: new Uint8Array(),
              })
              : record.deps.runLauncher(args, stdin),
        });
        assertEquals(
          result,
          { kind: "unavailable", reason: `RUN_BRANCH_GIT_EXIT_${code}` },
          `${operation} ${code}`,
        );
      }
    }
    assertEquals(await remoteBranch(fixture, "bakery/no-launcher"), null);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a launcher that throws leaves the push unavailable with a fixed reason", async () => {
  const fixture = await openFixture();
  try {
    const bundleBytes = await bundleOf(fixture, [fixture.headSha]);
    const failures: [Error, string][] = [
      [
        new DOMException("timed out", "TimeoutError"),
        "git_launcher_timeout",
      ],
      [
        Object.assign(new Error("spawn /secret/path"), { name: "NotFound" }),
        "git_launcher_spawn_failed",
      ],
      [new Error("token abc at https://x"), "git_launcher_failed"],
    ];
    for (const [failure, reason] of failures) {
      const record = recording(fixture.remoteUrl);
      const result = await pushRunBranch({
        bundleBytes,
        headSha: fixture.headSha,
        branch: "bakery/throws",
        remoteUrl: fixture.remoteUrl,
        token: TOKEN,
      }, {
        ...record.deps,
        runLauncher: () => Promise.reject(failure),
      });
      assertEquals(result, { kind: "unavailable", reason });
    }
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a remote address that is refused leaves the push unavailable with that reason", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/refused-address",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, {
      ...record.deps,
      approveRemote: () =>
        Promise.reject(new Error("private address 10.0.0.1")),
    });
    assertEquals(result, {
      kind: "unavailable",
      reason: "remote_address_refused",
    });
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a later step's commit is pushed on top of the run's earlier bundle", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, ["checkout", "-q", fixture.headSha]);
    const repairedSha = await commit(fixture.work, "repaired.txt");
    const earlier = await bundleOf(fixture, [fixture.headSha]);
    const later = await bundleOf(
      fixture,
      [repairedSha],
      undefined,
      fixture.headSha,
    );
    assertEquals(bundlePrerequisites(later), [fixture.headSha]);
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: later,
      headSha: repairedSha,
      earlierBundles: [{ bytes: earlier, headSha: fixture.headSha }],
      branch: "bakery/repaired",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "pushed" });
    assertEquals(await remoteBranch(fixture, "bakery/repaired"), repairedSha);
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a later step that rewrote the earlier head is still pushed", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, ["checkout", "-q", fixture.headSha]);
    const keptSha = await commit(fixture.work, "kept.txt");
    const firstSha = await commit(fixture.work, "first.txt");
    const earlier = await bundleOf(fixture, [firstSha]);
    await gitText(fixture.work, ["commit", "-q", "--amend", "-m", "amended"]);
    const amendedSha = await gitText(fixture.work, ["rev-parse", "HEAD"]);
    const later = await bundleOf(fixture, [amendedSha], undefined, keptSha);
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: later,
      headSha: amendedSha,
      earlierBundles: [{ bytes: earlier, headSha: firstSha }],
      branch: "bakery/amended",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "pushed" });
    assertEquals(await remoteBranch(fixture, "bakery/amended"), amendedSha);
    await assertCleanRun(record, result);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a base fetch that fails for any other reason is unavailable", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/dropped",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, {
      ...record.deps,
      runLauncher: (args, stdin) =>
        args[0] === "fetch-auth"
          ? Promise.resolve({
            code: 128,
            stdout: new Uint8Array(),
            stderr: new TextEncoder().encode(
              "fatal: unable to access: The requested URL returned error: 502",
            ),
          })
          : record.deps.runLauncher(args, stdin),
    });
    assertEquals(result, {
      kind: "unavailable",
      reason: "base_fetch_exit_128",
    });
    assertEquals(await remoteBranch(fixture, "bakery/dropped"), null);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a push that exits non-zero fails with its command, exit code and scrubbed stderr tail", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const stderr = [
      ...Array.from({ length: 20 }, (_, index) => `noise ${index}`),
      `fatal: unable to access https://x-access-token:${TOKEN}@remote.test/r.git`,
      `remote: denied using ${TOKEN}`,
    ].join("\n");
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/rejected",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, {
      ...record.deps,
      runLauncher: (args, stdin) =>
        args[0] === "push-auth"
          ? Promise.resolve({
            code: 1,
            stdout: new Uint8Array(),
            stderr: new TextEncoder().encode(stderr),
          })
          : record.deps.runLauncher(args, stdin),
    });
    assertEquals(result.kind, "failed");
    if (result.kind !== "failed") return;
    assertEquals(result.exitCode, 1);
    assertEquals(
      result.command,
      `git push ${fixture.remoteUrl} ${fixture.headSha}:refs/heads/bakery/rejected`,
    );
    assertFalse(result.stderrTail.includes(TOKEN));
    assertFalse(result.command.includes(TOKEN));
    assertFalse(result.stderrTail.includes("noise 0"));
    assert(result.stderrTail.includes("remote: denied using [redacted]"));
    assertEquals(await remoteBranch(fixture, "bakery/rejected"), null);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a push that exits non-zero but leaves the remote at the head is already pushed", async () => {
  const fixture = await openFixture();
  try {
    const record = recording(fixture.remoteUrl);
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/landed",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, {
      ...record.deps,
      runLauncher: async (args, stdin) => {
        const run = await record.deps.runLauncher(args, stdin);
        return args[0] === "push-auth" ? { ...run, code: 1 } : run;
      },
    });
    assertEquals(result, { kind: "already_pushed" });
    assertEquals(await remoteBranch(fixture, "bakery/landed"), fixture.headSha);
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("a regenerated contract file over the artifact limit reaches the run branch whole", async () => {
  const fixture = await openFixture();
  try {
    const contracts = await readFile(
      new URL(
        "../../packages/contracts/generated/contracts.json",
        import.meta.url,
      ),
      "utf8",
    );
    const regenerated = contracts.replace(/}\s*$/, ',"regenerated":true}\n');
    assert(Buffer.byteLength(regenerated) > MAX_ARTIFACT_BYTES);
    await gitText(fixture.work, ["checkout", "-q", fixture.baseSha]);
    await writeFile(`${fixture.work}/contracts.json`, regenerated);
    const published: {
      artifactType: string;
      mediaType: string;
      bytes: Uint8Array;
    }[] = [];
    const publication = await publishHarnessPatch({
      assignment: localAssignment(),
      repository: fixture.work,
      baseSha: fixture.baseSha,
      signal: new AbortController().signal,
      publish: (artifact) => {
        assert(artifact.bytes.byteLength <= MAX_ARTIFACT_BYTES);
        published.push(artifact);
        return Promise.resolve({
          artifactId: crypto.randomUUID(),
          versionId: crypto.randomUUID(),
          sha256: createHash("sha256").update(artifact.bytes).digest("hex"),
        });
      },
      commitMessage: "regenerate contracts",
      commitUserEmail: "push@bakery.local",
      commitUserName: "Push",
      artifactName: "work.patch",
      source: "test",
      commitFailureCode: "TEST_COMMIT_FAILED",
      digestMismatchCode: "TEST_DIGEST_MISMATCH",
      requireChanges: true,
    });
    assert("headSha" in publication, JSON.stringify(publication));
    const bundleBytes = published.find((artifact) =>
      artifact.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
    )!.bytes;
    const record = recording(fixture.remoteUrl);
    const pushed = await pushRunBranch({
      bundleBytes,
      headSha: publication.headSha,
      branch: "bakery/run-contracts",
      remoteUrl: fixture.remoteUrl,
      token: TOKEN,
    }, record.deps);
    assertEquals(pushed, { kind: "pushed" });
    assertEquals(
      await gitText(fixture.remote, [
        "rev-parse",
        "refs/heads/bakery/run-contracts:contracts.json",
      ]),
      await gitText(fixture.work, ["hash-object", "contracts.json"]),
    );
  } finally {
    await rm(fixture.root, { recursive: true });
  }
});

test("the launcher pushes only from a run push folder", () => {
  const plan = (directory: string) =>
    gitLauncher.gitPlan([
      "push-auth",
      directory,
      STAND_IN_URL,
      STAND_IN_PIN,
      "a".repeat(40),
      "bakery/run-1",
    ]);
  assertFalse("refused" in plan("/tmp/bakery-push-x1/repository.git"));
  for (
    const directory of [
      "/r.git",
      "/srv/repositories/project.git",
      "/tmp/bakery-push-x1/other.git",
      "/tmp/bakery-push-/repository.git",
    ]
  ) {
    assert("refused" in plan(directory), directory);
  }
});

test("a branch name that starts with a dash is refused", () => {
  assertEquals(
    ["-x", "--force", "-", "rig/x", "x-y"].map(isGitBranchName),
    [false, false, false, true, true],
  );
});

test("a push step that names no branch pushes to bakery/run- and the run's id, a valid branch name", () => {
  const runId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assertEquals(runBranchName(runId), `bakery/run-${runId}`);
  assert(isGitBranchName(runBranchName(runId)));
});

async function shallowCopyAtBase(root: string, upstream: string, base: string) {
  const copy = `${root}/copy`;
  await gitText(root, ["init", "-q", "-b", "main", copy]);
  await gitText(copy, ["config", "user.email", "push@bakery.local"]);
  await gitText(copy, ["config", "user.name", "Push"]);
  await commit(copy, "unrelated.txt");
  const bare = `${root}/server-side.git`;
  await gitText(root, ["init", "-q", "--bare", bare]);
  await gitText(bare, [
    "fetch",
    "-q",
    "--no-tags",
    "--depth=1",
    `file://${upstream}`,
    base,
  ]);
  const outcome = await startFreshFromPinnedBase(
    copy,
    { startFresh: true, repositoryProfile: { baseSha: base } },
    "attempt-shallow-push",
    "TEST_HARNESS",
    async (sha, destination) => {
      await gitText(bare, [
        "bundle",
        "create",
        "-q",
        destination,
        "FETCH_HEAD",
      ]);
      return sha === base;
    },
  );
  assertEquals(outcome, null);
  assertEquals(
    await gitText(copy, ["rev-parse", "--is-shallow-repository"]),
    "true",
  );
  return copy;
}

for (const remoteHasHistory of [true, false]) {
  test(`a run built on a copy made shallow at its base pushes to a remote ${remoteHasHistory ? "with" : "without"} the base's parents`, async () => {
    const root = await makeScratchDir({ prefix: "push-run-branch-shallow-" });
    try {
      const upstream = `${root}/upstream`;
      await gitText(root, ["init", "-q", "-b", "main", upstream]);
      await gitText(upstream, ["config", "user.email", "push@bakery.local"]);
      await gitText(upstream, ["config", "user.name", "Push"]);
      await commit(upstream, "old.txt");
      const base = await commit(upstream, "base.txt");
      const remote = `${root}/remote.git`;
      if (remoteHasHistory) {
        await gitText(root, ["clone", "-q", "--bare", upstream, remote]);
      } else {
        await gitText(root, ["init", "-q", "--bare", "-b", "main", remote]);
        await gitText(remote, [
          "fetch",
          "-q",
          "--depth=1",
          `file://${upstream}`,
          "main:main",
        ]);
        assertEquals(
          await gitText(remote, ["rev-parse", "--is-shallow-repository"]),
          "true",
        );
      }
      const copy = await shallowCopyAtBase(root, upstream, base);
      await writeFile(`${copy}/work.txt`, "work");
      const published: { mediaType: string; bytes: Uint8Array }[] = [];
      const publication = await publishHarnessPatch({
        assignment: localAssignment(),
        repository: copy,
        baseSha: base,
        signal: new AbortController().signal,
        publish: async (artifact) => {
          published.push(artifact);
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new Uint8Array(artifact.bytes),
          );
          return {
            artifactId: crypto.randomUUID(),
            versionId: crypto.randomUUID(),
            sha256: Array.from(
              new Uint8Array(digest),
              (byte) => byte.toString(16).padStart(2, "0"),
            ).join(""),
          };
        },
        commitMessage: "work",
        commitUserEmail: "push@bakery.local",
        commitUserName: "Push",
        artifactName: "work.patch",
        source: "test",
        commitFailureCode: "TEST_COMMIT_FAILED",
        digestMismatchCode: "TEST_DIGEST_MISMATCH",
        requireChanges: true,
      });
      assert("headSha" in publication, JSON.stringify(publication));
      const headSha = publication.headSha;
      const bundleBytes = published.find((artifact) =>
        artifact.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
      )!.bytes;
      assertEquals(bundlePrerequisites(bundleBytes), [base]);
      const remoteUrl = `file://${remote}`;
      const record = recording(remoteUrl);
      const pushed = await pushRunBranch({
        bundleBytes,
        headSha,
        branch: "bakery/run-shallow",
        remoteUrl,
        token: TOKEN,
      }, record.deps);
      assertEquals(pushed, { kind: "pushed" });
      const tip = await gitText(remote, [
        "rev-parse",
        "refs/heads/bakery/run-shallow",
      ]);
      assertEquals(tip, headSha);
      assertEquals(await gitText(remote, ["rev-parse", `${tip}^`]), base);
    } finally {
      await rm(root, { recursive: true });
    }
  });
}
