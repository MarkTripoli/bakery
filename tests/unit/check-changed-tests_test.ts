import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const RUNNER_SCRIPT =
  'if [ "$#" -eq 0 ]; then echo "suite ran"; fi; for file in "$@"; do if grep -q FAIL "$file"; then echo "not ok $file"; exit 1; fi; echo "ok $file"; done';

const RUNNER = [...sh(RUNNER_SCRIPT), "tests/unit/"];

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
        "tests/unit/",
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
    assert(!/^rejected /m.test(evidence.stdout));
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

test("the lane comes from the profile command, whatever its check id and path", async () => {
  const scratch = await committedScratch({
    "src/specs/a_test.ts": "FAIL\n",
    "src/specs/b_test.ts": "PASS\n",
    "tests/unit/c_test.ts": "FAIL\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "specs",
      argv: [...sh(RUNNER_SCRIPT), "src/specs/"],
    }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    const evidence = evidenceOf(run.publications, "specs");
    assertEquals(evidence.result, "failed");
    assert(evidence.stdout.includes("running 2 changed test files"));
    assert(evidence.stdout.includes("not ok src/specs/a_test.ts"));
    assert(!evidence.stdout.includes("tests/unit/c_test.ts: "));
  } finally {
    await disposeRun(run);
  }
});

test("a command with no test directory runs the suite and no changed-test pass", async () => {
  const scratch = await committedScratch({ "tests/unit/a_test.ts": "FAIL\n" });
  const run = await runCheckExecutor({
    scratch,
    commands: [{ id: "test", argv: [...sh(RUNNER_SCRIPT), "sh"] }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assert(evidence.stdout.includes("suite ran"));
    assert(!evidence.stdout.includes("changed test file"));
  } finally {
    await disposeRun(run);
  }
});

test("a pnpm script lane is read from the checkout's package.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lane-"));
  try {
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          "test:unit": "node scripts/run-tests.ts unit",
          "test:spec": "node --test src/specs/",
          lint: "eslint .",
        },
      }),
    );
    const unit = await changedTestLane("test", ["pnpm", "test:unit"], dir);
    assertEquals(unit?.prefixes, ["tests/unit/"]);
    assert(unit!.owns("tests/unit/a_test.ts"));
    assert(!unit!.owns("tests/integration/a_test.ts"));
    const spec = await changedTestLane(
      "spec",
      ["pnpm", "run", "test:spec"],
      dir,
    );
    assertEquals(spec?.prefixes, ["src/specs/"]);
    assertEquals(
      await changedTestLane("lint", ["pnpm", "lint"], dir),
      undefined,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a change with selected tests runs only those files, never the full suite", async () => {
  const scratch = await committedScratch({
    "src/code.ts": "export {};\n",
    "tests/unit/covers_test.ts": 'import "../../src/code.ts";\n',
    "tests/unit/added_test.ts": "PASS\n",
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "unit",
      argv: [
        ...sh(
          'if [ "$#" -eq 0 ]; then echo "suite ran"; exit 1; fi; echo "ran $*"',
        ),
        "tests/unit/",
      ],
    }],
  });
  try {
    const evidence = evidenceOf(run.publications, "unit");
    assertEquals(completedResult(run.outcome).allRequired, true);
    assertEquals(evidence.result, "passed");
    assert(!/^suite ran$/m.test(evidence.stdout));
    assert(
      evidence.stdout.includes(
        "ran tests/unit/added_test.ts tests/unit/covers_test.ts",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("when time runs out after the full suite the skipped affected command is logged and the suite result stands", async (context) => {
  const scratch = await committedScratch({ "src/code.ts": "export {};\n" });
  const marker = join(scratch.markers, "suite-done");
  const realNow = performance.now.bind(performance);
  context.mock.method(
    performance,
    "now",
    () => realNow() + (existsSync(marker) ? 5 * 60 * 60 * 1000 : 0),
  );
  const logged: string[] = [];
  const run = await runCheckExecutor({
    scratch,
    checks: ["test"],
    affectedTestsCommandId: "affected",
    output: {
      write: (_channel, chunk) => {
        logged.push(new TextDecoder().decode(chunk));
        return Promise.resolve();
      },
      sourceLost: () => Promise.resolve(),
    },
    commands: [
      {
        id: "test",
        argv: [...sh(`echo suite ran; : > '${marker}'`), "tests/unit/"],
      },
      {
        id: "affected",
        mode: "guide",
        argv: [...sh('echo "affected ran $*"'), "sh"],
      },
    ],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, true);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("suite ran"));
    assert(!evidence.stdout.includes("affected ran"));
    assert(
      logged.join("").includes(
        "changed-test pass was skipped for 1 changed test file",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("only safe unit test paths are selected and the rest is reported", async () => {
  const unit = (await changedTestLane(
    "test",
    ["node", "scripts/run-tests.ts", "unit"],
    tmpdir(),
  ))!;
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
  assertEquals(
    await changedTestLane("lint", ["eslint", "."], tmpdir()),
    undefined,
  );
  assertEquals(
    await changedTestLane("lint", ["eslint", "tests/unit/"], tmpdir()),
    undefined,
  );
  assertEquals(
    await changedTestLane("lint", ["eslint", "apps/worker/src"], tmpdir()),
    undefined,
  );
  assertEquals(
    (await changedTestLane("check", ["vitest", "run", "src/specs"], tmpdir()))
      ?.prefixes,
    ["src/specs/"],
  );
  assertEquals(withChangedTests(["pnpm", "test:unit"], ["a_test.ts"]), [
    "pnpm",
    "test:unit",
    "a_test.ts",
  ]);
});
