import { assertEquals } from "../helpers/assert.ts";
import { findSetupFailure } from "../../apps/worker/src/check-setup-failure.ts";
import {
  lacksOtherReadExecute,
  type PermissionSnapshot,
} from "../helpers/durable-core/stack.ts";
import { test } from "node:test";

function snapshot(mode: string): PermissionSnapshot {
  return { path: "infra", mode, acl: "" };
}

test("a permission grant failure is a setup failure", () => {
  assertEquals(
    findSetupFailure(
      "Error: DURABLE_CORE_PERMISSION_GRANT_FAILED:infra/postgres",
    ),
    "DURABLE_CORE_PERMISSION_GRANT_FAILED",
  );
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

test("only paths missing other read and execute need the grant", () => {
  assertEquals(lacksOtherReadExecute(snapshot("700")), true);
  assertEquals(lacksOtherReadExecute(snapshot("754")), true);
  assertEquals(lacksOtherReadExecute(snapshot("755")), false);
  assertEquals(lacksOtherReadExecute(snapshot("705")), false);
});
