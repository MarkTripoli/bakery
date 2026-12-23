import { test } from "node:test";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { prepareAttemptRoot } from "../../apps/worker/src/attempt-worktree.ts";
import {
  prepareGrantableTemp,
  setupFault,
} from "../../apps/worker/src/check-runner.ts";
import {
  committedScratch,
  disposeRun,
  exists,
  faultCode,
  runCheckExecutor,
  sh,
  stateWithCredentials,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const scope = {
  directory: "checks",
  unsafeRootCode: "CHECK_ATTEMPT_ROOT_UNSAFE",
};

const optionsFor = (
  stateDir: string,
  credentialPaths: readonly string[] = [],
) => ({
  repository: stateDir,
  stateDir,
  credentialPaths,
});

test("the check temp folder is a private directory the lane owns", async () => {
  const stateDir = await makeTempDir();
  const layout = await prepareAttemptRoot(
    optionsFor(stateDir),
    scope,
    "attempt-1",
  );
  assertEquals(layout.tmp, join(stateDir, "checks", "attempt-1", "tmp"));
  const info = await stat(layout.tmp);
  assert(info.isDirectory());
  assertEquals(info.mode & 0o777, 0o700);
});

test("an attempt root beside a credential file is still refused", async () => {
  const stateDir = await makeTempDir();
  let message = "";
  try {
    await prepareAttemptRoot(
      optionsFor(stateDir, [join(stateDir, "checks", "token.json")]),
      scope,
      "attempt-1",
    );
  } catch (error) {
    message = (error as Error).message;
  }
  assertEquals(message, "CHECK_ATTEMPT_ROOT_UNSAFE");
});

test("a state directory the lane cannot use fails preparation", async () => {
  const stateDir = await makeTempDir();
  await writeFile(join(stateDir, "checks"), "not a directory");
  let failed = false;
  try {
    await prepareAttemptRoot(optionsFor(stateDir), scope, "attempt-1");
  } catch {
    failed = true;
  }
  assert(failed);
});

test("the lane temp folder accepts a permission grant outside the 0700 attempt root", async () => {
  const stateDir = await makeTempDir();
  const layout = await prepareAttemptRoot(
    optionsFor(stateDir),
    scope,
    "attempt-1",
  );
  const temp = await prepareGrantableTemp();
  try {
    assert(!temp.startsWith(`${layout.root}/`));
    assertEquals((await stat(temp)).mode & 0o777, 0o700);
    const proofDirectory = join(temp, "worktree-a");
    await mkdir(proofDirectory);
    const grant = await commandOutput("chmod", {
      args: ["o+rx", proofDirectory],
    });
    assert(grant.success);
    assertEquals((await stat(proofDirectory)).mode & 0o005, 0o005);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("an unusable state directory is reported as check setup and starts no process", async () => {
  const scratch = await committedScratch();
  const state = await stateWithCredentials();
  await writeFile(join(state.stateDir, "checks"), "not a directory");
  const marker = join(scratch.markers, "started");
  const run = await runCheckExecutor({
    scratch,
    state,
    commands: [{ id: "unit", argv: sh(`touch ${marker}`) }],
  });
  try {
    assertEquals(faultCode(run.outcome), "CHECK_SETUP_FAILED");
    if (run.outcome.status !== "failed") return;
    assertEquals(run.outcome.fault.title, "Check setup failed");
    assert(!await exists(marker));
  } finally {
    await disposeRun(run);
  }
});

test("a permission grant refused inside the check is reported as check setup", async () => {
  const scratch = await committedScratch();
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "rails",
      argv: sh("echo DURABLE_CORE_PERMISSION_GRANT_FAILED:/tmp/x >&2; exit 1"),
    }],
  });
  try {
    assertEquals(faultCode(run.outcome), "CHECK_SETUP_FAILED");
  } finally {
    await disposeRun(run);
  }
});

test("a setup failure is reported as check setup, not a failed check", () => {
  const outcome = setupFault();
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") return;
  assertEquals(outcome.fault.code, "CHECK_SETUP_FAILED");
  assertEquals(outcome.fault.title, "Check setup failed");
  assert(outcome.fault.detail.startsWith("The check setup failed"));
  assertEquals(outcome.fault.retryable, false);
});
