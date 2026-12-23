import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import { endReasonLine } from "../../apps/web/src/pages/task-run-end-reason.ts";
import { pushUnfinishedRunBranch } from "../../apps/server/src/modules/delivery/push-unfinished-run-branch.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { readRunEndReason } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const runId = crypto.randomUUID();
const organizationId = crypto.randomUUID();
const repositoryId = crypto.randomUUID();
const headSha = "b".repeat(40);

function world(
  facts: {
    status?: string;
    headSha?: string | null;
    push?: EngineStepResult;
  } = {},
) {
  const audits: { operation: string; outcome: string; details: unknown }[] = [];
  const pushes: EngineStepRequest[] = [];
  const head = facts.headSha === undefined ? headSha : facts.headSha;
  const query = (sql: string, params: unknown[] = []) => {
    if (sql.includes("insert into bakery.audit_events")) {
      audits.push({
        operation: String(params[2]),
        outcome: String(params[5]),
        details: JSON.parse(String(params[8])),
      });
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    const rows = sql.includes("from bakery.workflow_runs run")
      ? [{
        organizationId,
        taskId: crypto.randomUUID(),
        repositoryId,
        requestedBy: crypto.randomUUID(),
        status: facts.status ?? "failed",
      }]
      : sql.includes("from bakery.artifact_versions")
      ? head === null ? [] : [{ headSha: head }]
      : audits.filter((audit) =>
        audit.operation === "workflow.unfinished_branch_pushed"
      );
    return Promise.resolve({ rows, rowCount: rows.length });
  };
  const transaction = { query } as unknown as PgTransactionClient;
  const run = () =>
    pushUnfinishedRunBranch({
      transact: (work) => work(transaction),
      push: (request) => {
        pushes.push(request);
        return Promise.resolve(
          facts.push ?? {
            kind: "completed",
            output: { repositoryId, branch: "bakery/run-x", headSha },
          },
        );
      },
    }, runId);
  return { run, pushes, audits };
}

test("a failed run that changed files pushes its last commit and records the branch once (#2383)", async () => {
  const { run, pushes, audits } = world();
  assertEquals(await run(), null);
  assertEquals(pushes.map((push) => push.input), [{ headSha }]);
  assertEquals(audits, [{
    operation: "workflow.unfinished_branch_pushed",
    outcome: "succeeded",
    details: { repositoryId, branch: "bakery/run-x", headSha },
  }]);
  assertEquals(await run(), null);
  assertEquals(pushes.length, 1);
});

test("a run that did not fail, or changed no file, pushes nothing (#2383)", async () => {
  for (
    const facts of [
      { status: "completed" },
      { status: "canceled" },
      { status: "running" },
      { headSha: null },
    ]
  ) {
    const { run, pushes, audits } = world(facts);
    assertEquals(await run(), null);
    assertEquals([pushes.length, audits.length], [0, 0]);
  }
});

test("a push that cannot be made yet is asked again, and a refused one is recorded without ending anything again (#2383)", async () => {
  const pending = world({ push: { kind: "pending" } });
  assertEquals(await pending.run(), { retryAfterMs: 10_000 });
  assertEquals(pending.audits, []);
  const refused = world({
    push: { kind: "failed", code: "RUN_BRANCH_EXISTS", message: "exists" },
  });
  assertEquals(await refused.run(), null);
  assertEquals(refused.audits, [{
    operation: "workflow.unfinished_branch_push_failed",
    outcome: "failed",
    details: { code: "RUN_BRANCH_EXISTS", headSha },
  }]);
});

test("the run read names the pushed branch of a failure that recorded no end audit (#2383)", async () => {
  for (const latest of [[], [{ operation: "runs.reopen", details: null }]]) {
    const transaction = {
      query: (sql: string) =>
        Promise.resolve({
          rows: sql.includes("as branch")
            ? [{ branch: "bakery/run-x" }]
            : latest,
          rowCount: 1,
        }),
    } as unknown as PgTransactionClient;
    assertEquals(
      await readRunEndReason(transaction, organizationId, {
        id: runId,
        status: "failed",
      }),
      { code: "run_failed", branch: "bakery/run-x" },
    );
  }
});

test("a failed run with no end audit and no pushed branch has no end reason (#2383)", async () => {
  const transaction = {
    query: () => Promise.resolve({ rows: [], rowCount: 0 }),
  } as unknown as PgTransactionClient;
  assertEquals(
    await readRunEndReason(transaction, organizationId, {
      id: runId,
      status: "failed",
    }),
    null,
  );
});

test("the run read and its page name the branch a limit_reached run was pushed to (#2383)", async () => {
  const transaction = {
    query: (sql: string) =>
      Promise.resolve({
        rows: sql.includes("as branch") ? [{ branch: "bakery/run-x" }] : [{
          operation: "workflow.plan_failed",
          details: { code: "limit_reached" },
        }],
        rowCount: 1,
      }),
  } as unknown as PgTransactionClient;
  const reason = await readRunEndReason(transaction, organizationId, {
    id: runId,
    status: "failed",
  });
  assertEquals(reason, { code: "limit_reached", branch: "bakery/run-x" });
  const messages = english as Record<string, string>;
  const t = (key: string, values?: Record<string, string | number>): string =>
    (messages[key] ?? key).replace(
      /\{(\w+)\}/g,
      (_, name: string) => String(values?.[name] ?? ""),
    );
  assertEquals(
    endReasonLine(t, "failed", reason),
    "Why it failed: a repeat reached its limit of tries. Its changes are on branch bakery/run-x",
  );
});
