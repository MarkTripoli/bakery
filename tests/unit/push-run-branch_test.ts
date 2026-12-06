import { isGitBranchName } from "../../apps/server/src/modules/integrations/github-app.ts";
import { assert, assertEquals, assertFalse } from "@std/assert";
import {
  bundlePrerequisites,
  defaultGitCommandRunner,
  type GitCommandRunner,
  pushRunBranch,
  RUN_BRANCH_TOKEN_ENV,
} from "../../apps/server/src/modules/delivery/run-branch-push.ts";
import { runBranchName } from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";
import { gitText } from "../helpers/harness.ts";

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
  await Deno.writeTextFile(`${dir}/${name}`, name);
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-q", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function openFixture(): Promise<Fixture> {
  const root = await Deno.makeTempDir({ prefix: "push-run-branch-" });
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
): Promise<Uint8Array> {
  const file = `${fixture.root}/bundle-${crypto.randomUUID()}`;
  const refs = tips.map((_tip, index) => `refs/bakery/tip${index}`);
  for (const [index, sha] of tips.entries()) {
    await gitText(fixture.work, ["update-ref", refs[index]!, sha]);
  }
  await gitText(fixture.work, [
    "bundle",
    "create",
    "-q",
    file,
    ...refs,
    `^${fixture.baseSha}`,
  ]);
  for (const ref of refs) {
    await gitText(fixture.work, ["update-ref", "-d", ref]);
  }
  return await Deno.readFile(file);
}

function recording() {
  const calls: { args: readonly string[]; env: Record<string, string> }[] = [];
  const dirs: string[] = [];
  const runGit: GitCommandRunner = (args, options) => {
    calls.push({ args, env: { ...options.env } });
    return defaultGitCommandRunner(args, options);
  };
  const makeTempDir = async () => {
    const dir = await Deno.makeTempDir({ prefix: "push-run-branch-work-" });
    dirs.push(dir);
    return dir;
  };
  return { calls, dirs, deps: { runGit, makeTempDir } };
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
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
    assertEquals(call.env[RUN_BRANCH_TOKEN_ENV], TOKEN);
    assertEquals(call.env.GIT_TERMINAL_PROMPT, "0");
    assertEquals(call.env.GIT_CONFIG_NOSYSTEM, "1");
  }
}

Deno.test("the run branch is pushed at the bundle's head, and a retry is a no-op", async () => {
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
    const first = recording();
    const pushed = await pushRunBranch(request, first.deps);
    assertEquals(pushed, { kind: "pushed" });
    assertEquals(await remoteBranch(fixture, "bakery/run-1"), fixture.headSha);
    await assertCleanRun(first, pushed);
    assert(first.calls.some((call) => call.args.includes("push")));

    const again = recording();
    const retried = await pushRunBranch(request, again.deps);
    assertEquals(retried, { kind: "already_pushed" });
    await assertCleanRun(again, retried);
    assertFalse(again.calls.some((call) => call.args.includes("push")));
  } finally {
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("a bundle with two tips is refused and nothing is pushed", async () => {
  const fixture = await openFixture();
  try {
    const record = recording();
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
    assertFalse(record.calls.some((call) => call.args.includes("push")));
    await assertCleanRun(record, result);
  } finally {
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("a bundle whose tip is not the named head is refused", async () => {
  const fixture = await openFixture();
  try {
    const record = recording();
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
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("a branch that already holds another commit is refused", async () => {
  const fixture = await openFixture();
  try {
    await gitText(fixture.work, [
      "push",
      "-q",
      fixture.remote,
      `${fixture.otherSha}:refs/heads/bakery/taken`,
    ]);
    const record = recording();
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
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("a remote without the bundle's base is refused", async () => {
  const fixture = await openFixture();
  const empty = `${fixture.root}/empty.git`;
  try {
    await gitText(fixture.root, ["init", "-q", "--bare", empty]);
    const record = recording();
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
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("an unreachable remote is unavailable, not refused", async () => {
  const fixture = await openFixture();
  try {
    const record = recording();
    const result = await pushRunBranch({
      bundleBytes: await bundleOf(fixture, [fixture.headSha]),
      headSha: fixture.headSha,
      branch: "bakery/offline",
      remoteUrl: `file://${fixture.root}/missing.git`,
      token: TOKEN,
    }, record.deps);
    assertEquals(result, { kind: "unavailable" });
    await assertCleanRun(record, result);
  } finally {
    await Deno.remove(fixture.root, { recursive: true });
  }
});

Deno.test("a branch name that starts with a dash is refused", () => {
  assertEquals(
    ["-x", "--force", "-", "rig/x", "x-y"].map(isGitBranchName),
    [false, false, false, true, true],
  );
});

Deno.test("a push step that names no branch pushes to bakery/run- and the run's id, a valid branch name", () => {
  const runId = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assertEquals(runBranchName(runId), `bakery/run-${runId}`);
  assert(isGitBranchName(runBranchName(runId)));
});
