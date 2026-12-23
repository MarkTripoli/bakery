import { test } from "node:test";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  affectedTestsReport,
  integrationDatabaseEnvironment,
  selectAffectedTests,
  selectIntegrationTests,
} from "../../apps/worker/src/check-affected-tests.ts";
import {
  type IntegrationDatabaseProvider,
  staticIntegrationDatabase,
} from "../../apps/worker/src/integration-database.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  evidenceOf,
  exists,
  faultCode,
  runCheckExecutor,
  sh,
  waitFor,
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

test("a migration-only change selects the integration tests that pin migrations", () => {
  const pinning = {
    path: "tests/integration/migrations_test.ts",
    text: 'expect("0001_platform_bootstrap")',
  };
  assertEquals(
    selectIntegrationTests({
      changed: ["packages/persistence/migrations/0479_notice.sql"],
      tests: [pinning, ...INTEGRATION_TESTS],
    }),
    { files: [pinning.path], overflow: 0 },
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
    integrationDatabase: staticIntegrationDatabase({
      DATABASE_URL: "postgres://throwaway",
    }),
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
    assertEquals(evidence.stdout.includes("integration database"), false);
  } finally {
    await disposeRun(run);
  }
});

function recordingProvider(): {
  readonly provider: IntegrationDatabaseProvider;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const provider: IntegrationDatabaseProvider = {
    acquire: () => {
      calls.push("acquire");
      return Promise.resolve({
        name: "bakery_check_fake",
        environment: { DATABASE_URL: "postgres://fresh" },
        loopbackPorts: [],
        release: () => {
          calls.push("release");
          return Promise.resolve(true);
        },
      });
    },
    sweep: () => Promise.resolve(),
  };
  return { provider, calls };
}

for (
  const scenario of [
    { name: "passes", command: 'echo "integration ok"', result: "passed" },
    { name: "fails", command: "exit 4", result: "failed" },
  ]
) {
  test(`a throwaway integration database is created and removed once when the integration run ${scenario.name}`, async () => {
    const scratch = await committedScratch({
      "apps/server/src/code.ts": "export {};\n",
      "tests/integration/covers_test.ts":
        'import "../../apps/server/src/code.ts";\n',
    });
    const { provider, calls } = recordingProvider();
    const run = await runCheckExecutor({
      scratch,
      integrationDatabase: provider,
      integrationCommand: [...sh(scenario.command), "sh"],
      commands: [{
        id: "test",
        argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
      }],
    });
    try {
      assertEquals(calls, ["acquire", "release"]);
      const evidence = evidenceOf(run.publications, "test");
      assertEquals(evidence.result, scenario.result);
      assert(
        evidence.stdout.includes(
          "integration database bakery_check_fake created.",
        ),
      );
      assert(
        evidence.stdout.includes(
          "integration database bakery_check_fake removed.",
        ),
      );
    } finally {
      await disposeRun(run);
    }
  });
}

test("a throwaway integration database is removed when the integration command does not start", async () => {
  const scratch = await committedScratch({
    "apps/server/src/code.ts": "export {};\n",
    "tests/integration/covers_test.ts":
      'import "../../apps/server/src/code.ts";\n',
  });
  const { provider, calls } = recordingProvider();
  const run = await runCheckExecutor({
    scratch,
    integrationDatabase: provider,
    integrationCommand: ["/nonexistent/bakery-integration-command"],
    commands: [{
      id: "test",
      argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
    }],
  });
  try {
    assertEquals(calls, ["acquire", "release"]);
  } finally {
    await disposeRun(run);
  }
});

const SELECTED_INTEGRATION_FILES = {
  "apps/server/src/code.ts": "export {};\n",
  "tests/integration/covers_test.ts":
    'import "../../apps/server/src/code.ts";\n',
};

const UNIT_COMMAND = {
  id: "test",
  argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
};

