import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  affectedTestsReport,
  selectAffectedTests,
} from "../../apps/worker/src/check-affected-tests.ts";

const PINNED_LIST_TEST = "tests/unit/implement-local-skill-catalog-publication_test.ts";
const PINNED_LIST_TEXT = [
  'const pinned = [',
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
  assertEquals(selection, { kind: "tests", files: [PINNED_LIST_TEST], overflow: 0 });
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
    affectedTestsReport({ kind: "tests", files: [PINNED_LIST_TEST], overflow: 0 }),
    `[bakery] affected tests: running 1 unit test file covering the changed files:\n  ${PINNED_LIST_TEST}\n`,
  );
  assertEquals(
    affectedTestsReport({ kind: "command", argv: ["pnpm", "t"] }),
    "[bakery] affected tests: running the configured command: pnpm t\n",
  );
});
