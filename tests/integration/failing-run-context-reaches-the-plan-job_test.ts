import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createFailingRunContextReader } from "../../apps/server/src/modules/delivery/failing-run-context.ts";
import {
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { claimAt } from "../helpers/claim-plan-step.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";

// #2204. The real plan-step dispatch (claim, admission, job input) runs with
// the real reader over recorded GitHub Actions responses: the plan job's prompt
// carries the failing job and its lines, or a plain refusal statement.

const withFixture = <T>(work: Parameters<typeof withWorkerFixture<T>>[0]) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

const ORG = "00000000-0000-4000-8000-000000000001";
const TASK = "00000000-0000-4000-8000-000000000002";
const REPO = "00000000-0000-4000-8000-000000000003";
const CONNECTION = "00000000-0000-4000-8000-000000000004";
const LINK = "https://github.com/adyton/bakery/actions/runs/777";

const LOG = [
  "2026-12-20T01:00:00.0000000Z ##[group]Run tests",
  "2026-12-20T01:00:00.0000000Z not ok 1 - nightly sync",
  "2026-12-20T01:00:00.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

/** The reader's own reads, answered from recorded rows, and a recorded GitHub. */
function recordedReader(mint: "token" | "refused") {
  const query = (sql: string) => {
    let rows: unknown[] = [];
    if (sql.includes("integration_app_registrations")) {
      rows = [{
        registrationId: "reg",
        appId: "1",
        clientId: "c",
        clientSecretId: "cs",
        clientRevision: 1,
        clientKeyId: "k",
        clientCiphertext: new Uint8Array(),
        clientNonce: new Uint8Array(),
        keySecretId: "ks",
        keyRevision: 1,
        keyKeyId: "k",
        keyCiphertext: new Uint8Array(),
        keyNonce: new Uint8Array(),
      }];
    } else if (sql.includes("run.organization_id")) {
      rows = [{
        organization_id: ORG,
        task_id: TASK,
        repository_id: REPO,
        title: "Nightly red",
        description: LINK,
      }];
    } else if (sql.includes("as connection_id") && sql.includes("where")) {
      rows = sql.includes("from bakery.tasks as task")
        ? [{
          connection_id: CONNECTION,
          installation_id: "inst",
          installation_external_id: "42",
          registration_id: "reg",
          resource_id: "res",
          resource_external_id: "99",
          display_name: "adyton/bakery",
          connection_status: "enabled",
          installation_status: "enabled",
        }]
        : [{ connection_id: CONNECTION }];
    } else if (sql.includes("select id from bakery.repositories")) {
      rows = [{ id: REPO }];
    } else if (sql.includes("select id from bakery.workflow_runs")) {
      rows = [{ id: "00000000-0000-4000-8000-000000000005" }];
    }
    return Promise.resolve({ rows, rowCount: rows.length });
  };
  const registration = {
    database: {
      connect: () => Promise.resolve({ query, release: () => {} }),
      query,
    },
    broker: {
      generation: () => 1,
      token: () =>
        Promise.resolve(
          mint === "refused"
            ? { kind: "refused" as const }
            : { kind: "minted" as const, token: "tok" },
        ),
      forget: () => {},
    },
    github: {
      listActionsRunJobs: () =>
        Promise.resolve({
          jobs: [{
            id: 11,
            name: "unit",
            status: "completed",
            conclusion: "failure",
            steps: [{ number: 1, name: "Run tests", conclusion: "failure" }],
          }],
          hasNext: false,
          totalCount: 1,
        }),
      readActionsJobLogs: () =>
        Promise.resolve({ kind: "read" as const, text: LOG, droppedBytes: 0 }),
    },
  };
  return createFailingRunContextReader(registration as never);
}

async function planJobPrompt(
  fixture: Parameters<Parameters<typeof withFixture>[0]>[0],
  mint: "token" | "refused",
) {
  const agent = await seedFundedCodingAgent(fixture, fixture, `plan-${mint}`);
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository, {
    title: `red ${crypto.randomUUID().slice(0, 8)}`,
  });
  const run = await expectJson<{ id: string }>(
    await startPresetRun(fixture, fixture, task, repository, {
      extra: { presetId: "deliver-oneshot", gates: "none" },
    }),
    201,
  );
  const plan = await claimAt(fixture, run.id, "plan", recordedReader(mint));
  const input = plan.assignment.input as { prompt?: unknown };
  assert(typeof input.prompt === "string");
  const dispatch = (await fixture.pgDatabase.query<
    { failingRunContext: string | null }
  >(
    `select dispatch->>'failingRunContext' as "failingRunContext"
       from bakery.run_steps where run_id = $1 and step_key = 'plan'`,
    [run.id],
  )).rows[0];
  return { prompt: input.prompt, recorded: dispatch.failingRunContext };
}

test("a linked failing run puts its job names and failing lines in the plan job's prompt", () =>
  withFixture(async (fixture) => {
    const { prompt, recorded } = await planJobPrompt(fixture, "token");
    assert(prompt.includes("Failing job: unit"), prompt);
    assert(prompt.includes("not ok 1 - nightly sync"), prompt);
    assert(recorded !== null && recorded.includes("Failing job: unit"));
  }));

test("a refused Actions permission puts the plain statement in the plan job's prompt", () =>
  withFixture(async (fixture) => {
    const { prompt, recorded } = await planJobPrompt(fixture, "refused");
    assert(prompt.includes("refused the Actions read permission"), prompt);
    assert(prompt.includes("Continuing without them."), prompt);
    assert(!prompt.includes("Failing job: unit"));
    assertEquals(recorded !== null, true);
  }));
