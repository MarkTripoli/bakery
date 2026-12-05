import { assert, assertEquals } from "@std/assert";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { outcomeResult } from "../../apps/worker/src/supervisor-support.ts";
import type {
  JobAssignment,
  WorkerResultRequest,
} from "../../apps/worker/src/types.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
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
import { rows, state } from "../helpers/plan-run.ts";
import { addMember, api } from "../helpers/run-requests.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";

const seat = (id: string, agentVersionId: string, handsTo: string[]) => ({
  id,
  uses: "agent.freeform",
  agentVersionId,
  handsTo,
  with: {
    prompt: `Do the ${id} part.`,
    maxTurns: 3,
    timeout: "5m",
    maxCostUsd: 1,
    allowedTools: [],
  },
});

async function startTeam(
  fixture: WorkerFixture,
  limits: {
    maxHops?: number;
    maxPingPong?: number;
    gates?: { to: string; after: string[] }[];
    writerHandsTo?: string[];
    personReviewer?: boolean;
    escalation?: string;
  } = {},
) {
  const {
    writerHandsTo = ["reviewer"],
    personReviewer = false,
    ...routeLimits
  } = limits;
  const agent = await seedFundedCodingAgent(fixture, fixture, "team");
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId: repository.applicationId,
        taskType: "maintenance",
        title: "Team note",
        description: "Two seats write one note.",
      },
    }),
    201,
  );
  const { versionId } = await publishWorkflow(fixture, fixture, "plan-team", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "plan-team",
    description: "A writer and a reviewer hand one note between them.",
    steps: [{
      id: "team",
      route: {
        entry: "writer",
        maxHops: 4,
        ...routeLimits,
        exits: ["done"],
        seats: [
          seat("writer", agent, writerHandsTo),
          personReviewer
            ? {
              id: "reviewer",
              uses: "human.approval",
              handsTo: ["writer", "done"],
              with: { prompt: "Review the note." },
            }
            : seat("reviewer", agent, ["writer", "done"]),
        ],
      },
    }],
  });
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "20.00",
        inputs: {},
      },
    }),
    201,
  );
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  const seeded = { job: { runId: run.id, taskId: task.id } } as Parameters<
    typeof rows
  >[1];
  return { engine, owner, runId: run.id, taskId: task.id, seeded };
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
  const scratch = await prepareScratchRepository("bakery-team-route-");
  const authSourceDir = `${scratch.dir}/auth-source`;
  await Deno.mkdir(authSourceDir, { mode: 0o700 });
  await Deno.writeTextFile(
    `${authSourceDir}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const executable = `${scratch.dir}/fake-claude`;
  const promptPath = `${scratch.dir}/prompt.txt`;
  const argumentsPath = `${scratch.dir}/arguments.txt`;

  async function answerNext(answer: string, subtype = "success") {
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
        subtype,
        is_error: subtype !== "success",
        session_id: SESSION_ID,
        result: answer,
      },
    ].map((line) => `printf '%s\\n' '${JSON.stringify(line)}'`);
    await Deno.writeTextFile(
      executable,
      `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\nprintf '%s\\n' "$@" > '${argumentsPath}'\ncat > '${promptPath}'\n${
        lines.join("\n")
      }\n`,
    );
    await Deno.chmod(executable, 0o755);
    const claimed = (await client.claim({
      claimKey: crypto.randomUUID(),
      workerHostId: worker.registration.workerHostId,
      capabilities: [...workerFixtureCapabilities],
      ...session,
    })).value;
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
    return {
      jobId: assignment.jobId,
      prompt: await Deno.readTextFile(promptPath),
      arguments: (await Deno.readTextFile(argumentsPath)).split("\n"),
      outcome,
    };
  }
  return {
    answerNext,
    close: () => Deno.remove(scratch.dir, { recursive: true }),
  };
}

const handoff = (to: string, summary: string) =>
  `Work done.\n\n\`\`\`handoff\n${JSON.stringify({ to, summary })}\n\`\`\``;

async function teamTargetInSharedFolder(
  fixture: WorkerFixture,
  team: Awaited<ReturnType<typeof startTeam>>,
) {
  const dana = await addMember(fixture, "dana", "developer");
  const org = fixture.organizationId;
  await fixture.pgDatabase.query(
    `update bakery.workflow_definitions set owner_principal_id = $2
      where organization_id = $1`,
    [org, dana.principalId],
  );
  const folder = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
      body: { path: "/shared/handover" },
    }),
    201,
  );
  const plan = await expectJson<{ id: string; currentVersionId: string }>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: {
        path: "/shared/handover/plan.md",
        mediaType: "text/markdown",
        content: btoa("The old plan."),
      },
    }),
    200,
  );
  await fixture.pgDatabase.query(
    `insert into bakery.task_targets
       (organization_id, task_id, file_id, base_version_id)
     values ($1, $2, $3, $4)`,
    [org, team.taskId, plan.id, plan.currentVersionId],
  );
  const post = async (path: string, body: unknown, status: number) =>
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${folder.id}/${path}`,
        { body },
      ),
      status,
    );
  return { dana, post };
}

async function stepRead(fixture: WorkerFixture, runId: string) {
  const steps = await expectJson<{
    items: {
      stepKey: string;
      status: string;
      error: { code?: string } | null;
      passes?: unknown;
    }[];
  }>(
    await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}/steps`),
    200,
  );
  return steps.items.map((step) =>
    [step.stepKey, step.status, step.error?.code, step.passes] as const
  );
}

