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
    'for file in "$@"; do if grep -q FAIL "$file"; then echo "not ok $file"; exit 1; fi; echo "ok $file"; done',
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
    assert(evidence.stdout.includes("tests/unit/one_test.ts"));
    assert(evidence.stdout.includes("tests/unit/two_test.ts"));
    assert(!evidence.stdout.includes("src/code.ts"));
  } finally {
    await disposeRun(run);
  }
});

test("a change that touches no test file passes without running the command", async () => {
  const scratch = await committedScratch({ "src/code.ts": "FAIL\n" });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: RUNNER }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("no test files were added or modified"));
  } finally {
    await disposeRun(run);
  }
});

test("only safe test paths of the matching lane are selected", () => {
  const unit = changedTestLane("test")!;
  const browser = changedTestLane("browser")!;
  const paths = [
    "tests/unit/a_test.ts",
    "tests/unit/a_test.ts",
    "tests/unit/b.test.ts",
    "apps/web/tests/page.spec.ts",
    "-rf_test.ts",
    "../outside_test.ts",
    "tests/odd name_test.ts",
    "src/code.ts",
  ];
  assertEquals(selectChangedTests(paths, unit), [
    "tests/unit/a_test.ts",
    "tests/unit/b.test.ts",
  ]);
  assertEquals(selectChangedTests(paths, browser), [
    "apps/web/tests/page.spec.ts",
  ]);
  assertEquals(changedTestLane("lint"), undefined);
  assertEquals(withChangedTests(["pnpm", "test:unit"], ["a_test.ts"]), [
    "pnpm",
    "test:unit",
    "a_test.ts",
  ]);
});
