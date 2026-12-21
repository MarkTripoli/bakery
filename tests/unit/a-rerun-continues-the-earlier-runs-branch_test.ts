import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import {
  readRunStartPoint,
  rerunStartPoint,
  startPointForRerun,
} from "../../apps/server/src/modules/delivery/continued-pull-request.ts";
import {
  runContinuesFrom,
  runStartPointOf,
} from "../../packages/contracts/src/continued-pull-request.ts";
import { runStartPointLines } from "../../apps/web/src/pages/run-start-point.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const HEAD = "d".repeat(40);
const REPOSITORY = "00000000-0000-4000-8000-000000000002";
const TASK = { id: "task", repository_id: REPOSITORY };

function answering(rows: readonly Record<string, unknown>[]) {
  const asked: { text: string; values: unknown[] }[] = [];
  const transaction = {
    query: (text: string, values: unknown[]) => {
      asked.push({ text, values });
      return Promise.resolve({ rows });
    },
  } as unknown as PgTransactionClient;
  return { transaction, asked };
}

test("a rerun without start fresh continues the branch the earlier run pushed", async () => {
  const { transaction, asked } = answering([
    { branch: "bakery/run-earlier", head_sha: HEAD, delivered: false },
  ]);
  const start = await startPointForRerun(transaction, "org", TASK, false);
  assertEquals(start, {
    continuesBranch: {
      repositoryId: REPOSITORY,
      branch: "bakery/run-earlier",
      headSha: HEAD,
    },
  });
  assertEquals(asked[0]!.values, ["org", "task", REPOSITORY]);
  assertEquals(asked[0]!.text.includes("order by run.created_at desc"), true);
  const snapshot = { ...start };
  assertEquals(runContinuesFrom(snapshot), HEAD);
  assertEquals(
    withRunIdentity({}, {
      action: "harness.implement",
      startFresh: false,
      continueFrom: runContinuesFrom(snapshot) ?? undefined,
      repository: true,
      runId: "run",
    }).continueFrom,
    HEAD,
  );
});

test("a rerun that starts fresh starts from the base commit and says why", async () => {
  const { transaction, asked } = answering([
    { branch: "bakery/run-earlier", head_sha: HEAD, delivered: false },
  ]);
  const start = await startPointForRerun(transaction, "org", TASK, true);
  assertEquals(start, { startsFromBase: { reason: "start_fresh" } });
  assertEquals(asked.length, 0);
  assertEquals(runContinuesFrom(start), null);
});

test("a rerun falls back to the base commit with a recorded reason", async () => {
  assertEquals(
    await startPointForRerun(answering([]).transaction, "org", TASK, false),
    { startsFromBase: { reason: "no_earlier_run" } },
  );
  assertEquals(
    await startPointForRerun(
      answering([{ branch: null, head_sha: null, delivered: false }])
        .transaction,
      "org",
      TASK,
      false,
    ),
    { startsFromBase: { reason: "earlier_run_pushed_no_branch" } },
  );
  assertEquals(
    rerunStartPoint({
      repositoryId: REPOSITORY,
      branch: "bakery/run-earlier",
      headSha: HEAD,
      delivered: true,
    }, false),
    { startsFromBase: { reason: "earlier_branch_delivered" } },
  );
  assertEquals(
    rerunStartPoint({
      repositoryId: REPOSITORY,
      branch: "bad..branch",
      headSha: HEAD,
      delivered: false,
    }, false),
    { startsFromBase: { reason: "earlier_run_pushed_no_branch" } },
  );
});

test("a task without a repository records no start point", async () => {
  const { transaction, asked } = answering([]);
  assertEquals(
    await startPointForRerun(transaction, "org", {
      id: "task",
      repository_id: null,
    }, false),
    null,
  );
  assertEquals(asked.length, 0);
});

test("a run continuing a pull request still starts from the pull request head", () => {
  const prHead = "e".repeat(40);
  assertEquals(
    runContinuesFrom({
      continuesPullRequest: {
        number: 7,
        repositoryId: REPOSITORY,
        branch: "bakery/run-pr",
        headSha: prHead,
      },
    }),
    prHead,
  );
});

const messages = english as Record<string, string>;
const translate = (key: string): string => messages[key] ?? key;

test("the run read names a continued branch from the frozen snapshot", async () => {
  const continued = {
    continuesBranch: {
      repositoryId: REPOSITORY,
      branch: "bakery/run-earlier",
      headSha: HEAD,
    },
  };
  const { transaction, asked } = answering([{ snapshot: continued }]);
  assertEquals(await readRunStartPoint(transaction, "org", "run"), {
    startPoint: "continues_branch",
  });
  assertEquals(asked[0]!.values, ["org", "run"]);
  assertEquals(
    runStartPointOf({
      continuesPullRequest: {
        number: 7,
        repositoryId: REPOSITORY,
        branch: "bakery/run-earlier",
        headSha: HEAD,
      },
    }),
    "continues_branch",
  );
});

test("the run read gives the reason a run started from the base", async () => {
  for (
    const reason of [
      "start_fresh",
      "no_earlier_run",
      "earlier_run_pushed_no_branch",
      "earlier_branch_delivered",
    ] as const
  ) {
    const { transaction } = answering([
      { snapshot: { startsFromBase: { reason } } },
    ]);
    assertEquals(await readRunStartPoint(transaction, "org", "run"), {
      startPoint: reason,
    });
  }
  const older = answering([{ snapshot: { inputs: {} } }]);
  assertEquals(await readRunStartPoint(older.transaction, "org", "run"), {});
  assertEquals(
    runStartPointOf({ startsFromBase: { reason: "continues_branch" } }),
    null,
  );
});

test("the run page says where the run started, with the reason on a muted line", () => {
  assertEquals(runStartPointLines(translate, "continues_branch"), {
    line: "Continues from the last run's branch",
    reason: null,
  });
  assertEquals(runStartPointLines(translate, "start_fresh"), {
    line: "Starts fresh from main",
    reason: "You chose to start fresh.",
  });
  assertEquals(runStartPointLines(translate, "no_earlier_run"), {
    line: "Starts fresh from main",
    reason: "This task has no earlier run to continue.",
  });
  assertEquals(runStartPointLines(translate, "earlier_run_pushed_no_branch"), {
    line: "Starts fresh from main",
    reason: "The last run did not push a branch.",
  });
  assertEquals(runStartPointLines(translate, "earlier_branch_delivered"), {
    line: "Starts fresh from main",
    reason: "The last run's pull request was merged or closed.",
  });
  assertEquals(runStartPointLines(translate, undefined), null);
});
