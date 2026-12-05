import { assert, assertEquals } from "@std/assert";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { outcomeResult } from "../../apps/worker/src/supervisor-support.ts";
import type {
  JobAssignment,
  WorkerResultRequest,
} from "../../apps/worker/src/types.ts";
import { coordinateExecutionOnce } from "../../apps/server/src/modules/execution/coordination.ts";
import {
  observePullRequest,
  registerPullRequest,
} from "../../apps/server/src/modules/integrations/pull-requests.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type SeatWaitRead = Readonly<{
  limit: string;
  team: string;
  seat: string;
  counter?: string;
  counterSeats?: string[];
  capacity: number;
  inUse: number;
}>;

const SESSION_ID = "00000000-0000-4000-8000-000000000001";

const seat = (
  id: string,
  agentVersionId: string,
  handsTo: string[],
  capacity?: number,
) => ({
  id,
  uses: "agent.freeform",
  agentVersionId,
  handsTo,
  ...(capacity === undefined ? {} : { capacity }),
  with: {
    prompt: `Do the ${id} part.`,
    maxTurns: 3,
    timeout: "5m",
    maxCostUsd: 1,
    allowedTools: [],
  },
});

type TeamShape = Readonly<{
  writerCapacity?: number;
  reviewerCapacity?: number;
  maxActiveItems?: number;
  maxSessions?: number;
  counterLimits?: { counter: string; max: number; seats: string[] }[];
}>;

const teamStep = (agent: string, shape: TeamShape) => {
  const { writerCapacity, reviewerCapacity, ...teamLimits } = shape;
  return {
    id: "team",
    route: {
      entry: "writer",
      maxHops: 4,
      exits: ["done"],
      ...teamLimits,
      seats: [
        seat("writer", agent, ["reviewer"], writerCapacity),
        seat("reviewer", agent, ["writer", "done"], reviewerCapacity),
      ],
    },
  };
};

const workflowOf = (steps: readonly unknown[]) => ({
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "seat-team",
  description: "A writer with limited places and a reviewer.",
  steps,
});

async function publishSteps(
  fixture: WorkerFixture,
  stepsFor: (agent: string) => readonly unknown[],
) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "seat");
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const published = await publishWorkflow(
    fixture,
    fixture,
    "seat-team",
    workflowOf(stepsFor(agent)),
  );
  return { ...repository, ...published, agent };
}

const publishTeam = (fixture: WorkerFixture, shape: TeamShape) =>
  publishSteps(fixture, (agent) => [teamStep(agent, shape)]);

const noteStep = (agent: string) => {
  const note = seat("note", agent, []);
  return {
    id: note.id,
    uses: note.uses,
    agentVersionId: agent,
    with: note.with,
    files: { write: [] },
  };
};

const publishFanOutTeam = (fixture: WorkerFixture) =>
  publishSteps(fixture, (agent) => [{
    id: "fan",
    parallel: {
      maxConcurrency: 2,
      join: "all-required",
      failurePolicy: "stop-dependent",
      branches: [
        { id: "side", steps: [noteStep(agent)] },
        { id: "main", steps: [teamStep(agent, { writerCapacity: 1 })] },
      ],
    },
  }]);

const publishLoopedTeam = (fixture: WorkerFixture, shape: TeamShape) =>
  publishSteps(fixture, (agent) => {
    const team = teamStep(agent, shape);
    const seats = team.route.seats.map((member) => ({
      ...member,
      files: { write: [] },
    }));
    return [{
      id: "cases",
      forEach: {
        items: ["a", "b"],
        max: 2,
        maxConcurrency: 2,
        as: "case",
        steps: [{ ...team, route: { ...team.route, seats } }],
      },
    }];
  });

async function activateNextTeam(
  fixture: WorkerFixture,
  team: Awaited<ReturnType<typeof publishTeam>>,
  shape: TeamShape,
) {
  const path = `/v1/workflows/${team.workflowId}`;
  const draft = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `${path}/versions`, {
      body: {
        definition: workflowOf([teamStep(team.agent, shape)]),
      },
    }),
    201,
  );
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `${path}/versions/${draft.id}/publish`,
      { body: {}, headers: { "If-Match": '"1"' } },
    ),
    200,
  );
  const current = await expectJson<{ version: number }>(
    await apiCall(fixture, fixture, "GET", path),
    200,
  );
  await expectJson(
    await apiCall(fixture, fixture, "POST", `${path}/activations`, {
      body: { versionId: draft.id },
      headers: { "If-Match": `"${current.version}"` },
    }),
    200,
  );
  return { ...team, versionId: draft.id };
}

async function startRun(
  fixture: WorkerFixture,
  team: { applicationId: string; versionId: string },
  title: string,
) {
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId: team.applicationId,
        taskType: "maintenance",
        title,
        description: "One note.",
      },
    }),
    201,
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: team.versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "20.00",
        inputs: {},
      },
    }),
    201,
  );
  return run.id;
}

