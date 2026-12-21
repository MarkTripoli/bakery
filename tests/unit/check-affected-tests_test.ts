import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  affectedTestsReport,
  integrationDatabaseEnvironment,
  selectAffectedTests,
  selectIntegrationTests,
} from "../../apps/worker/src/check-affected-tests.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const PINNED_LIST_TEST =
  "tests/unit/implement-local-skill-catalog-publication_test.ts";
const PINNED_LIST_TEXT = [
  "const pinned = [",
  '  "0456_run_step_dispatch_update_grant",',
  '  "0457_job_attempt_claim_actions",',
  "];",
].join("\n");

const TESTS = [
  { path: PINNED_LIST_TEST, text: PINNED_LIST_TEXT },
  {
    path: "tests/unit/check-report_test.ts",
    text: 'import "../../apps/server/src/modules/delivery/check-report.ts";',
  },
  { path: "tests/unit/unrelated_test.ts", text: "export {};" },
];

test("a migration added without updating the pinned list selects the pinned-list test", () => {
  const selection = selectAffectedTests({
    changed: [
      "apps/server/src/modules/integrations/migrations/bakery/0458_pull_request_run_update_grant.sql",
    ],
    tests: TESTS,
  });
  assertEquals(selection, {
    kind: "tests",
    files: [PINNED_LIST_TEST],
    overflow: 0,
  });
});

test("a changed source file selects the tests that import it", () => {
  const selection = selectAffectedTests({
    changed: ["apps/server/src/modules/delivery/check-report.ts"],
    tests: TESTS,
  });
  assertEquals(selection, {
    kind: "tests",
    files: ["tests/unit/check-report_test.ts"],
    overflow: 0,
  });
});

test("a docs-only change selects nothing and reports no run", () => {
  const selection = selectAffectedTests({
    changed: ["docs/technical-design/22-repository-rules.md", "README.md"],
    tests: TESTS,
    configuredArgv: ["pnpm", "test:affected"],
  });
  assertEquals(selection, { kind: "none", reason: "docs_only" });
});

test("an empty diff selects nothing", () => {
  assertEquals(selectAffectedTests({ changed: [], tests: TESTS }), {
    kind: "none",
    reason: "no_changes",
  });
});

test("a configured command is used verbatim with the changed code paths", () => {
  const selection = selectAffectedTests({
    changed: ["apps/server/src/a.ts", "docs/x.md"],
    tests: TESTS,
    configuredArgv: ["pnpm", "test:affected"],
  });
  assertEquals(selection, {
    kind: "command",
    argv: ["pnpm", "test:affected", "apps/server/src/a.ts"],
  });
});

test("a change no test covers selects no file and says so", () => {
  const selection = selectAffectedTests({
    changed: ["apps/server/src/lonely.ts"],
    tests: TESTS,
  });
  assertEquals(selection, { kind: "tests", files: [], overflow: 0 });
  assertEquals(
    affectedTestsReport(selection),
    "[bakery] affected tests: no unit test covers the changed files.\n",
  );
});

test("the report names the selected files and the configured command", () => {
  assertEquals(
    affectedTestsReport({
      kind: "tests",
      files: [PINNED_LIST_TEST],
      overflow: 0,
    }),
    `[bakery] affected tests: running 1 unit test file covering the changed files:\n  ${PINNED_LIST_TEST}\n`,
  );
  assertEquals(
    affectedTestsReport({ kind: "command", argv: ["pnpm", "t"] }),
    "[bakery] affected tests: running the configured command: pnpm t\n",
  );
});

