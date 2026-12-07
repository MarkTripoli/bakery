import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { startRunIntro } from "../../apps/web/src/pages/start-run-intro.ts";

test("a task with no run says it has none yet (#442 M1)", () => {
  assertEquals(startRunIntro(false), "tasks.startRun.empty");
});

test("the form under a failed run never says the task has no run (#442 M1)", () => {
  assertEquals(startRunIntro(true), null);
});
