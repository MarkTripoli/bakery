import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createOpenPullRequestStepRunner,
  unrecordedPullRequestReason,
} from "../../apps/server/src/modules/delivery/open-pull-request-step.ts";
import type { openPullRequestForRun } from "../../apps/server/src/modules/delivery/pull-request-registration.ts";
import type { ReconcileDependencies } from "../../apps/server/src/modules/integrations/reconcile.ts";
import { registerPullRequest } from "../../apps/server/src/modules/integrations/pull-requests.ts";
import { createTranslator } from "@bakery/i18n";
import { endedRunLine } from "../../apps/web/src/pages/task-timeline.ts";
import { stepFaultOf } from "../../apps/web/src/pages/task-run-wait/run-wait.ts";
import type {
  PgDatabase,
  PgTransactionClient,
} from "../../apps/server/src/platform/database.ts";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const TASK = "00000000-0000-4000-8000-0000000000b1";
const REPOSITORY = "00000000-0000-4000-8000-000000000001";
const PR_ROW = "00000000-0000-4000-8000-0000000000c1";
const FIRST_RUN = "00000000-0000-4000-8000-0000000000d1";
const NEXT_RUN = "00000000-0000-4000-8000-0000000000d2";
const PUSHED = "a1995e5f5".padEnd(40, "0");

type PullRequestOutput = Awaited<ReturnType<typeof openPullRequestForRun>>;

function store(options: { denyUpdate: boolean }) {
  const row = {
    id: PR_ROW,
    organizationId: ORG,
    taskId: TASK,
    repositoryId: REPOSITORY,
    providerNumber: 2046,
    url: "https://example.test/pull/2046",
    headSha: "b".repeat(40),
    baseSha: "c".repeat(40),
    status: "open",
    mergedSha: null,
    additions: null,
    deletions: null,
    changedFiles: null,
    providerUpdatedAt: null,
    observedStartedAt: null,
    lastObservedAt: null,
    runId: FIRST_RUN as string,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    version: 1,
  };
  let updates = 0;
  const transaction = {
    query: (text: string, values: unknown[]) => {
      if (text.includes("insert into")) return Promise.resolve({ rows: [] });
      if (text.includes("update bakery.pull_requests")) {
        if (options.denyUpdate) {
          return Promise.reject(
            Object.assign(
              new Error("permission denied for table pull_requests"),
              { code: "42501" },
            ),
          );
        }
        updates += 1;
        row.runId = values[2] as string;
        row.headSha = values[3] as string;
        row.version += 1;
      }
      return Promise.resolve({ rows: [{ ...row }] });
    },
  } as unknown as PgTransactionClient;
  return { transaction, row, updates: () => updates };
}

const registration = {
  organizationId: ORG,
  taskId: TASK,
  repositoryId: REPOSITORY,
  providerNumber: 2046,
  url: "https://example.test/pull/2046",
  headSha: PUSHED,
  baseSha: "c".repeat(40),
  runId: NEXT_RUN,
};

test("a continued pull request run takes over the row and the step can complete", async () => {
  const { transaction, row, updates } = store({ denyUpdate: false });
  const result = await registerPullRequest(transaction, registration, {
    continuesEarlierRun: true,
  });
  assertEquals(result.created, false);
  assertEquals(result.pullRequest.runId, NEXT_RUN);
  assertEquals(result.pullRequest.headSha, PUSHED);
  assertEquals(row.version, 2);
  assertEquals(updates(), 1);
});

test("retrying the completed continued pull request step changes nothing more", async () => {
  const { transaction, row, updates } = store({ denyUpdate: false });
  await registerPullRequest(transaction, registration, {
    continuesEarlierRun: true,
  });
  const retried = await registerPullRequest(transaction, registration, {
    continuesEarlierRun: true,
  });
  assertEquals(retried.created, false);
  assertEquals(retried.pullRequest.runId, NEXT_RUN);
  assertEquals(row.version, 2);
  assertEquals(updates(), 1);
});

