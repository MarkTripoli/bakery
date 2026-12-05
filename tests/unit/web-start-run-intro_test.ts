import { assertEquals } from "@std/assert";
import { startRunIntro } from "../../apps/web/src/pages/start-run-intro.ts";

Deno.test("a task with no run says it has none yet (#442 M1)", () => {
  assertEquals(startRunIntro(false), "tasks.startRun.empty");
});

Deno.test("the form under a failed run never says the task has no run (#442 M1)", () => {
  assertEquals(startRunIntro(true), null);
});