async function claudeWorker(fixture: WorkerFixture) {
  const worker = await registeredWorker(fixture, { slots: 1 });
  const client = new WorkerApiClient({
    baseUrl: fixture.config.publicBaseUrl,
    credential: worker.credential,
    fetcher: async (input, init) =>
      await fixture.app.fetch(new Request(input, init)),
  });
  const session = {
    workerSessionId: worker.registration.workerSessionId,
    workerSessionGeneration: worker.registration.workerSessionGeneration,
  };
  const scratch = await prepareScratchRepository("bakery-seat-capacity-");
  const authSourceDir = `${scratch.dir}/auth-source`;
  await Deno.mkdir(authSourceDir, { mode: 0o700 });
  await Deno.writeTextFile(
    `${authSourceDir}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const executable = `${scratch.dir}/fake-claude`;
  const claim = async () =>
    (await client.claim({
      claimKey: crypto.randomUUID(),
      workerHostId: worker.registration.workerHostId,
      capabilities: [...workerFixtureCapabilities],
      ...session,
    })).value;

  async function answerNext(answer: string) {
    const lines = [
      {
        type: "system",
        subtype: "init",
        session_id: SESSION_ID,
        claude_code_version: "2.1.0",
        model: "m",
        capabilities: [],
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: SESSION_ID,
        result: answer,
      },
    ].map((line) => `printf '%s\\n' '${JSON.stringify(line)}'`);
    await Deno.writeTextFile(
      executable,
      `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\ncat > /dev/null\n${
        lines.join("\n")
      }\n`,
    );
    await Deno.chmod(executable, 0o755);
    const claimed = await claim();
    assert(claimed);
    const proof = {
      leaseToken: claimed.leaseToken,
      fence: String(claimed.fence),
      workerSessionId: session.workerSessionId,
      workerSessionGeneration: String(session.workerSessionGeneration),
    };
    const assignment = { ...claimed, ...session } as JobAssignment;
    const outcome = await createClaudeHarnessExecutor({
      publishFor: () => (request) =>
        client.publishArtifact(assignment.attemptId, { ...proof, ...request }),
      repositoryFor: () => scratch.dir,
      claudeExecutable: executable,
      stateDir: `${scratch.dir}/worker-state`,
      authSourceDir,
      readModelKey: () =>
        Promise.resolve({
          provider: "anthropic",
          apiKey: "synthetic-model-key",
        }),
      timeLimitMs: 30_000,
    }).execute(assignment, new AbortController().signal);
    await client.postResult(
      assignment.attemptId,
      {
        ...proof,
        localSeq: "1",
        ...outcomeResult(outcome),
      } as unknown as WorkerResultRequest,
      crypto.randomUUID(),
    );
  }
  return {
    claim,
    answerNext,
    close: () => Deno.remove(scratch.dir, { recursive: true }),
  };
}

const handoff = (to: string, summary: string) =>
  `Work done.\n\n\`\`\`handoff\n${JSON.stringify({ to, summary })}\n\`\`\``;

async function twoRuns(fixture: WorkerFixture, shape: TeamShape) {
  const team = await publishTeam(fixture, shape);
  const first = await startRun(fixture, team, "First note");
  const second = await startRun(fixture, team, "Second note");
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const ownerOf = async (runId: string) => {
    const owner = await engine.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      300_000,
    );
    assert(owner !== undefined);
    return owner;
  };
  const owners = new Map([
    [first, await ownerOf(first)],
    [second, await ownerOf(second)],
  ]);
  const statusOf = async (runId: string) =>
    await expectJson<{ status: string; seatWait?: SeatWaitRead | null }>(
      await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
      200,
    );
  return { team, first, second, engine, owners, ownerOf, statusOf };
}

async function seatRace(
  fixture: WorkerFixture,
  shape: TeamShape = { writerCapacity: 1 },
) {
  const runs = await twoRuns(fixture, shape);
  const { first, second, engine, owners } = runs;
  const answers = await Promise.all(
    [first, second].map(async (runId) =>
      [runId, await engine.findNext(runId, owners.get(runId)!)] as const
    ),
  );
  const starters = answers.filter(([, key]) => key !== undefined);
  const waiters = answers.filter(([, key]) => key === undefined);
  assertEquals(starters.length, 1, JSON.stringify(answers));
  assertEquals(waiters.length, 1, JSON.stringify(answers));
  const [startedRun, startedKey] = starters[0]!;
  const [waitingRun] = waiters[0]!;
  assertEquals(startedKey?.stepKey, "team@1.writer");
  return { ...runs, startedRun, startedKey: startedKey!, waitingRun };
}

async function startHolderAndParkWaiter(
  race: Awaited<ReturnType<typeof seatRace>>,
) {
  const { engine, owners, statusOf, startedRun, waitingRun } = race;
  const admission = await engine.admit(
    race.startedKey,
    owners.get(startedRun)!,
  );
  assert(admission.jobId !== undefined, JSON.stringify(admission));
  assertEquals(
    await engine.releaseEngineOwner(owners.get(waitingRun)!),
    true,
  );
  assertEquals((await statusOf(waitingRun)).status, "waiting_capacity");
}

async function cancelRun(fixture: WorkerFixture, runId: string) {
  await expectJson(
    await apiCall(fixture, fixture, "POST", `/v1/runs/${runId}/controls`, {
      body: { action: "cancel" },
    }),
    201,
  );
}

const writerWait = (
  limit: string,
  extra: Partial<SeatWaitRead> = {},
) => ({
  limit,
  team: "team",
  seat: "writer",
  capacity: 1,
  inUse: 1,
  ...(limit === "counter" ? { counterSeats: ["writer"] } : {}),
  ...extra,
});

async function openPullRequest(
  fixture: WorkerFixture,
  repositoryId: string,
  runId: string,
) {
  const found = await fixture.pgDatabase.query<
    { organizationId: string; taskId: string }
  >(
    `select organization_id as "organizationId", task_id as "taskId"
       from bakery.workflow_runs where id = $1`,
    [runId],
  );
  const { organizationId, taskId } = found.rows[0]!;
  const pull = {
    number: 7,
    url: "https://github.com/acme/widgets/pull/7",
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
  };
  await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      registerPullRequest(transaction, {
        organizationId,
        taskId,
        repositoryId,
        providerNumber: pull.number,
        url: pull.url,
        headSha: pull.headSha,
        baseSha: pull.baseSha,
        runId,
      }),
  );
  return {
    merge: () =>
      withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          observePullRequest(transaction, repositoryId, {
            organizationId,
            ...pull,
            state: "closed",
            merged: true,
            mergedSha: "c".repeat(40),
            providerUpdatedAt: new Date(),
            observedStartedAt: new Date(),
            openedAt: null,
            closedAt: new Date(),
            mergedAt: new Date(),
            additions: null,
            deletions: null,
            changedFiles: null,
          }),
      ),
  };
}