test("the unrecorded pull request reason names the failure and where the push landed", () => {
  const withHead = unrecordedPullRequestReason(
    "WORKFLOW_DATABASE_PERMISSION_DENIED",
    "bakery/run-earlier",
    PUSHED,
  );
  assertEquals(
    withHead,
    `Bakery could not record the pull request (WORKFLOW_DATABASE_PERMISSION_DENIED). The push landed: bakery/run-earlier is at ${PUSHED}. Retry this step; do not re-run the task.`,
  );
  assertEquals(
    unrecordedPullRequestReason("X", "bakery/run-earlier", undefined).includes(
      "The push to bakery/run-earlier landed before this step failed.",
    ),
    true,
  );
});

test("the run page failure card words OPEN_PULL_REQUEST_FAILED as a push that landed, and keeps the stored reason in its details", () => {
  const t = createTranslator({ locale: "en", surface: "unit" });
  const reason = unrecordedPullRequestReason(
    "WORKFLOW_DATABASE_PERMISSION_DENIED",
    "bakery/run-earlier",
    undefined,
  );
  const error = { code: "OPEN_PULL_REQUEST_FAILED", message: reason };
  const failed = { status: "failed" as const, stepKey: "deliver.open", error };
  const line = endedRunLine(
    t,
    { status: "failed", seatLimitStop: false },
    [{ ...failed, passes: [] }],
    true,
  );
  assertEquals(line.kind, "reason");
  const text = (line as { text: string }).text;
  assertEquals(text.includes("The push landed"), true);
  assertEquals(text.includes("Retry this step"), true);
  assertEquals(text.startsWith("tasks.run."), false);
  const fault = stepFaultOf(error);
  assertEquals(fault.code, "OPEN_PULL_REQUEST_FAILED");
  assertEquals(fault.message, reason);
});

function runnerWith(open: () => Promise<unknown>) {
  return createOpenPullRequestStepRunner({
    database: {} as unknown as PgDatabase,
    registration: {} as unknown as ReconcileDependencies,
    open: open as unknown as typeof openPullRequestForRun,
  });
}

const step = {
  organizationId: ORG,
  runId: NEXT_RUN,
  taskId: TASK,
  repositoryId: REPOSITORY,
  requestedBy: "00000000-0000-4000-8000-0000000000e1",
  traceId: "0".repeat(32),
  stepKey: "deliver.open",
  iteration: 1,
  action: "delivery.open_pull_request",
  input: { headBranch: "bakery/run-earlier" },
};

test("the open step fails with the push landed reason when recording is denied, and completes on retry", async () => {
  const output = { runId: NEXT_RUN, providerNumber: 2046 };
  let deny = true;
  const runner = runnerWith(() =>
    deny
      ? Promise.reject(
        Object.assign(
          new Error("permission denied for table pull_requests"),
          { code: "42501" },
        ),
      )
      : Promise.resolve(output as unknown as PullRequestOutput)
  );
  const failure = await runner.run(step);
  assertEquals(failure, {
    kind: "failed",
    code: "OPEN_PULL_REQUEST_FAILED",
    message: unrecordedPullRequestReason(
      "WORKFLOW_DATABASE_PERMISSION_DENIED",
      "bakery/run-earlier",
      undefined,
    ),
  });
  deny = false;
  assertEquals(await runner.run(step), { kind: "completed", output });
});

test("the open step refuses a description reference that names no headSha", async () => {
  const runner = runnerWith(() => Promise.reject(new Error("must not open")));
  const result = await runner.run({
    ...step,
    input: {
      headBranch: "bakery/run-earlier",
      description: {
        artifactId: "00000000-0000-4000-8000-0000000000f1",
        versionId: "00000000-0000-4000-8000-0000000000f2",
        sha256: "a".repeat(64),
      },
    },
  });
  assertEquals(result, {
    kind: "failed",
    code: "PULL_REQUEST_DESCRIPTION_REFUSED",
    message: "description_without_head_sha",
  });
});

test("the open step lets a transient recording error through so the engine retries it", async () => {
  const transient = new Error("Connection terminated unexpectedly");
  const runner = runnerWith(() => Promise.reject(transient));
  let thrown: unknown;
  try {
    await runner.run(step);
  } catch (error) {
    thrown = error;
  }
  assertEquals(thrown, transient);
});
