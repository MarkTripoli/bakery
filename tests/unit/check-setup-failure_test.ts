import { assertEquals } from "../helpers/assert.ts";
import { findSetupFailure } from "../../apps/worker/src/check-setup-failure.ts";
import {
  lacksOtherReadExecute,
  type PermissionSnapshot,
} from "../helpers/durable-core/stack.ts";
import { test } from "node:test";
import {
  type CommandRun,
  observedWithSetup,
  setupFailureOutcome,
  TailBuffer,
} from "../../apps/worker/src/check-runner.ts";
import { CHECK_REASON_RESULTS } from "../../packages/contracts/src/check-evidence.ts";

function finished(
  code: number,
  stderr: string,
): Extract<CommandRun, { kind: "finished" }> {
  const tail = new TailBuffer(1024);
  tail.push(new TextEncoder().encode(stderr));
  return {
    kind: "finished",
    code,
    signal: null,
    breach: null,
    durationMs: 5,
    stdout: new TailBuffer(1024),
    stderr: tail,
    teardown: { status: "confirmed", via: "none" },
  };
}

function snapshot(mode: string): PermissionSnapshot {
  return { path: "infra", mode, acl: "" };
}

test("a permission grant failure in command output is not a setup failure", () => {
  assertEquals(
    findSetupFailure(
      "Error: DURABLE_CORE_PERMISSION_GRANT_FAILED:infra/postgres",
    ),
    undefined,
  );
  const observed = observedWithSetup(
    finished(1, "Error: DURABLE_CORE_PERMISSION_GRANT_FAILED:infra"),
    [],
  );
  assertEquals(observed.result, "failed");
  assertEquals(observed.reason, "exit_nonzero");
  assertEquals(observed.exitCode, 1);
});

test("an ENOTEMPTY rmdir failure is a setup failure", () => {
  assertEquals(
    findSetupFailure("ENOTEMPTY: directory not empty, rmdir '/tmp/x'")
      ?.includes("ENOTEMPTY"),
    true,
  );
  assertEquals(
    findSetupFailure("rmdir '/tmp/x' failed with ENOTEMPTY")
      ?.includes("rmdir"),
    true,
  );
});

test("an ordinary test failure is not a setup failure", () => {
  assertEquals(
    findSetupFailure("AssertionError: expected 1 to equal 2\n1 failed"),
    undefined,
  );
  assertEquals(findSetupFailure(""), undefined);
});

test("a setup error in a finished command is reported as setup_failed", () => {
  const observed = observedWithSetup(
    finished(1, "Error: DURABLE_CORE_PERMISSION_RESTORE_FAILED:infra"),
    [],
  );
  assertEquals(observed.result, "unavailable");
  assertEquals(observed.reason, "setup_failed");
  assertEquals(observed.exitCode, null);
  assertEquals(CHECK_REASON_RESULTS.setup_failed, "unavailable");
});

test("a real test failure stays exit_nonzero", () => {
  const observed = observedWithSetup(
    finished(1, "AssertionError: expected 1 to equal 2"),
    [],
  );
  assertEquals(observed.result, "failed");
  assertEquals(observed.reason, "exit_nonzero");
  assertEquals(observed.exitCode, 1);
});

test("a passing command is not a setup failure even if it mentions one", () => {
  const observed = observedWithSetup(
    finished(0, "ENOTEMPTY: directory not empty, rmdir '/tmp/x'"),
    [],
  );
  assertEquals(observed.result, "passed");
  assertEquals(observed.reason, "verified");
});

test("a thrown setup error becomes the setup fault outcome", () => {
  const outcome = setupFailureOutcome("ENOTEMPTY: directory not empty");
  assertEquals(outcome.status, "failed");
  assertEquals(
    JSON.stringify(outcome).includes("CHECK_WORKTREE_SETUP_FAILED"),
    true,
  );
});

test("only paths missing other read and execute need the grant", () => {
  assertEquals(lacksOtherReadExecute(snapshot("700")), true);
  assertEquals(lacksOtherReadExecute(snapshot("754")), true);
  assertEquals(lacksOtherReadExecute(snapshot("755")), false);
  assertEquals(lacksOtherReadExecute(snapshot("705")), false);
});
