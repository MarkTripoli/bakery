import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  buildGitHubAppManifest,
  createFetchGitHubAppClient,
  GitHubReadFailure,
} from "../../apps/server/src/modules/integrations/github-app.ts";

/**
 * The Actions logs client against recorded GitHub answers: the jobs of a run,
 * a log reached through GitHub's one redirect, and the refusal an installation
 * without the Actions read permission gets.
 */

const FULL_NAME = "acme/widgets";
const RUN_ID = 50616089064;
const JOB_ID = 61000000001;
const LOG_URL =
  "https://pipelines.actions.githubusercontent.com/serviceHosts/abc/_apis/logs/1?sig=x";

const JOBS_BODY = {
  total_count: 2,
  jobs: [
    {
      id: JOB_ID,
      name: "unit",
      status: "completed",
      conclusion: "failure",
      html_url: "https://github.com/acme/widgets/actions/runs/1/job/1",
      steps: [
        {
          name: "Set up job",
          number: 1,
          status: "completed",
          conclusion: "success",
        },
        {
          name: "Run tests",
          number: 2,
          status: "completed",
          conclusion: "failure",
        },
      ],
    },
    {
      id: JOB_ID + 1,
      name: "lint",
      status: "completed",
      conclusion: "success",
      steps: [],
    },
  ],
};

const LOG_BODY = [
  "2026-12-20T01:00:00.0000000Z ##[group]Run tests",
  "2026-12-20T01:00:01.0000000Z not ok 1 - nightly sync",
  "2026-12-20T01:00:02.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

type Call = { url: string; init: RequestInit | undefined };

function clientWith(
  answer: (call: Call) => Response,
): { client: ReturnType<typeof createFetchGitHubAppClient>; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return Promise.resolve(answer(call));
  }) as typeof fetch;
  return { client: createFetchGitHubAppClient(fetcher), calls };
}

const signal = () => new AbortController().signal;

test("the manifest asks for Actions read", () => {
  const manifest = buildGitHubAppManifest("https://bakery.example.test");
  assertEquals(manifest.default_permissions["actions"], "read");
});

test("listActionsRunJobs keeps job names, conclusions and step results", async () => {
  const { client, calls } = clientWith(() => Response.json(JOBS_BODY));
  const page = await client.listActionsRunJobs(
    { token: "t", fullName: FULL_NAME, runId: RUN_ID, page: 1 },
    signal(),
  );
  assertEquals(page.totalCount, 2);
  assertEquals(page.hasNext, false);
  assertEquals(page.jobs[0].name, "unit");
  assertEquals(page.jobs[0].conclusion, "failure");
  assertEquals(page.jobs[0].steps[1], {
    number: 2,
    name: "Run tests",
    conclusion: "failure",
  });
  assert(
    calls[0].url.startsWith(
      `https://api.github.com/repos/acme/widgets/actions/runs/${RUN_ID}/jobs?`,
    ),
  );
});

test("readActionsJobLogs follows the one log redirect without the token", async () => {
  const { client, calls } = clientWith((call) =>
    call.url.startsWith("https://api.github.com/")
      ? new Response(null, { status: 302, headers: { location: LOG_URL } })
      : new Response(LOG_BODY, { status: 200 })
  );
  const outcome = await client.readActionsJobLogs(
    { token: "secret-token", fullName: FULL_NAME, jobId: JOB_ID },
    signal(),
  );
  assertEquals(outcome, { kind: "read", text: LOG_BODY, droppedBytes: 0 });
  assertEquals(calls.length, 2);
  assertEquals(
    calls[0].url,
    `https://api.github.com/repos/acme/widgets/actions/jobs/${JOB_ID}/logs`,
  );
  assertEquals(calls[1].url, LOG_URL);
  assertEquals(
    JSON.stringify(calls[1].init?.headers ?? {}).includes("secret-token"),
    false,
  );
});

test("readActionsJobLogs refuses a redirect to another host", async () => {
  const { client, calls } = clientWith(() =>
    new Response(null, {
      status: 302,
      headers: { location: "https://evil.example.test/log" },
    })
  );
  await assertRejects(() =>
    client.readActionsJobLogs(
      { token: "t", fullName: FULL_NAME, jobId: JOB_ID },
      signal(),
    )
  );
  assertEquals(calls.length, 1);
});

test("readActionsJobLogs keeps the tail of a log over the byte cap", async () => {
  const big = "x".repeat(9_000_000) + "\nTAIL-FAILURE";
  const { client } = clientWith(() => new Response(big, { status: 200 }));
  const outcome = await client.readActionsJobLogs(
    { token: "t", fullName: FULL_NAME, jobId: JOB_ID },
    signal(),
  );
  assertEquals(outcome.kind, "read");
  if (outcome.kind !== "read") return;
  assert(outcome.droppedBytes > 0);
  assert(outcome.text.endsWith("TAIL-FAILURE"));
  assertEquals(outcome.text.length + outcome.droppedBytes, big.length);
});

test("a 403 without Actions read is a permission refusal, not a throw", async () => {
  const { client } = clientWith(() =>
    Response.json({ message: "Resource not accessible by integration" }, {
      status: 403,
    })
  );
  assertEquals(
    await client.readActionsJobLogs(
      { token: "t", fullName: FULL_NAME, jobId: JOB_ID },
      signal(),
    ),
    { kind: "permission_refused" },
  );
});

test("a rate-limited log read still throws rate_limited", async () => {
  const { client } = clientWith(() =>
    new Response("{}", {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "9999999999",
      },
    })
  );
  const error = await assertRejects(() =>
    client.readActionsJobLogs(
      { token: "t", fullName: FULL_NAME, jobId: JOB_ID },
      signal(),
    )
  );
  assert(error instanceof GitHubReadFailure);
  assertEquals((error as GitHubReadFailure).kind, "rate_limited");
});

test("expired logs read as gone", async () => {
  const { client } = clientWith(() => new Response("{}", { status: 410 }));
  assertEquals(
    await client.readActionsJobLogs(
      { token: "t", fullName: FULL_NAME, jobId: JOB_ID },
      signal(),
    ),
    { kind: "gone" },
  );
});

test("listActionsRunJobs throws forbidden when the token lacks Actions read", async () => {
  const { client } = clientWith(() =>
    Response.json({ message: "Resource not accessible by integration" }, {
      status: 403,
    })
  );
  const error = await assertRejects(() =>
    client.listActionsRunJobs(
      { token: "t", fullName: FULL_NAME, runId: RUN_ID, page: 1 },
      signal(),
    )
  );
  assert(error instanceof GitHubReadFailure);
  assertEquals((error as GitHubReadFailure).kind, "forbidden");
});