Deno.test({
  name:
    "two runs racing for the last place at a seat: one visit starts, the other waits and is woken when the place frees",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture);
      const { engine, owners, statusOf, startedRun, waitingRun } = race;
      const worker = await claudeWorker(fixture);
      try {
        const parked = await statusOf(waitingRun);
        assertEquals(parked.status, "waiting_capacity");
        assertEquals(parked.seatWait, writerWait("seat"));
        assertEquals((await statusOf(startedRun)).seatWait ?? null, null);

        const admission = await engine.admit(
          race.startedKey,
          owners.get(startedRun)!,
        );
        assert(admission.jobId !== undefined, JSON.stringify(admission));
        assertEquals(
          await engine.releaseEngineOwner(owners.get(waitingRun)!),
          true,
        );
        assertEquals((await statusOf(waitingRun)).status, "waiting_capacity");

        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        const next = await engine.findNext(startedRun, owners.get(startedRun)!);
        assertEquals(next?.stepKey, "team@2.reviewer");

        const woken = await statusOf(waitingRun);
        assertEquals([woken.status, woken.seatWait ?? null], ["queued", null]);
        const requested = await fixture.pgDatabase.query<{ version: number }>(
          `select aggregate_version as version from bakery.domain_events
            where aggregate_id = $1 and event_type = 'run.requested'
            order by organization_sequence`,
          [waitingRun],
        );
        assertEquals(requested.rows.length, 2);

        const resumed = await race.ownerOf(waitingRun);
        assertEquals(
          (await engine.findNext(waitingRun, resumed))?.stepKey,
          "team@1.writer",
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

type Race = Awaited<ReturnType<typeof seatRace>>;

type Held =
  & Race
  & Readonly<{
    fixture: WorkerFixture;
    jobId: string;
    worker: Awaited<ReturnType<typeof claudeWorker>>;
  }>;

const HOLDER_ENDINGS: readonly [string, (held: Held) => Promise<void>][] = [
  ["its visit completes", async ({ worker }) => {
    await worker.answerNext(handoff("reviewer", "Drafted the note."));
  }],
  ["its run is canceled", async ({ fixture, startedRun }) => {
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/runs/${startedRun}/controls`,
        { body: { action: "cancel" } },
      ),
      201,
    );
  }],
  ["its run completes", async ({ engine, owners, startedRun }) => {
    await engine.finishPlanRun(
      startedRun,
      "completed",
      owners.get(startedRun)!,
    );
  }],
  ["its run fails", async ({ engine, owners, startedRun }) => {
    await engine.finishPlanRun(startedRun, "failed", owners.get(startedRun)!);
  }],
  ["its run stops for a person", async ({ engine, owners, startedRun }) => {
    await engine.finishPlanRun(
      startedRun,
      "needs_human",
      owners.get(startedRun)!,
    );
  }],
  ["its job is refused at claim", async ({ fixture, jobId, worker }) => {
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set billing = billing || jsonb_build_object('model', 'other-model')
        where id = $1`,
      [jobId],
    );
    assertEquals(await worker.claim(), null);
  }],
  [
    "its lease expires on the last attempt",
    async ({ fixture, jobId, worker }) => {
      await fixture.pgDatabase.query(
        "update bakery.jobs set max_attempts = 1 where id = $1",
        [jobId],
      );
      const claimed = await worker.claim();
      assert(claimed);
      await fixture.pgDatabase.query(
        `update bakery.job_attempts
            set lease_expires_at = clock_timestamp() - interval '1 second'
          where id = $1`,
        [claimed.attemptId],
      );
    },
  ],
];

async function holdTheSeat(fixture: WorkerFixture, shape?: TeamShape) {
  const race = await seatRace(fixture, shape);
  const admission = await race.engine.admit(
    race.startedKey,
    race.owners.get(race.startedRun)!,
  );
  assert(admission.jobId !== undefined, JSON.stringify(admission));
  return { ...race, fixture, jobId: admission.jobId };
}

async function assertWokenByCoordinator(held: Omit<Held, "worker">) {
  await coordinateExecutionOnce(held.fixture.runtimePgDatabase);
  const woken = await held.statusOf(held.waitingRun);
  assertEquals([woken.status, woken.seatWait ?? null], ["queued", null]);
}

for (const [ending, end] of HOLDER_ENDINGS) {
  Deno.test({
    name:
      `the waiting run is woken when the run holding the seat ends its hold because ${ending}`,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () =>
      withWorkerFixture(async (fixture) => {
        const held = await holdTheSeat(fixture);
        const worker = await claudeWorker(fixture);
        try {
          await held.engine.releaseEngineOwner(
            held.owners.get(held.waitingRun)!,
          );
          assertEquals(
            (await held.statusOf(held.waitingRun)).status,
            "waiting_capacity",
          );
          await end({ ...held, worker });
          await assertWokenByCoordinator(held);
        } finally {
          await worker.close();
        }
      }, { env: presetBudgetEnv }),
  });
}

Deno.test({
  name:
    "cancelling the run that holds the last place wakes the waiting run at once",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture);
      const { statusOf, startedRun, waitingRun } = race;
      await startHolderAndParkWaiter(race);

      await cancelRun(fixture, startedRun);

      assertEquals((await statusOf(startedRun)).status, "canceled");
      const woken = await statusOf(waitingRun);
      assertEquals([woken.status, woken.seatWait ?? null], ["queued", null]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a waiting run whose engine never let go is woken once that ownership lapses",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const worker = await claudeWorker(fixture);
      try {
        await fixture.pgDatabase.query(
          `update bakery.workflow_runs
              set engine_owner_lease_expires_at =
                    clock_timestamp() - interval '1 second'
            where id = $1`,
          [held.waitingRun],
        );
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        await assertWokenByCoordinator(held);
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a seat with room for both runs parks neither",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const { first, second, engine, owners } = await twoRuns(fixture, {
        writerCapacity: 2,
        maxActiveItems: 2,
        maxSessions: 2,
      });
      const keys = await Promise.all(
        [first, second].map(async (runId) =>
          (await engine.findNext(runId, owners.get(runId)!))?.stepKey
        ),
      );
      assertEquals(keys, ["team@1.writer", "team@1.writer"]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a team at its run limit lets the run it holds move on and holds the next run until that one ends",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture, { maxActiveItems: 1 });
      const { engine, owners, statusOf, startedRun, waitingRun } = race;
      const worker = await claudeWorker(fixture);
      try {
        assertEquals(
          (await statusOf(waitingRun)).seatWait,
          writerWait("runs"),
        );
        await startHolderAndParkWaiter(race);

        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        const next = await engine.findNext(startedRun, owners.get(startedRun)!);
        assertEquals(next?.stepKey, "team@2.reviewer");
        assertEquals((await statusOf(waitingRun)).status, "waiting_capacity");

        await cancelRun(fixture, startedRun);
        assertEquals((await statusOf(waitingRun)).status, "queued");
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "waking a run that already has a place in the team does not take a second place from the next waiting run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const { team, first, second, engine, owners, ownerOf, statusOf } =
        await twoRuns(fixture, { maxActiveItems: 2, reviewerCapacity: 1 });
      const worker = await claudeWorker(fixture);
      const visit = async (runId: string) => {
        const key = await engine.findNext(runId, owners.get(runId)!);
        assert(key !== undefined);
        const admission = await engine.admit(key, owners.get(runId)!);
        assert(admission.jobId !== undefined, JSON.stringify(admission));
        return key.stepKey;
      };
      try {
        await visit(second);
        await worker.answerNext(handoff("reviewer", "Drafted the second."));
        await visit(first);
        await worker.answerNext(handoff("reviewer", "Drafted the first."));
        assertEquals(await visit(first), "team@2.reviewer");
        assertEquals(
          await engine.findNext(second, owners.get(second)!),
          undefined,
        );
        const third = await startRun(fixture, team, "Third note");
        const thirdOwner = await ownerOf(third);
        assertEquals(await engine.findNext(third, thirdOwner), undefined);
        assertEquals((await statusOf(third)).seatWait?.limit, "runs");
        await engine.releaseEngineOwner(owners.get(second)!);
        await engine.releaseEngineOwner(thirdOwner);

        await engine.finishPlanRun(first, "completed", owners.get(first)!);

        assertEquals(
          [(await statusOf(second)).status, (await statusOf(third)).status],
          ["queued", "queued"],
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a team with every seat session in use holds the next visit until one frees",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture, { maxSessions: 1 });
      const { statusOf, startedRun, waitingRun } = race;
      assertEquals(
        (await statusOf(waitingRun)).seatWait,
        writerWait("sessions"),
      );
      await startHolderAndParkWaiter(race);

      await cancelRun(fixture, startedRun);
      assertEquals((await statusOf(waitingRun)).status, "queued");
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a limited seat waits while another run's pull request is open and starts once it merges",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const { team, first, second, engine, owners, statusOf } = await twoRuns(
        fixture,
        {
          counterLimits: [
            { counter: "open_pull_requests", max: 1, seats: ["writer"] },
          ],
        },
      );
      const opened = await openPullRequest(fixture, team.repositoryId, first);

      assertEquals(
        await engine.findNext(second, owners.get(second)!),
        undefined,
      );
      assertEquals(
        (await statusOf(second)).seatWait,
        writerWait("counter", { counter: "open_pull_requests" }),
      );
      assertEquals(
        (await engine.findNext(first, owners.get(first)!))?.stepKey,
        "team@1.writer",
      );
      assertEquals(await engine.releaseEngineOwner(owners.get(second)!), true);
      assertEquals((await statusOf(second)).status, "waiting_capacity");

      await opened.merge();

      const woken = await statusOf(second);
      assertEquals([woken.status, woken.seatWait ?? null], ["queued", null]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a run is never held by its own place in a counter",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture, {
        counterLimits: [{ counter: "items_held", max: 1, seats: ["writer"] }],
      });
      const { statusOf, startedRun, waitingRun } = race;
      assertEquals(
        (await statusOf(waitingRun)).seatWait,
        writerWait("counter", { counter: "items_held" }),
      );
      await startHolderAndParkWaiter(race);

      await cancelRun(fixture, startedRun);
      assertEquals((await statusOf(waitingRun)).status, "queued");
    }, { env: presetBudgetEnv }),
});

async function joinLine(
  fixture: WorkerFixture,
  race: Race,
  title: string,
) {
  const runId = await startRun(fixture, race.team, title);
  const owner = await race.ownerOf(runId);
  assertEquals(await race.engine.findNext(runId, owner), undefined);
  assertEquals((await race.statusOf(runId)).status, "waiting_capacity");
  return { runId, owner };
}

const statusesOf = (race: Race, runIds: readonly string[]) =>
  Promise.all(runIds.map(async (id) => (await race.statusOf(id)).status));

const completeHolder = (race: Race) =>
  race.engine.finishPlanRun(
    race.startedRun,
    "completed",
    race.owners.get(race.startedRun)!,
  );

async function nextStepOf(race: Race, runId: string) {
  const owner = await race.ownerOf(runId);
  return (await race.engine.findNext(runId, owner))?.stepKey;
}

async function turnOf(fixture: WorkerFixture, runId: string) {
  const found = await fixture.pgDatabase.query<{ turn: string | null }>(
    "select seat_turn::text as turn from bakery.workflow_runs where id = $1",
    [runId],
  );
  return found.rows[0]!.turn;
}

Deno.test({
  name:
    "a new run does not take a freed place ahead of a run that is already waiting",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const worker = await claudeWorker(fixture);
      try {
        await held.engine.releaseEngineOwner(
          held.owners.get(held.waitingRun)!,
        );
        await fixture.pgDatabase.query(
          `update bakery.jobs
              set billing = billing || jsonb_build_object('model', 'other-model')
            where id = $1`,
          [held.jobId],
        );
        assertEquals(await worker.claim(), null);
        assertEquals(
          (await held.statusOf(held.waitingRun)).status,
          "waiting_capacity",
        );

        const newcomer = await joinLine(fixture, held, "Newcomer note");

        assertEquals(
          (await held.statusOf(newcomer.runId)).seatWait,
          writerWait("seat"),
        );
        assertEquals((await held.statusOf(held.waitingRun)).status, "queued");
        assertEquals(
          await nextStepOf(held, held.waitingRun),
          "team@1.writer",
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a coordinator pass before a woken run starts leaves its place for it",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const later = await joinLine(fixture, held, "Later note");
      await held.engine.releaseEngineOwner(held.owners.get(held.waitingRun)!);
      await held.engine.releaseEngineOwner(later.owner);
      await completeHolder(held);
      const line = [held.waitingRun, later.runId];
      assertEquals(await statusesOf(held, line), [
        "queued",
        "waiting_capacity",
      ]);

      await coordinateExecutionOnce(fixture.runtimePgDatabase);

      assertEquals(await statusesOf(held, line), [
        "queued",
        "waiting_capacity",
      ]);
      assertEquals(await nextStepOf(held, held.waitingRun), "team@1.writer");
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "the run that has waited longest goes first when a later waiter's engine lets go first",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const later = await joinLine(fixture, held, "Later note");
      const line = [held.waitingRun, later.runId];
      await held.engine.releaseEngineOwner(later.owner);

      await completeHolder(held);
      await coordinateExecutionOnce(fixture.runtimePgDatabase);

      assertEquals(await statusesOf(held, line), [
        "waiting_capacity",
        "waiting_capacity",
      ]);
      await held.engine.releaseEngineOwner(held.owners.get(held.waitingRun)!);
      assertEquals(await statusesOf(held, line), [
        "queued",
        "waiting_capacity",
      ]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "the order of the line is the order the waits began, not the last write to the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const later = await joinLine(fixture, held, "Later note");
      await held.engine.releaseEngineOwner(later.owner);
      await held.engine.releaseEngineOwner(held.owners.get(held.waitingRun)!);

      await completeHolder(held);

      assertEquals(await statusesOf(held, [held.waitingRun, later.runId]), [
        "queued",
        "waiting_capacity",
      ]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a run that has to wait again after its wake keeps the turn it first got",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const held = await holdTheSeat(fixture);
      const later = await joinLine(fixture, held, "Later note");
      await held.engine.releaseEngineOwner(held.owners.get(held.waitingRun)!);
      await held.engine.releaseEngineOwner(later.owner);
      const first = await turnOf(fixture, held.waitingRun);
      await completeHolder(held);
      const setHolder = (status: string) =>
        fixture.pgDatabase.query(
          "update bakery.workflow_runs set status = $2 where id = $1",
          [held.startedRun, status],
        );
      await setHolder("running");

      const owner = await held.ownerOf(held.waitingRun);
      assertEquals(
        await held.engine.findNext(held.waitingRun, owner),
        undefined,
      );

      assertEquals(await turnOf(fixture, held.waitingRun), first);
      await held.engine.releaseEngineOwner(owner);
      await setHolder("completed");
      await coordinateExecutionOnce(fixture.runtimePgDatabase);
      assertEquals(await statusesOf(held, [held.waitingRun, later.runId]), [
        "queued",
        "waiting_capacity",
      ]);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a run that took its place after waiting is counted once",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await publishTeam(fixture, { writerCapacity: 2 });
      const engine = createBakeryPostgresWorkflowRepository({
        database: fixture.pgDatabase,
        maxAttempts: 3,
        budgetPolicy: presetBudgetPolicy,
      });
      const ownerOf = async (runId: string) => {
        const owner = await engine.acquireEngineOwner(
          runId,
          crypto.randomUUID(),
          300_000,
        );
        assert(owner !== undefined);
        return owner;
      };
      const ask = async (title: string) => {
        const runId = await startRun(fixture, team, title);
        const owner = await ownerOf(runId);
        const key = (await engine.findNext(runId, owner))?.stepKey;
        if (key === undefined) await engine.releaseEngineOwner(owner);
        return { runId, owner, key };
      };
      const holders = [await ask("First note"), await ask("Second note")];
      const waiters = [await ask("Third note"), await ask("Fourth note")];
      assertEquals(
        [...holders, ...waiters].map((run) => run.key),
        ["team@1.writer", "team@1.writer", undefined, undefined],
      );
      const finish = (holder: (typeof holders)[number]) =>
        engine.finishPlanRun(holder.runId, "completed", holder.owner);

      await finish(holders[0]!);
      const third = await ownerOf(waiters[0]!.runId);
      assertEquals(
        (await engine.findNext(waiters[0]!.runId, third))?.stepKey,
        "team@1.writer",
      );
      assertEquals(await turnOf(fixture, waiters[0]!.runId), null);
      await finish(holders[1]!);

      const fourth = await ownerOf(waiters[1]!.runId);
      assertEquals(
        (await engine.findNext(waiters[1]!.runId, fourth))?.stepKey,
        "team@1.writer",
      );
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a waiter that a second limit holds back leaves the first line to the run behind it",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const { team, first, second, engine, owners, ownerOf, statusOf } =
        await twoRuns(fixture, {
          maxSessions: 1,
          counterLimits: [
            { counter: "open_pull_requests", max: 1, seats: ["writer"] },
          ],
        });
      const worker = await claudeWorker(fixture);
      const visit = async (runId: string) => {
        const key = await engine.findNext(runId, owners.get(runId)!);
        assert(key !== undefined);
        const admission = await engine.admit(key, owners.get(runId)!);
        assert(admission.jobId !== undefined, JSON.stringify(admission));
      };
      try {
        await visit(second);
        await worker.answerNext(handoff("reviewer", "Drafted the second."));
        await visit(first);
        const older = await startRun(fixture, team, "Older note");
        const olderOwner = await ownerOf(older);
        assertEquals(await engine.findNext(older, olderOwner), undefined);
        assertEquals(
          await engine.findNext(second, owners.get(second)!),
          undefined,
        );
        await engine.releaseEngineOwner(olderOwner);
        await engine.releaseEngineOwner(owners.get(second)!);
        await openPullRequest(fixture, team.repositoryId, first);

        await engine.finishPlanRun(first, "completed", owners.get(first)!);

        assertEquals(
          [(await statusOf(older)).status, (await statusOf(second)).status],
          ["waiting_capacity", "queued"],
        );
        assertEquals(
          (await statusOf(older)).seatWait,
          writerWait("counter", { counter: "open_pull_requests" }),
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

for (
  const [change, from, to] of [
    ["seat limit was raised", { writerCapacity: 1 }, { writerCapacity: 2 }],
    ["seat limit was removed", { writerCapacity: 1 }, {}],
    ["session limit was raised", { maxSessions: 1 }, { maxSessions: 2 }],
  ] as const
) {
  Deno.test({
    name:
      `a waiting run whose ${change} starts ahead of runs on the new version`,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () =>
      withWorkerFixture(async (fixture) => {
        const held = await holdTheSeat(fixture, from);
        await held.engine.releaseEngineOwner(
          held.owners.get(held.waitingRun)!,
        );
        const team = await activateNextTeam(fixture, held.team, to);
        const newcomer = Object.keys(to).length === 0
          ? []
          : [(await joinLine(fixture, { ...held, team }, "Newcomer")).runId];

        await coordinateExecutionOnce(fixture.runtimePgDatabase);

        assertEquals(
          await statusesOf(held, [held.waitingRun, ...newcomer]),
          ["queued", ...newcomer.map(() => "waiting_capacity")],
        );
        assertEquals(
          await nextStepOf(held, held.waitingRun),
          "team@1.writer",
        );
      }, { env: presetBudgetEnv }),
  });
}

async function fanOutBehindHolder(fixture: WorkerFixture) {
  const team = await publishFanOutTeam(fixture);
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const worker = await claudeWorker(fixture);
  const open = async (title: string) => {
    const runId = await startRun(fixture, team, title);
    const owner = await engine.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      300_000,
    );
    assert(owner !== undefined);
    const keys = await engine.findNextSet(runId, owner) ?? [];
    const finishSideLane = async () => {
      const side = keys.find((key) => key.stepKey === "fan.side.note")!;
      const admission = await engine.admit(side, owner);
      assert(admission.jobId !== undefined, JSON.stringify(admission));
      await worker.answerNext("Noted.");
      const next = await engine.findNextSet(runId, owner) ?? [];
      return next.map((key) => key.stepKey);
    };
    return {
      runId,
      owner,
      stepKeys: keys.map((key) => key.stepKey),
      finishSideLane,
    };
  };
  const holder = await open("Holder note");
  const older = await open("Older note");
  const newer = await open("Newer note");
  assertEquals(
    [holder, older, newer].map((run) => run.stepKeys),
    [
      ["fan.side.note", "fan.main.team@1.writer"],
      ["fan.side.note"],
      ["fan.side.note"],
    ],
  );
  const statuses = () =>
    Promise.all(
      [older, newer].map(async ({ runId }) =>
        (await expectJson<{ status: string }>(
          await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
          200,
        )).status
      ),
    );
  const endHolder = async () => {
    await engine.finishPlanRun(holder.runId, "completed", holder.owner);
    await coordinateExecutionOnce(fixture.runtimePgDatabase);
  };
  return { engine, worker, older, newer, statuses, endHolder };
}

Deno.test({
  name:
    "a run that waits at a seat while another lane runs keeps its turn ahead of newer runs",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const fan = await fanOutBehindHolder(fixture);
      try {
        assertEquals(await fan.newer.finishSideLane(), []);
        await fan.engine.releaseEngineOwner(fan.newer.owner);
        assertEquals(await fan.older.finishSideLane(), []);
        await fan.engine.releaseEngineOwner(fan.older.owner);

        await fan.endHolder();

        assertEquals(await fan.statuses(), ["queued", "waiting_capacity"]);
      } finally {
        await fan.worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a run whose other lane is still running does not hold a freed place idle",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const fan = await fanOutBehindHolder(fixture);
      try {
        assertEquals(await fan.newer.finishSideLane(), []);
        await fan.engine.releaseEngineOwner(fan.newer.owner);

        await fan.endHolder();

        assertEquals(await fan.statuses(), ["queued", "queued"]);
      } finally {
        await fan.worker.close();
      }
    }, { env: presetBudgetEnv }),
});

async function openLoopedRun(fixture: WorkerFixture, shape: TeamShape) {
  const team = await publishLoopedTeam(fixture, shape);
  const runId = await startRun(fixture, team, "Looped note");
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  const nextKeys = async () => await engine.findNextSet(runId, owner) ?? [];
  return { engine, owner, nextKeys };
}

const writers = ["cases@1.team@1.writer", "cases@2.team@1.writer"];

for (
  const [limit, shape, started] of [
    ["writer seat has one place", { writerCapacity: 1 }, 1],
    ["writer seat has two places", { writerCapacity: 2 }, 2],
    ["team allows one session", { maxSessions: 1 }, 1],
    ["team allows one active run", { maxActiveItems: 1 }, 2],
  ] as const
) {
  Deno.test({
    name:
      `a loop that runs a team twice at once starts ${started} writers when the ${limit}`,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () =>
      withWorkerFixture(async (fixture) => {
        const run = await openLoopedRun(fixture, shape);

        const keys = await run.nextKeys();

        assertEquals(keys.map((key) => key.stepKey), writers.slice(0, started));
      }, { env: presetBudgetEnv }),
  });
}

Deno.test({
  name:
    "a run the items limit already counts visits its seat again past the run waiting for it",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const race = await seatRace(fixture, {
        counterLimits: [{ counter: "items_held", max: 1, seats: ["writer"] }],
      });
      const { engine, owners, statusOf, startedRun, waitingRun } = race;
      const owner = owners.get(startedRun)!;
      const worker = await claudeWorker(fixture);
      try {
        await startHolderAndParkWaiter(race);
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        const review = await engine.findNext(startedRun, owner);
        assertEquals(review?.stepKey, "team@2.reviewer");
        await engine.admit(review!, owner);
        await worker.answerNext(handoff("writer", "Needs one more pass."));

        const again = await engine.findNext(startedRun, owner);

        assertEquals(again?.stepKey, "team@3.writer");
        assertEquals((await statusOf(waitingRun)).status, "waiting_capacity");
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

const itemsHeldOn = (seatId: string) => ({
  counterLimits: [{ counter: "items_held", max: 1, seats: [seatId] }],
});

async function openRuns(
  fixture: WorkerFixture,
  stepsFor: (agent: string) => readonly unknown[],
) {
  const team = await publishSteps(fixture, stepsFor);
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  return async (title: string) => {
    const runId = await startRun(fixture, team, title);
    const owner = await engine.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      300_000,
    );
    assert(owner !== undefined);
    const ask = async () => await engine.findNext(runId, owner);
    const read = async () =>
      await expectJson<{ status: string; seatWait?: SeatWaitRead | null }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
        200,
      );
    return {
      runId,
      ask: async () => (await ask())?.stepKey,
      start: async () => {
        const key = await ask();
        assert(key !== undefined);
        const admission = await engine.admit(key, owner);
        assert(admission.jobId !== undefined, JSON.stringify(admission));
        return key.stepKey;
      },
      letGo: async () =>
        assertEquals(await engine.releaseEngineOwner(owner), true),
      finish: async () => await engine.finishPlanRun(runId, "completed", owner),
      status: async () => (await read()).status,
      wait: async () => (await read()).seatWait,
    };
  };
}

Deno.test({
  name:
    "a run still on an earlier step neither holds the items limit nor gets past a run waiting on it",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const open = await openRuns(fixture, (agent) => [
        noteStep(agent),
        { ...teamStep(agent, itemsHeldOn("writer")), needs: ["note"] },
      ]);
      const worker = await claudeWorker(fixture);
      try {
        const first = await open("First note");
        await first.start();
        await worker.answerNext("Noted.");
        const second = await open("Second note");
        await second.start();
        await worker.answerNext("Noted.");

        assertEquals(await first.ask(), "team@1.writer");
        assertEquals(await second.ask(), undefined);
        await second.letGo();
        const third = await open("Third note");
        await third.start();
        await worker.answerNext("Noted.");
        assertEquals(await third.ask(), undefined);
        await third.letGo();

        await cancelRun(fixture, first.runId);

        assertEquals(
          [await second.status(), await third.status()],
          ["queued", "waiting_capacity"],
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "the first run to reach a seat the items limit holds takes it, and the next one waits",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const open = await openRuns(
        fixture,
        (agent) => [teamStep(agent, itemsHeldOn("reviewer"))],
      );
      const worker = await claudeWorker(fixture);
      try {
        const first = await open("First note");
        await first.start();
        await worker.answerNext(handoff("reviewer", "Drafted."));
        const second = await open("Second note");
        await second.start();
        await worker.answerNext(handoff("reviewer", "Drafted."));

        assertEquals(await first.ask(), "team@2.reviewer");
        assertEquals(await second.ask(), undefined);
        assertEquals(await second.status(), "waiting_capacity");
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a run waiting for a place at the next seat still holds the items limit",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const open = await openRuns(fixture, (agent) => [
        teamStep(agent, {
          reviewerCapacity: 1,
          counterLimits: [
            { counter: "items_held", max: 2, seats: ["writer"] },
          ],
        }),
      ]);
      const worker = await claudeWorker(fixture);
      try {
        const first = await open("First note");
        await first.start();
        await worker.answerNext(handoff("reviewer", "Drafted."));
        const second = await open("Second note");
        await second.start();
        await worker.answerNext(handoff("reviewer", "Drafted."));
        assertEquals(await first.start(), "team@2.reviewer");
        assertEquals(await second.ask(), undefined);
        await second.letGo();

        const third = await open("Third note");

        assertEquals(await third.ask(), undefined);
        await third.letGo();
        assertEquals(
          await third.wait(),
          writerWait("counter", {
            counter: "items_held",
            capacity: 2,
            inUse: 2,
          }),
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

const itemsHeldAcrossSeats = (agent: string) => [
  teamStep(agent, {
    reviewerCapacity: 1,
    counterLimits: [
      { counter: "items_held", max: 2, seats: ["writer", "reviewer"] },
    ],
  }),
];

async function twoRunsAtTheReviewerAndOneBehind(
  fixture: WorkerFixture,
  worker: Awaited<ReturnType<typeof claudeWorker>>,
  stepsFor: (agent: string) => readonly unknown[],
) {
  const open = await openRuns(fixture, stepsFor);
  const first = await open("First note");
  await first.start();
  await worker.answerNext(handoff("reviewer", "Drafted."));
  const second = await open("Second note");
  await second.start();
  await worker.answerNext(handoff("reviewer", "Drafted."));
  assertEquals(await first.start(), "team@2.reviewer");
  assertEquals(await second.ask(), undefined);
  await second.letGo();
  const third = await open("Third note");
  assertEquals(await third.ask(), undefined);
  await third.letGo();
  return { first, second, third };
}

Deno.test({
  name:
    "a woken run holds the items limit before it starts, so a third run keeps waiting",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const worker = await claudeWorker(fixture);
      try {
        const { first, second, third } = await twoRunsAtTheReviewerAndOneBehind(
          fixture,
          worker,
          (agent) => [
            teamStep(agent, {
              reviewerCapacity: 1,
              counterLimits: [
                { counter: "items_held", max: 2, seats: ["writer"] },
              ],
            }),
          ],
        );

        await worker.answerNext(handoff("writer", "One more pass."));
        await first.letGo();
        await coordinateExecutionOnce(fixture.runtimePgDatabase);

        assertEquals(
          [await second.status(), await third.status()],
          ["queued", "waiting_capacity"],
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "one wake pass starts the seat waiter and the run behind it when a run ends",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const worker = await claudeWorker(fixture);
      try {
        const { first, second, third } = await twoRunsAtTheReviewerAndOneBehind(
          fixture,
          worker,
          itemsHeldAcrossSeats,
        );

        await worker.answerNext(handoff("done", "Reviewed."));
        await first.finish();

        assertEquals(
          [await second.status(), await third.status()],
          ["queued", "queued"],
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});