async function runStops(fixture: WorkerFixture, runId: string) {
  const run = await expectJson<
    { status: string; seatLimitStop?: boolean; seatStuckStop?: boolean }
  >(await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`), 200);
  return [run.status, run.seatLimitStop, run.seatStuckStop];
}

async function outcomeNotices(fixture: WorkerFixture, runId: string) {
  const found = await fixture.pgDatabase.query<
    { kind: string; stepKey: string | null }
  >(
    `select notification.kind, step.step_key as "stepKey"
       from bakery.notifications notification
       left join bakery.run_steps step
         on step.organization_id = notification.organization_id
        and step.id = notification.target_id
      where notification.run_id = $1
        and notification.kind in ('step_failed', 'run_failed', 'run_completed')
      order by notification.kind, step.step_key`,
    [runId],
  );
  return found.rows.map((row) =>
    row.stepKey === null ? row.kind : `${row.kind} ${row.stepKey}`
  );
}

const dispatcher =
  (team: Awaited<ReturnType<typeof startTeam>>) => async (stepKey: string) => {
    const key = await team.engine.findNext(team.runId, team.owner);
    assertEquals(key?.stepKey, stepKey);
    const admission = await team.engine.admit(key!, team.owner);
    assert(admission.jobId !== undefined, JSON.stringify(admission));
    return admission.jobId;
  };

Deno.test({
  name:
    "once a team's handoffs are used up the escalation seat gets one more visit that picks an exit and finishes the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, { maxHops: 2 });
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        await dispatch("team@2.reviewer");
        await worker.answerNext(handoff("writer", "Fix the dates."));
        await dispatch("team@3.writer");
        const reader = await addMember(fixture, "Rae", "developer");
        await expectJson(
          await apiCall(
            fixture,
            fixture,
            "POST",
            `/v1/runs/${team.runId}/requests`,
            {
              body: {
                recipientId: reader.principalId,
                intent: "fyi",
                stepKey: "team@3.writer",
              },
            },
          ),
          201,
        );
        const decidingTurn = [
          {
            loop: "route",
            pass: 3,
            max: 5,
            ifStuck: "extra_turn",
            deciding: true,
          },
        ];
        for (
          const asked of [
            await apiCall(
              fixture,
              fixture,
              "GET",
              `/v1/runs/${team.runId}/requests`,
            ),
            await api(
              fixture,
              reader.cookie,
              "GET",
              `/v1/runs/${team.runId}/requests/mine`,
            ),
          ]
        ) {
          const { requests } = await expectJson<
            { requests: { passes?: unknown }[] }
          >(asked, 200);
          assertEquals(requests.map((one) => one.passes), [decidingTurn]);
        }
        const decided = await worker.answerNext(
          handoff("done", "Kept the note as it is."),
        );
        assert(
          decided.prompt.includes("you decide how this ends"),
          decided.prompt,
        );
        assert(decided.prompt.includes("<name> is one of: done."));

        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        const steps = await expectJson<
          {
            items: {
              stepKey: string;
              input: { route?: unknown };
              passes?: unknown;
            }[];
          }
        >(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/runs/${team.runId}/steps`,
          ),
          200,
        );
        assertEquals(
          steps.items.map((step) => step.passes),
          [
            [{ loop: "route", pass: 1, max: 5, ifStuck: "extra_turn" }],
            [{ loop: "route", pass: 2, max: 5, ifStuck: "extra_turn" }],
            decidingTurn,
          ],
        );
        assertEquals(
          steps.items.find((step) => step.stepKey === "team@3.writer")?.input
            .route,
          {
            seat: "writer",
            handsTo: ["done"],
            ifStuck: "extra_turn",
            deciding: true,
            fromSeat: "reviewer",
            fromSummary: "Fix the dates.",
          },
        );
        assertEquals(
          (await state(fixture, team.seeded)).run.status,
          "completed",
        );
        assertEquals(
          (await expectJson<{ seatLimitStop?: boolean }>(
            await apiCall(fixture, fixture, "GET", `/v1/runs/${team.runId}`),
            200,
          )).seatLimitStop,
          false,
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a seat that hands work to a gated exit too early sends it to the seat still owed a turn",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, {
        writerHandsTo: ["reviewer", "done"],
        gates: [{ to: "done", after: ["reviewer"] }],
      });
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext(handoff("done", "Wrote the note."));
        await dispatch("team@2.reviewer");
        const reviewed = await worker.answerNext(
          handoff("done", "The note reads well."),
        );
        assert(
          reviewed.prompt.includes(
            '"writer" tried to hand this work to "done", which only opens once you have had your turn:\nWrote the note.',
          ),
          reviewed.prompt,
        );
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        const steps = await expectJson<
          { items: { stepKey: string; passes?: unknown }[] }
        >(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/runs/${team.runId}/steps`,
          ),
          200,
        );
        assertEquals(
          steps.items.map((step) => [step.stepKey, step.passes]),
          [
            ["team@1.writer", [{
              loop: "route",
              pass: 1,
              max: 7,
              ifStuck: "extra_turn",
            }]],
            [
              "team@2.reviewer",
              [{
                loop: "route",
                pass: 2,
                max: 7,
                ifStuck: "extra_turn",
                gatedFor: "done",
                gatedForExit: true,
              }],
            ],
          ],
        );
        assertEquals(
          (await state(fixture, team.seeded)).run.status,
          "completed",
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "two seats that keep passing the work between them are stopped early, and a seat visited again starts a new session",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, { maxHops: 8, maxPingPong: 2 });
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        await dispatch("team@2.reviewer");
        await worker.answerNext(handoff("writer", "Fix the dates."));
        await dispatch("team@3.writer");
        const again = await worker.answerNext(
          handoff("reviewer", "Fixed the dates."),
        );
        assert(again.arguments.includes("-p"), again.arguments.join(" "));
        assert(
          !again.arguments.includes("--resume"),
          again.arguments.join(" "),
        );
        await dispatch("team@4.writer");
        const decided = await worker.answerNext(
          handoff("done", "Kept the fixed note."),
        );
        assert(
          decided.prompt.includes(
            '"writer" tried to hand this work to "reviewer":\nFixed the dates.',
          ),
          decided.prompt,
        );
        assert(!decided.arguments.includes("--resume"));
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        const steps = await expectJson<
          { items: { stepKey: string; passes?: unknown }[] }
        >(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/runs/${team.runId}/steps`,
          ),
          200,
        );
        assertEquals(
          steps.items.map((step) => [step.stepKey, step.passes]),
          [
            ["team@1.writer", [{
              loop: "route",
              pass: 1,
              max: 11,
              ifStuck: "extra_turn",
            }]],
            ["team@2.reviewer", [{
              loop: "route",
              pass: 2,
              max: 11,
              ifStuck: "extra_turn",
            }]],
            ["team@3.writer", [{
              loop: "route",
              pass: 3,
              max: 11,
              ifStuck: "extra_turn",
            }]],
            [
              "team@4.writer",
              [{
                loop: "route",
                pass: 4,
                max: 11,
                ifStuck: "extra_turn",
                deciding: true,
              }],
            ],
          ],
        );
        assertEquals(
          (await state(fixture, team.seeded)).run.status,
          "completed",
        );
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a seat stopped by its cost limit gets one more turn, and stopping again with nobody else to decide fails the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture);
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext("Half a note.", "error_max_budget_usd");
        await dispatch("team@2.writer");
        const extra = await worker.answerNext(
          "Still half.",
          "error_max_budget_usd",
        );
        assert(
          extra.prompt.includes(
            "Your last turn was stopped: it reached its cost limit before handing the work on.",
          ),
          extra.prompt,
        );
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        assertEquals(
          await stepRead(fixture, team.runId),
          [
            [
              "team@1.writer",
              "failed",
              "FREEFORM_HANDOFF_CAPPED_COST",
              [{ loop: "route", pass: 1, max: 7, ifStuck: "extra_turn" }],
            ],
            [
              "team@2.writer",
              "failed",
              "FREEFORM_HANDOFF_CAPPED_COST",
              [{
                loop: "route",
                pass: 2,
                max: 7,
                extraTurn: true,
                ifStuck: "fail",
              }],
            ],
          ],
        );
        assertEquals(await runStops(fixture, team.runId), [
          "failed",
          false,
          true,
        ]);
        assertEquals(await outcomeNotices(fixture, team.runId), [
          "run_failed",
          "step_failed team@2.writer",
        ]);
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a seat that ends two turns without a handoff leaves the escalation seat to decide how the run ends",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture);
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        await dispatch("team@2.reviewer");
        await worker.answerNext("Looks fine.");
        await dispatch("team@3.reviewer");
        await worker.answerNext("Still looks fine.");
        await dispatch("team@4.writer");
        const decided = await worker.answerNext(
          handoff("done", "Kept the note as drafted."),
        );
        assert(
          decided.prompt.includes(
            '"writer" had handed this work to "reviewer":\nDrafted the note.',
          ),
          decided.prompt,
        );
        assert(
          decided.prompt.includes('The "reviewer" seat got stuck twice'),
          decided.prompt,
        );
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        assertEquals(
          (await stepRead(fixture, team.runId)).map((
            [key, status, code],
          ) => [key, status, code]),
          [
            ["team@1.writer", "completed", undefined],
            ["team@2.reviewer", "failed", "FREEFORM_HANDOFF_MISSING"],
            ["team@3.reviewer", "failed", "FREEFORM_HANDOFF_MISSING"],
            ["team@4.writer", "completed", undefined],
          ],
        );
        assertEquals(await runStops(fixture, team.runId), [
          "completed",
          false,
          false,
        ]);
        assertEquals(await outcomeNotices(fixture, team.runId), [
          "run_completed",
        ]);
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a team route runs through the worker: a visit with no handoff gets one more turn, each handoff reaches the next seat, and an exit finishes the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture);
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);

        await dispatch("team@1.writer");
        const silent = await worker.answerNext("I wrote the note.");
        assertEquals(silent.outcome.status, "failed");
        await dispatch("team@2.writer");
        const extra = await worker.answerNext(
          handoff("reviewer", "Drafted the note; check the dates."),
        );
        assert(extra.prompt.includes('You are the "writer" seat'));
        assert(extra.prompt.includes("<name> is one of: reviewer, escalate."));
        assert(
          extra.prompt.includes(
            "Your last turn was stopped: it ended without a handoff block.",
          ),
          extra.prompt,
        );

        await dispatch("team@3.reviewer");
        const reviewed = await worker.answerNext(
          handoff("done", "The dates are right."),
        );
        assert(
          reviewed.prompt.includes(
            '"writer" handed this work to you:\nDrafted the note; check the dates.',
          ),
        );

        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        assertEquals(
          (await rows(fixture, team.seeded)).map((row) => [
            row.stepKey,
            row.status,
          ]),
          [
            ["team@1.writer", "failed"],
            ["team@2.writer", "completed"],
            ["team@3.reviewer", "completed"],
          ],
        );
        assertEquals(
          (await state(fixture, team.seeded)).run.status,
          "completed",
        );
        assertEquals(await outcomeNotices(fixture, team.runId), [
          "run_completed",
        ]);
      } finally {
        await worker.close();
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a person escalation seat takes over a stuck seat, reads which one and what it wrote, and ends the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, {
        personReviewer: true,
        escalation: "reviewer",
      });
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext("I wrote the note.");
        await dispatch("team@2.writer");
        await worker.answerNext("Still writing the note.");

        const turn = await team.engine.findNext(team.runId, team.owner);
        assertEquals(turn?.stepKey, "team@3.reviewer");
        const listed = await expectJson<{
          items: {
            id: string;
            version: number;
            route: {
              deciding: boolean;
              fromSeat: string | null;
              fromSeatStuck?: boolean;
              fromSummary: string | null;
              fromStepKey: string | null;
              targets: { name: string; exit: boolean }[];
              fromDocuments: unknown[];
            };
          }[];
        }>(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/approvals?taskId=${team.taskId}&limit=100`,
          ),
          200,
        );
        const approval = listed.items[0]!;
        assertEquals(
          [
            approval.route.deciding,
            approval.route.fromSeat,
            approval.route.fromSeatStuck,
            approval.route.fromSummary,
            approval.route.fromStepKey,
          ],
          [true, "writer", true, null, "team@2.writer"],
        );
        assertEquals(approval.route.targets.map((target) => target.name), [
          "done",
        ]);
        assert(approval.route.fromDocuments.length > 0);
        const steps = await expectJson<{
          items: { stepKey: string; passes?: { stuckSeat?: string }[] }[];
        }>(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/runs/${team.runId}/steps?limit=100`,
          ),
          200,
        );
        assertEquals(
          steps.items.find((step) => step.stepKey === "team@3.reviewer")
            ?.passes?.at(-1)?.stuckSeat,
          "writer",
        );
        await expectJson(
          await apiCall(
            fixture,
            fixture,
            "POST",
            `/v1/approvals/${approval.id}/decision`,
            {
              body: {
                expectedVersion: approval.version,
                decision: "approve",
                handoff: { to: "done", summary: "Ship what is there." },
              },
            },
          ),
          200,
        );
        assertEquals(
          await team.engine.completeApprovalWait(turn!, team.owner),
          true,
        );
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        assertEquals(await runStops(fixture, team.runId), [
          "completed",
          false,
          false,
        ]);
      } finally {
        await worker.close();
        await team.engine.releaseEngineOwner(team.owner);
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "a person in a team seat sees what came in, must hand the work to a seat or exit it may, and their handoff finishes the run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, { personReviewer: true });
      const worker = await claudeWorker(fixture);
      try {
        await dispatcher(team)("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        const turn = await team.engine.findNext(team.runId, team.owner);
        assertEquals(turn?.stepKey, "team@2.reviewer");
        const listed = await expectJson<{
          items: {
            id: string;
            version: number;
            route?: unknown;
          }[];
        }>(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/approvals?taskId=${team.taskId}&limit=100`,
          ),
          200,
        );
        assertEquals(listed.items.length, 1);
        const approval = listed.items[0]!;
        const { deciders, fromDocuments, ...shape } = approval.route as {
          deciders: { principalId: string; displayName: string }[];
          fromDocuments: unknown[];
        };
        const writerDocuments = await fixture.pgDatabase.query<{
          artifactId: string;
          versionId: string;
          name: string;
        }>(
          `select artifact.id as "artifactId", saved.id as "versionId",
                  artifact.name
             from bakery.run_steps step
             join bakery.artifact_versions saved
               on saved.organization_id = step.organization_id
              and saved.run_step_id = step.id
             join bakery.artifacts artifact
               on artifact.organization_id = saved.organization_id
              and artifact.id = saved.artifact_id
            where step.run_id = $1
              and step.step_key = 'team@1.writer'
              and artifact.artifact_type <> 'log'
            order by artifact.name`,
          [team.runId],
        );
        assert(writerDocuments.rows.length > 0);
        assertEquals(fromDocuments, writerDocuments.rows);
        const owner = await fixture.pgDatabase.query<{
          id: string;
          name: string;
        }>(
          `select principal.id, principal.display_name as name
             from bakery.workflow_runs run
             join bakery.workflow_versions version
               on version.organization_id = run.organization_id
              and version.id = run.workflow_version_id
             join bakery.workflow_definitions definition
               on definition.organization_id = version.organization_id
              and definition.id = version.workflow_id
             join bakery.principals principal
               on principal.id = coalesce(definition.owner_principal_id,
                                          run.requested_by)
            where run.id = $1`,
          [team.runId],
        );
        assertEquals(owner.rows.length, 1);
        assertEquals(deciders, [{
          principalId: owner.rows[0]!.id,
          displayName: owner.rows[0]!.name,
        }]);
        assertEquals(shape, {
          seat: "reviewer",
          seatTitle: "Reviewer",
          deciding: false,
          fromSeat: "writer",
          fromSeatTitle: "Writer",
          fromSummary: "Drafted the note.",
          fromStepKey: "team@1.writer",
          targets: [
            { name: "writer", title: "Writer", exit: false },
            { name: "done", title: "Done", exit: true },
          ],
          handoff: null,
        });
        const steps = await expectJson<{
          items: { stepKey: string; waitingFor?: unknown }[];
        }>(
          await apiCall(
            fixture,
            fixture,
            "GET",
            `/v1/runs/${team.runId}/steps?limit=100`,
          ),
          200,
        );
        assertEquals(
          steps.items.find((step) => step.stepKey === "team@2.reviewer")
            ?.waitingFor,
          deciders,
        );
        assertEquals(
          steps.items.find((step) => step.stepKey === "team@1.writer")
            ?.waitingFor,
          undefined,
        );
        const decide = (body: Record<string, unknown>) =>
          apiCall(
            fixture,
            fixture,
            "POST",
            `/v1/approvals/${approval.id}/decision`,
            { body: { expectedVersion: approval.version, ...body } },
          );
        for (
          const [body, reason] of [
            [{ decision: "approve" }, "handoff_required"],
            [
              { decision: "approve", handoff: { to: "qa", summary: "Go." } },
              "handoff_target_invalid",
            ],
            [
              {
                decision: "reject",
                comment: "No.",
                handoff: { to: "done", summary: "No." },
              },
              "handoff_unexpected",
            ],
          ] as const
        ) {
          const refused = await decide(body);
          const text = await refused.text();
          assertEquals(refused.status, 422, text);
          assert(text.includes(reason), text);
        }
        assertEquals(
          await team.engine.completeApprovalWait(turn!, team.owner),
          false,
        );
        const decided = await expectJson<{ route?: { handoff: unknown } }>(
          await decide({
            decision: "approve",
            handoff: { to: "done", summary: "Ship the note." },
          }),
          200,
        );
        assertEquals(decided.route?.handoff, {
          to: "done",
          summary: "Ship the note.",
        });
        assertEquals(
          await team.engine.completeApprovalWait(turn!, team.owner),
          true,
        );
        assertEquals(
          await team.engine.findNext(team.runId, team.owner),
          undefined,
        );
        const stored = await fixture.pgDatabase.query<{
          handoff: unknown;
          deciding: unknown;
        }>(
          `select output -> 'handoff' as handoff,
                  input -> 'route' -> 'deciding' as deciding
             from bakery.run_steps
            where run_id = $1 and step_key = 'team@2.reviewer'`,
          [team.runId],
        );
        assertEquals(stored.rows[0]?.handoff, {
          to: "done",
          summary: "Ship the note.",
        });
        const run = await fixture.pgDatabase.query<{ status: string }>(
          `select status from bakery.workflow_runs where id = $1`,
          [team.runId],
        );
        assertEquals(run.rows[0]?.status, "completed");
      } finally {
        await worker.close();
        await team.engine.releaseEngineOwner(team.owner);
      }
    }),
});

Deno.test({
  name:
    "a team turn names nothing the previous seat handed over to a person who lost the target folder (#446)",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture, { personReviewer: true });
      const { dana, post } = await teamTargetInSharedFolder(fixture, team);
      const worker = await claudeWorker(fixture);
      try {
        await dispatcher(team)("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        const turn = await team.engine.findNext(team.runId, team.owner);
        type Turn = {
          id: string;
          route: {
            fromSeatTitle: string;
            fromSummary: string | null;
            fromStepKey: string | null;
            fromDocuments: unknown[];
            handoff: unknown;
          };
        };
        type Visit = {
          stepKey: string;
          input: { route?: { fromSummary?: string } };
          output: { handoff?: { to?: string; summary?: string } } | null;
        };
        const asDana = async <T>(path: string) =>
          await expectJson<T>(
            await apiCall(fixture, fixture, "GET", path, {
              cookie: dana.cookie,
            }),
            200,
          );
        const handedOver = async () => {
          const [listed] = (await asDana<{ items: Turn[] }>(
            `/v1/approvals?taskId=${team.taskId}&limit=100`,
          )).items;
          assert(listed);
          const read = await asDana<Turn>(`/v1/approvals/${listed.id}`);
          assertEquals(read.route, listed.route);
          const { fromSeatTitle, fromSummary, fromStepKey, fromDocuments } =
            listed.route;
          const steps = await asDana<{ items: Visit[] }>(
            `/v1/runs/${team.runId}/steps?limit=100`,
          );
          return {
            fromSeatTitle,
            fromSummary,
            fromStepKey,
            documents: fromDocuments.length,
            handoff: listed.route.handoff,
            visits: steps.items.filter((step) =>
              step.stepKey.startsWith("team@")
            ).map((step) => [
              step.stepKey,
              step.input.route?.fromSummary ?? null,
              step.output?.handoff?.to ?? null,
              step.output?.handoff?.summary ?? null,
            ]),
          };
        };
        const [waiting] = (await asDana<
          { items: { id: string; version: number }[] }
        >(`/v1/approvals?taskId=${team.taskId}&limit=100`)).items;
        assert(waiting);
        const checked = { to: "done", summary: "Checked the note." };
        await expectJson(
          await apiCall(
            fixture,
            fixture,
            "POST",
            `/v1/approvals/${waiting.id}/decision`,
            {
              cookie: dana.cookie,
              body: {
                expectedVersion: waiting.version,
                decision: "approve",
                handoff: checked,
              },
            },
          ),
          200,
        );
        assertEquals(
          await team.engine.completeApprovalWait(turn!, team.owner),
          true,
        );
        const open = await handedOver();
        assertEquals(
          [open.fromSummary, open.fromStepKey, open.documents > 0],
          ["Drafted the note.", "team@1.writer", true],
        );
        assertEquals(open.handoff, checked);
        assertEquals(open.visits, [
          ["team@1.writer", null, "reviewer", "Drafted the note."],
          ["team@2.reviewer", "Drafted the note.", "done", "Checked the note."],
        ]);
        await post("restriction", { restricted: true }, 200);
        assertEquals(await handedOver(), {
          fromSeatTitle: "Writer",
          fromSummary: null,
          fromStepKey: null,
          documents: 0,
          handoff: null,
          visits: [
            ["team@1.writer", null, "reviewer", null],
            ["team@2.reviewer", null, "done", null],
          ],
        });
        await post(
          "grants",
          { principalId: dana.principalId, level: "view" },
          201,
        );
        assertEquals(await handedOver(), open);
      } finally {
        await worker.close();
        await team.engine.releaseEngineOwner(team.owner);
      }
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name:
    "restarting a team step returns no handover note to a person who lost the target folder (#446)",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeam(fixture);
      const { dana, post } = await teamTargetInSharedFolder(fixture, team);
      const worker = await claudeWorker(fixture);
      try {
        const dispatch = dispatcher(team);
        await dispatch("team@1.writer");
        await worker.answerNext(handoff("reviewer", "Drafted the note."));
        await dispatch("team@2.reviewer");
        await post("restriction", { restricted: true }, 200);
        const restarted = await expectJson<
          { input: { route: { fromSeat: string; fromSummary?: string } } }
        >(
          await apiCall(
            fixture,
            fixture,
            "POST",
            `/v1/runs/${team.runId}/steps/team@2.reviewer/takeover`,
            { cookie: dana.cookie, body: { mode: "restart" } },
          ),
          201,
        );
        assertEquals(
          [
            restarted.input.route.fromSeat,
            restarted.input.route.fromSummary ?? null,
          ],
          ["writer", null],
        );
      } finally {
        await worker.close();
        await team.engine.releaseEngineOwner(team.owner);
      }
    }, { env: presetBudgetEnv }),
});
