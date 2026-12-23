import { test } from "node:test";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { prepareAttemptRoot } from "../../apps/worker/src/attempt-worktree.ts";
import { setupFault } from "../../apps/worker/src/check-runner.ts";

const scope = { directory: "checks", unsafeRootCode: "CHECK_ATTEMPT_ROOT_UNSAFE" };

const optionsFor = (stateDir: string, credentialPaths: readonly string[] = []) => ({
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

test("a setup failure is reported as check setup, not a failed check", () => {
  const outcome = setupFault();
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") return;
  assertEquals(outcome.fault.code, "CHECK_SETUP_FAILED");
  assertEquals(outcome.fault.title, "Check setup failed");
  assert(outcome.fault.detail.startsWith("The check setup failed"));
  assertEquals(outcome.fault.retryable, false);
});