test("a throwaway integration database is removed once when the run is canceled while it is being acquired", async () => {
  const scratch = await committedScratch(SELECTED_INTEGRATION_FILES);
  const controller = new AbortController();
  const calls: string[] = [];
  const run = await runCheckExecutor({
    scratch,
    signal: controller.signal,
    integrationDatabase: {
      acquire: () => {
        calls.push("acquire");
        controller.abort();
        return Promise.resolve({
          name: "bakery_check_fake",
          environment: { DATABASE_URL: "postgres://fresh" },
          loopbackPorts: [],
          release: () => {
            calls.push("release");
            return Promise.resolve(true);
          },
        });
      },
      sweep: () => Promise.resolve(),
    },
    integrationCommand: [...sh('echo "integration ok"'), "sh"],
    commands: [UNIT_COMMAND],
  });
  try {
    assertEquals(run.outcome.status, "canceled");
    assertEquals(calls, ["acquire", "release"]);
  } finally {
    await disposeRun(run);
  }
});

test("a throwaway integration database is removed once when the run is canceled during the integration command", async () => {
  const scratch = await committedScratch(SELECTED_INTEGRATION_FILES);
  const startedMarker = join(scratch.markers, "integration-started");
  const controller = new AbortController();
  const { provider, calls } = recordingProvider();
  const pending = runCheckExecutor({
    scratch,
    signal: controller.signal,
    integrationDatabase: provider,
    integrationCommand: [
      ...sh(`echo started > '${startedMarker}'; exec sleep 60`),
      "sh",
    ],
    commands: [UNIT_COMMAND],
  });
  await waitFor(() => exists(startedMarker), "integration command start");
  controller.abort();
  const run = await pending;
  try {
    assertEquals(run.outcome.status, "canceled");
    assertEquals(calls, ["acquire", "release"]);
  } finally {
    await disposeRun(run);
  }
});

test("a throwaway integration database is removed once when the integration teardown cannot be confirmed", async () => {
  const scratch = await committedScratch(SELECTED_INTEGRATION_FILES);
  const { provider, calls } = recordingProvider();
  const run = await runCheckExecutor({
    scratch,
    integrationDatabase: provider,
    groupKillExecutable: "/nonexistent/bakery-kill",
    killGroup: () => {
      throw Object.assign(new Error("group kill refused by the test"), {
        name: "PermissionDenied",
        code: "EPERM",
      });
    },
    limits: { outputBytes: 1_024 },
    integrationCommand: [
      ...sh("head -c 4096 /dev/zero | tr '\\0' x; exec sleep 5"),
      "sh",
    ],
    commands: [UNIT_COMMAND],
  });
  try {
    assertEquals(faultCode(run.outcome), "CHECK_HARNESS_TEARDOWN_UNCONFIRMED");
    assertEquals(calls, ["acquire", "release"]);
  } finally {
    await disposeRun(run);
  }
});

test("a provider that cannot create a database leaves the not-run notice", async () => {
  const scratch = await committedScratch({
    "apps/server/src/code.ts": "export {};\n",
    "tests/integration/covers_test.ts":
      'import "../../apps/server/src/code.ts";\n',
  });
  const run = await runCheckExecutor({
    scratch,
    integrationDatabase: {
      acquire: () => Promise.resolve(null),
      sweep: () => Promise.resolve(),
    },
    commands: [{
      id: "test",
      argv: [...sh('echo "unit ran"'), "sh", "tests/unit/"],
    }],
  });
  try {
    assert(
      evidenceOf(run.publications, "test").stdout.includes(
        "integration tests selected but not run: no database on this host",
      ),
    );
  } finally {
    await disposeRun(run);
  }
});

test("selected integration tests on a host without a database are reported beside the unit result", async () => {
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
    const evidence = evidenceOf(run.publications, "test");
    assertEquals(evidence.result, "passed");
    assert(evidence.stdout.includes("unit ran"));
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
