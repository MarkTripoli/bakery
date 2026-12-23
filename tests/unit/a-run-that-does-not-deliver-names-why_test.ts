import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  type DeliveryStepFact,
  readUndeliveredReason,
  UNDELIVERED_REASONS,
  undeliveredReason,
} from "../../apps/server/src/modules/work/undelivered-reason.ts";
import { readRunEndReason } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

const step = (
  action: string,
  status = "completed",
  output: unknown = {},
): DeliveryStepFact => ({ action, status, output });

const implement = (headSha = HEAD) =>
  step("harness.implement", "completed", { headSha, baseSha: BASE });

const delivered = (): DeliveryStepFact[] => [
  step("task.brief"),
  implement(),
  step("quality.check"),
  step("review.independent"),
  step("delivery.push_run_branch"),
  step("delivery.open_pull_request"),
];

const without = (action: string) =>
  delivered().filter((fact) => fact.action !== action);

test("a run that checked, reviewed, pushed and opened a pull request has no undelivered reason (#2283)", () => {
  assertEquals(undeliveredReason(delivered()), null);
});

test("a run whose implement step left the base unchanged names no_code_change (#2283)", () => {
  assertEquals(
    undeliveredReason([
      step("task.brief"),
      implement(BASE),
      step("quality.check"),
      step("review.independent"),
    ]),
    "no_code_change",
  );
});

test("a repair that changed code after an unchanged implement is a code change (#2283)", () => {
  assertEquals(
    undeliveredReason([
      ...delivered().filter((fact) => fact.action !== "harness.implement"),
      implement(BASE),
      step("harness.repair", "completed", { headSha: HEAD, baseSha: BASE }),
    ]),
    null,
  );
});

test("a run with no completed check names checks_not_run (#2283)", () => {
  assertEquals(undeliveredReason(without("quality.check")), "checks_not_run");
  assertEquals(
    undeliveredReason([
      ...without("quality.check"),
      step("quality.check", "skipped"),
    ]),
    "checks_not_run",
  );
});

test("a run with no completed review names review_not_run (#2283)", () => {
  assertEquals(
    undeliveredReason(without("review.independent")),
    "review_not_run",
  );
});

test("a push step that failed names push_refused (#2283)", () => {
  assertEquals(
    undeliveredReason([
      ...without("delivery.push_run_branch"),
      step("delivery.push_run_branch", "failed"),
    ]),
    "push_refused",
  );
});

test("a run that never pushed names push_not_run (#2283)", () => {
  assertEquals(
    undeliveredReason(without("delivery.push_run_branch")),
    "push_not_run",
  );
});

test("a run that pushed but opened no pull request names pull_request_not_opened (#2283)", () => {
  assertEquals(
    undeliveredReason(without("delivery.open_pull_request")),
    "pull_request_not_opened",
  );
});

test("a step with no recorded action counts as not run (#2283)", () => {
  assertEquals(
    undeliveredReason([
      ...without("quality.check"),
      { action: null, status: "completed", output: {} },
    ]),
    "checks_not_run",
  );
});

test("the undelivered reasons are the closed set the run read carries (#2283)", () => {
  assertEquals([...UNDELIVERED_REASONS], [
    "no_code_change",
    "checks_not_run",
    "review_not_run",
    "push_refused",
    "push_not_run",
    "pull_request_not_opened",
  ]);
});

function fakeTransaction(
  catalogKey: string | null,
  steps: readonly DeliveryStepFact[],
): { transaction: PgTransactionClient; queries: string[] } {
  const queries: string[] = [];
  const transaction = {
    query: (sql: string) => {
      queries.push(sql);
      const rows = sql.includes("bakery.workflow_versions")
        ? (catalogKey === null ? [] : [{ catalogKey }])
        : steps;
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  return { transaction, queries };
}

const runInput = {
  organizationId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  workflowVersionId: crypto.randomUUID(),
};

test("a Fixed coding run that would finish with no checks or review fails closed with the reason (#2283)", async () => {
  const noChecks = fakeTransaction("fixed-coding", without("quality.check"));
  assertEquals(
    await readUndeliveredReason(noChecks.transaction, runInput),
    "checks_not_run",
  );
  const noReview = fakeTransaction(
    "fixed-coding",
    without("review.independent"),
  );
  assertEquals(
    await readUndeliveredReason(noReview.transaction, runInput),
    "review_not_run",
  );
});

test("a Fixed coding run that delivered finishes (#2283)", async () => {
  const { transaction } = fakeTransaction("fixed-coding", delivered());
  assertEquals(await readUndeliveredReason(transaction, runInput), null);
});

test("the run read carries the undelivered reason a failed run ended on (#2283)", async () => {
  for (const reason of UNDELIVERED_REASONS) {
    const transaction = {
      query: () =>
        Promise.resolve({
          rows: [{
            operation: "workflow.plan_failed",
            details: { code: reason },
          }],
          rowCount: 1,
        }),
    } as unknown as PgTransactionClient;
    assertEquals(
      await readRunEndReason(transaction, runInput.organizationId, {
        id: runInput.runId,
        status: "failed",
      }),
      { code: reason },
    );
  }
});

test("a run of another workflow is never held to delivery (#2283)", async () => {
  const otherWorkflows = ["fixed-coding-reviewed", "content-factory", null];
  for (const catalogKey of otherWorkflows) {
    const { transaction, queries } = fakeTransaction(catalogKey, []);
    assertEquals(await readUndeliveredReason(transaction, runInput), null);
    assertEquals(queries.length, 1);
  }
  const unversioned = fakeTransaction("fixed-coding", []);
  assertEquals(
    await readUndeliveredReason(unversioned.transaction, {
      ...runInput,
      workflowVersionId: null,
    }),
    null,
  );
  assertEquals(unversioned.queries.length, 0);
});
