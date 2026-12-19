import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  changedTestLane,
  selectChangedTests,
  withChangedTests,
} from "../../apps/worker/src/check-changed-tests.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const RUNNER = [
  ...sh(
    'if [ "$#" -eq 0 ]; then echo "suite ran"; fi; for file in "$@"; do if grep -q FAIL "$file"; then echo "not ok $file"; exit 1; fi; echo "ok $file"; done',
  ),
  "sh",
];

test("a change that adds a failing unit test fails the check and names that test", async () => {
  const scratch = await committedScratch({
    "tests/unit/good_test.ts": "PASS\n",
    "tests/unit/broken_test.ts": "FAIL\n",
    "src/untouched.ts": "FAIL\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, false);
    assertEquals(result.failedCheckIds.length, 1);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assert(evidence.stdout.includes("not ok tests/unit/broken_test.ts"));
    assert(!evidence.stdout.includes("src/untouched.ts"));
  } finally {
    await disposeRun(run);
  }
});

test("a change whose added tests pass passes the check and lists the tests it ran", async () => {
  const scratch = await committedScratch({
    "tests/unit/one_test.ts": "PASS\n",
    "tests/unit/two_test.ts": "PASS\n",
    "src/code.ts": "FAIL\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("running 2 changed test files"));
    assert(evidence.stdout.includes("ok tests/unit/one_test.ts"));
    assert(evidence.stdout.includes("tests/unit/one_test.ts"));
    assert(evidence.stdout.includes("tests/unit/two_test.ts"));
    assert(!evidence.stdout.includes("src/code.ts"));
  } finally {
    await disposeRun(run);
  }
});

test("a change that touches no test file still runs the normal suite", async () => {
  const scratch = await committedScratch({ "src/code.ts": "FAIL\n" });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("suite ran"));
  } finally {
    await disposeRun(run);
  }
});

test("a failing normal suite fails the check even when no test file changed", async () => {
  const scratch = await committedScratch({ "src/code.ts": "PASS\n" });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: [...sh("echo suite broke; exit 1"), "sh"] }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    assertEquals(evidenceOf(run.publications, "test").result, "failed");
  } finally {
    await disposeRun(run);
  }
});

test("tests outside the command's lane are not passed to it and are reported", async () => {
  const scratch = await committedScratch({
    "tests/unit/a_test.ts": "PASS\n",
    "tests/integration/b_test.ts": "FAIL\n",
    "tests/helpers/c_test.ts": "PASS\n",
    "apps/web/tests/page.spec.ts": "FAIL\n",
    "apps/worker/src/x.test.ts": "PASS\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "test",
      argv: [
        ...sh(
          'for file in "$@"; do case "$file" in tests/unit/*) echo "ok $file";; *) echo "rejected $file" >&2; exit 2;; esac; done',
        ),
        "sh",
      ],
    }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("ok tests/unit/a_test.ts"));
    assert(evidence.stdout.includes("not run separately"));
    assert(evidence.stdout.includes("tests/integration/b_test.ts"));
    assert(evidence.stdout.includes("apps/worker/src/x.test.ts"));
    assert(evidence.stdout.includes("apps/web/tests/page.spec.ts"));
    assert(!evidence.stdout.includes("rejected"));
  } finally {
    await disposeRun(run);
  }
});

test("when the changed files cannot be listed the normal suite still runs", async () => {
  const scratch = await committedScratch({ "tests/unit/a_test.ts": "FAIL\n" });
  const run = await runCheckExecutor({
    scratch: { ...scratch, baseSha: "1".repeat(40) },
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("suite ran"));
    assert(evidence.stdout.includes("could not be listed"));
  } finally {
    await disposeRun(run);
  }
});

test("only safe unit test paths are selected and the rest is reported", () => {
  const unit = changedTestLane("test")!;
  const paths = [
    "tests/unit/a_test.ts",
    "tests/unit/a_test.ts",
    "tests/unit/b.test.ts",
    "tests/integration/c_test.ts",
    "apps/web/tests/page.spec.ts",
    "-rf_test.ts",
    "../outside_test.ts",
    "tests/odd name_test.ts",
    "src/code.ts",
  ];
  const selection = selectChangedTests(paths, unit);
  assertEquals(selection.run, ["tests/unit/a_test.ts", "tests/unit/b.test.ts"]);
  assertEquals(selection.unrouted, [
    "apps/web/tests/page.spec.ts",
    "tests/integration/c_test.ts",
  ]);
  assertEquals(selection.unsafe, 3);
  assertEquals(selection.overflow, 0);
  const many = Array.from(
    { length: 205 },
    (_, index) => `tests/unit/n${index}_test.ts`,
  );
  const capped = selectChangedTests(many, unit);
  assertEquals(capped.run.length, 200);
  assertEquals(capped.overflow, 5);
  assertEquals(changedTestLane("lint"), undefined);
  assertEquals(changedTestLane("browser"), undefined);
  assertEquals(withChangedTests(["pnpm", "test:unit"], ["a_test.ts"]), [
    "pnpm",
    "test:unit",
    "a_test.ts",
  ]);
});
