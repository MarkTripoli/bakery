import { join } from "node:path";
import { test } from "node:test";
import { assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  assertCleanedUp,
  committedScratch,
  completedResult,
  disposeRun,
  exists,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";

test("a check whose temp folder is unusable is setup_failed and never starts", async () => {
  const scratch = await committedScratch();
  const ran = join(scratch.markers, "ran");
  const run = await runCheckExecutor({
    scratch,
    commands: [
      { id: "breaks", argv: sh('rm -rf "$TMPDIR" && : > "$TMPDIR"') },
      { id: "unit", argv: sh(`: > '${ran}'`) },
      { id: "lint", argv: sh("true") },
    ],
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(
      result.observations.map(({ checkId, result, reason, exitCode }) =>
        `${checkId}:${result}/${reason}/${exitCode}`
      ),
      [
        "breaks:passed/verified/0",
        "unit:unavailable/setup_failed/null",
        "lint:unavailable/setup_failed/null",
      ],
    );
    assertEquals(result.allRequired, false);
    assertFalse(await exists(ran));
    await assertCleanedUp(run);
  } finally {
    await disposeRun(run);
  }
});
