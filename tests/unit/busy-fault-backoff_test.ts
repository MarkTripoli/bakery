import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BUSY_FAULT_CODES,
  busyFaultBackoffSeconds,
  isBusyFault,
  isPlacementFault,
} from "../../packages/persistence/src/attempts.ts";

test("busy fault codes are named in a list and count as placement faults", () => {
  for (const code of BUSY_FAULT_CODES) {
    assertEquals(isBusyFault(code), true);
    assertEquals(isPlacementFault(code), true);
  }
  assertEquals(isBusyFault("OTHER_HARNESS_BUSY"), false);
  assertEquals(isBusyFault("CHECK_REVISION_UNAVAILABLE"), false);
  assertEquals(isBusyFault(undefined), false);
});

test("the busy delay grows with every placement retry spent", () => {
  assertEquals(
    [1, 2, 3].map(busyFaultBackoffSeconds),
    [30, 90, 180],
  );
});

test("a busy fault after other placement faults takes the later delay", () => {
  assertEquals(busyFaultBackoffSeconds(3), 180);
  assertEquals(busyFaultBackoffSeconds(4), 180);
  assertEquals(busyFaultBackoffSeconds(0), 30);
});
