import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  linkedActionsRuns,
  readFailingJobsContext,
} from "../../apps/server/src/modules/integrations/failing-actions-context.ts";
import type {
  GitHubActionsJob,
  GitHubJobLogOutcome,
} from "../../apps/server/src/modules/integrations/github-app.ts";
import { GitHubReadFailure } from "../../apps/server/src/modules/integrations/github-transport.ts";

const T = "2026-12-20T01:00:00.0000000Z ";
const RUN = { fullName: "adyton/bakery", runId: 50616089064 };

const JOBS: GitHubActionsJob[] = [
  {
    id: 11,
    name: "unit",
    status: "completed",
    conclusion: "failure",
    steps: [
      { number: 1, name: "Set up job", conclusion: "success" },
      { number: 2, name: "Run tests", conclusion: "failure" },
    ],
  },
  {
    id: 12,
    name: "lint",
    status: "completed",
    conclusion: "success",
    steps: [],
  },
];

const LOG = [
  `${T}##[group]Set up job`,
  `${T}setup noise`,
  `${T}##[endgroup]`,
  `${T}##[group]Run tests`,
  `${T}not ok 1 - nightly sync`,
  `${T}##[error]Process completed with exit code 1.`,
].join("\n");

function reader(log: () => Promise<GitHubJobLogOutcome>) {
  return {
    listActionsRunJobs: () =>
      Promise.resolve({ jobs: JOBS, hasNext: false, totalCount: 2 }),
    readActionsJobLogs: log,
  };
}

test("linkedActionsRuns finds each linked run once", () => {
  const url = "https://github.com/adyton/bakery/actions/runs/50616089064";
  assertEquals(
    linkedActionsRuns(`Nightly red: ${url}/job/3 and again ${url}.`),
    [RUN],
  );
  assertEquals(linkedActionsRuns("no link here"), []);
});

test("failing job names and failing lines reach the context", async () => {
  const result = await readFailingJobsContext(
    reader(() => Promise.resolve({ kind: "read", text: LOG, droppedBytes: 0 })),
    { token: "t", run: RUN, signal: AbortSignal.timeout(1000) },
  );
  assertEquals(result.kind, "context");
  assert(result.text.includes("Failing job: unit"));
  assert(result.text.includes("not ok 1 - nightly sync"));
  assert(!result.text.includes("Failing job: lint"));
});

test("an oversized log keeps failing steps and states the cut", async () => {
  const big = LOG + "\n" + `${T}x`.repeat(10) + "\n" +
    Array.from({ length: 2000 }, (_, i) => `${T}filler ${i}`).join("\n");
  const result = await readFailingJobsContext(
    reader(() => Promise.resolve({ kind: "read", text: big, droppedBytes: 0 })),
    {
      token: "t",
      run: RUN,
      signal: AbortSignal.timeout(1000),
      totalBytes: 2048,
    },
  );
  assertEquals(result.kind, "context");
  assert(result.text.includes("[log cut:"));
});

test("a refused log read says so and carries on", async () => {
  const result = await readFailingJobsContext(
    reader(() => Promise.resolve({ kind: "permission_refused" })),
    { token: "t", run: RUN, signal: AbortSignal.timeout(1000) },
  );
  assertEquals(result.kind, "refused");
  assert(result.text.includes("Actions read permission"));
  assert(result.text.includes("Continuing without them"));
});

test("a refused jobs list is the same plain refusal", async () => {
  const github = {
    listActionsRunJobs: () =>
      Promise.reject(new GitHubReadFailure("forbidden", null)),
    readActionsJobLogs: () => Promise.resolve({ kind: "gone" as const }),
  };
  const result = await readFailingJobsContext(github, {
    token: "t",
    run: RUN,
    signal: AbortSignal.timeout(1000),
  });
  assertEquals(result.kind, "refused");
});