test("a configured affected-tests command that exits non-zero fails the check", async () => {
  const scratch = await committedScratch({ "src/code.ts": "export {};\n" });
  const run = await runCheckExecutor({
    scratch,
    checks: ["test"],
    affectedTestsCommandId: "affected",
    commands: [
      { id: "test", argv: [...sh("echo suite ran"), "tests/unit/"] },
      {
        id: "affected",
        mode: "guide",
        argv: [...sh('echo "affected ran $*"; exit 7'), "sh"],
      },
    ],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assertEquals(evidence.exitCode, 7);
    assert(evidence.stdout.includes("affected ran src/code.ts"));
  } finally {
    await disposeRun(run);
  }
});

test("an affected unit test selected by the runner is merged into the run and its failure fails the check", async () => {
  const scratch = await committedScratch({
    "src/code.ts": "export {};\n",
    "tests/unit/covers_test.ts": 'import "../../src/code.ts"; // FAIL\n',
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "test",
      argv: [
        ...sh(
          'for file in "$@"; do if grep -q FAIL "$file"; then echo "not ok $file"; exit 3; fi; echo "ok $file"; done',
        ),
        "sh",
        "tests/unit/",
      ],
    }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assertEquals(evidence.exitCode, 3);
    assert(evidence.stdout.includes("not ok tests/unit/covers_test.ts"));
  } finally {
    await disposeRun(run);
  }
});

const STAGE_ADMISSION = "apps/server/src/modules/work/stage-admission.ts";
const APPROVALS_TEST =
  "tests/integration/persist-scoped-workflow-approvals_test.ts";

const INTEGRATION_TESTS = [
  {
    path: APPROVALS_TEST,
    text: `import { admit } from "../../${STAGE_ADMISSION}";`,
  },
  {
    path: "tests/integration/scim_test.ts",
    text: 'import "../../apps/server/src/modules/integrations/scim.ts";',
  },
  { path: "tests/unit/stage-admission_test.ts", text: STAGE_ADMISSION },
];

test("a server module change selects the integration tests that import it", () => {
  assertEquals(
    selectIntegrationTests({
      changed: [STAGE_ADMISSION],
      tests: INTEGRATION_TESTS,
    }),
    { files: [APPROVALS_TEST], overflow: 0 },
  );
});

test("a docs-only or non-server change selects no integration tests", () => {
  assertEquals(
    selectIntegrationTests({
      changed: ["docs/technical-design/22-repository-rules.md"],
      tests: INTEGRATION_TESTS,
    }),
    { files: [], overflow: 0 },
  );
  assertEquals(
    selectIntegrationTests({
      changed: ["apps/web/src/page.ts"],
      tests: INTEGRATION_TESTS,
    }),
    { files: [], overflow: 0 },
  );
});

test("the integration database environment needs every connection variable", () => {
  assertEquals(
    integrationDatabaseEnvironment({ DATABASE_URL: "postgres://x" }),
    null,
  );
  const urls = {
    BAKERY_TEST_DATABASE_URL: "a",
    BAKERY_TEST_APP_DATABASE_URL: "b",
    BAKERY_TEST_ADMIN_DATABASE_URL: "c",
  };
  assertEquals(integrationDatabaseEnvironment(urls), null);
  assertEquals(
    integrationDatabaseEnvironment({
      DATABASE_URL: "a",
      BAKERY_APP_DATABASE_URL: "b",
      BAKERY_ADMIN_DATABASE_URL: "c",
      BAKERY_TEST_DATABASE_RESET_CONFIRMATION: "RESET_BAKERY_TEST_DATABASE",
    }),
    null,
  );
  const environment = integrationDatabaseEnvironment({
    ...urls,
    BAKERY_TEST_DATABASE_RESET_CONFIRMATION: "RESET_BAKERY_TEST_DATABASE",
  });
  assertEquals(environment?.DATABASE_URL, "a");
  assertEquals(environment?.BAKERY_APP_DATABASE_URL, "b");
  assertEquals(
    environment?.BAKERY_TEST_DATABASE_RESET_CONFIRMATION,
    "RESET_BAKERY_TEST_DATABASE",
  );
  assertEquals(environment?.BAKERY_TEST_DATABASE_ALLOW_REMOTE_RESET, undefined);
});

test("a selected integration test that fails fails the test check", async () => {
  const scratch = await committedScratch({
    "apps/server/src/code.ts": "export {};\n",
    "tests/integration/covers_test.ts":
      'import "../../apps/server/src/code.ts";\n',
  });
  const run = await runCheckExecutor({
    scratch,
    integrationDatabase: { DATABASE_URL: "postgres://throwaway" },
    integrationCommand: [
      ...sh('echo "integration $DATABASE_URL $*"; echo "not ok"; exit 4'),
      "sh",
    ],
    commands: [{
      id: "test",
      argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
    }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "failed");
    assertEquals(evidence.exitCode, 4);
    assert(
      evidence.stdout.includes(
        "integration postgres://throwaway tests/integration/covers_test.ts",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("selected integration tests on a host without a database are reported, not passed", async () => {
  const scratch = await committedScratch({
    "apps/server/src/code.ts": "export {};\n",
    "tests/integration/covers_test.ts":
      'import "../../apps/server/src/code.ts";\n',
  });
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "test",
      argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
    }],
  });
  try {
    assertEquals(completedResult(run.outcome).allRequired, false);
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "unavailable");
    assert(
      evidence.stdout.includes(
        "integration tests selected but not run: no database on this host",
      ),
    );
    assert(evidence.stdout.includes("tests/integration/covers_test.ts"));
  } finally {
    await disposeRun(run);
  }
});

test("a configured affected-tests command id missing from the policy stops the test check instead of passing", async () => {
  const scratch = await committedScratch({ "src/code.ts": "export {};\n" });
  const run = await runCheckExecutor({
    scratch,
    checks: ["test"],
    affectedTestsCommandId: "absent",
    commands: [{ id: "test", argv: [...sh("echo suite ran"), "tests/unit/"] }],
  });
  try {
    const result = completedResult(run.outcome);
    assertEquals(result.allRequired, false);
    const test = result.observations.find((entry) => entry.checkId === "test");
    assertEquals(test?.reason, "command_missing");
  } finally {
    await disposeRun(run);
  }
});
