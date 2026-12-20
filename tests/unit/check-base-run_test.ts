import { rm } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { writeFile } from "node:fs/promises";
import {
  planBaseSource,
  putBaseSource,
  putHeadSource,
  sourceChangesOf,
} from "../../apps/worker/src/check-base-run.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";
import { gitText } from "../helpers/harness.ts";

const RUNNER_SCRIPT =
  'if [ "$#" -eq 0 ]; then echo "suite ran"; fi; for file in "$@"; do word=$(sed -n "s/^NEEDS //p" "$file"); if [ -n "$word" ] && ! grep -q "$word" src/code.ts 2>/dev/null; then echo "not ok $file"; exit 1; fi; echo "ok $file"; done';

const RUNNER = [...sh(RUNNER_SCRIPT), "tests/unit/"];

const HEAD_SOURCE_CHECK = sh(
  "grep -q fixed src/code.ts && test -f src/added.ts && test ! -f src/gone.ts",
);

const BASE = {
  "src/code.ts": "broken\n",
  "src/gone.ts": "old\n",
};

test("a new test that fails without the change is run on the base commit and recorded as failing there", async () => {
  const scratch = await committedScratch(
    {
      "src/code.ts": "fixed\n",
      "src/added.ts": "new\n",
      "tests/unit/code_test.ts": "NEEDS fixed\n",
    },
    undefined,
    BASE,
  );
  await rm(`${scratch.dir}/src/gone.ts`);
  await gitText(scratch.dir, ["commit", "-am", "drop gone"]);
  const revision = await gitText(scratch.dir, ["rev-parse", "HEAD"]);
  const run = await runCheckExecutor({
    scratch: { ...scratch, revision },
    revision,
    commands: [
      { id: "test", argv: RUNNER },
      { id: "head-source", argv: HEAD_SOURCE_CHECK },
    ],
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, true);
    const observation = result.observations[0]!;
    assertEquals(observation.result, "passed");
    assertEquals(observation.baseExitCode, 1);
    assertEquals(result.observations[1]!.result, "passed");
    const evidence = evidenceOf(run.publications, "test");
    assert(evidence.stdout.includes("not ok tests/unit/code_test.ts"));
    assert(evidence.stdout.includes("they prove it"));
    assert(evidence.stdout.includes(`base run on ${scratch.baseSha}`));
    assert(
      evidence.stdout.includes("tests/unit/ tests/unit/code_test.ts` exit 1"),
    );
  } finally {
    await disposeRun(run);
  }
});

test("a new test that passes on the base commit is flagged and does not fail the check", async () => {
  const scratch = await committedScratch(
    {
      "src/code.ts": "fixed\n",
      "tests/unit/weak_test.ts": "PASS\n",
    },
    undefined,
    BASE,
  );
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, true);
    const observation = result.observations[0]!;
    assertEquals(observation.baseExitCode, 0);
    const evidence = evidenceOf(run.publications, "test");
    assert(evidence.stdout.includes("FLAGGED"));
  } finally {
    await disposeRun(run);
  }
});

test("a change with no changed test file records no base run", async () => {
  const scratch = await committedScratch(
    { "src/code.ts": "fixed\n" },
    undefined,
    BASE,
  );
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    const observation = completedResult(run.outcome).observations[0]!;
    assertEquals(observation.result, "passed");
    assertEquals(observation.baseExitCode, undefined);
  } finally {
    await disposeRun(run);
  }
});

test("source changes leave test files out and refuse unsafe paths", () => {
  assertEquals(
    sourceChangesOf(
      "M\tsrc/a.ts\nA\tsrc/b.ts\nD\tsrc/c.ts\nA\ttests/unit/x_test.ts\n",
    ),
    [
      { path: "src/a.ts", added: false, deleted: false },
      { path: "src/b.ts", added: true, deleted: false },
      { path: "src/c.ts", added: false, deleted: true },
    ],
  );
  assertEquals(sourceChangesOf("M\t../escape.ts\n"), null);
});

test("helpers under a tests directory stay at the head during the base run", () => {
  assertEquals(
    sourceChangesOf(
      "A\ttests/helpers/new-fixture.ts\nM\tapps/web/tests/support.ts\nM\tsrc/a.ts\n",
    ),
    [{ path: "src/a.ts", added: false, deleted: false }],
  );
});

test("putting the head back leaves exactly the head tree without a cancellation signal", async () => {
  const scratch = await committedScratch(
    { "src/code.ts": "fixed\n", "src/added.ts": "new\n" },
    undefined,
    BASE,
  );
  await rm(`${scratch.dir}/src/gone.ts`);
  await gitText(scratch.dir, ["commit", "-am", "drop gone"]);
  const revision = await gitText(scratch.dir, ["rev-parse", "HEAD"]);
  const live = new AbortController().signal;
  const source = await planBaseSource(
    scratch.dir,
    scratch.baseSha,
    revision,
    10_000,
    live,
  );
  if (typeof source !== "object") throw new Error(`NO_BASE_SOURCE:${source}`);
  assertEquals(await putBaseSource(scratch.dir, source, 10_000, live), "ok");
  assert(
    (await gitText(scratch.dir, ["status", "--porcelain"])).includes(
      "src/gone.ts",
    ),
  );
  await writeFile(`${scratch.dir}/src/code.ts`, "scribbled\n");
  assertEquals(
    await putHeadSource(scratch.dir, source, revision, 10_000),
    "ok",
  );
  assertEquals(await gitText(scratch.dir, ["status", "--porcelain"]), "");
  await rm(scratch.dir, { recursive: true, force: true });
});
