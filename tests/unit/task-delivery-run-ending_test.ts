import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { runEnding } from "../../apps/web/src/pages/task-delivery/run-ending.ts";

test("a completed run is an ending, so the delivery card stops saying it is checking", () => {
  assertEquals(runEnding({ status: "completed" }, undefined), "completed");
});

test("a run still going has no ending", () => {
  for (const status of ["queued", "running", "paused", "waiting_input"]) {
    assertEquals(runEnding({ status }, undefined), null);
  }
});

test("failed, canceled and person-needed runs keep their endings", () => {
  assertEquals(runEnding({ status: "canceled" }, undefined), "canceled");
  assertEquals(runEnding({ status: "needs_human" }, undefined), "needsPerson");
  assertEquals(runEnding({ status: "failed" }, undefined), "failed");
  assertEquals(
    runEnding({ status: "failed", seatLimitStop: true }, undefined),
    "seatCapped",
  );
});
