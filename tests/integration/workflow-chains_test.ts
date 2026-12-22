import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createHumanAskStepRunner } from "../../apps/server/src/modules/work/human-ask-step.ts";
import { createWorkflowStartStepRunner } from "../../apps/server/src/modules/work/workflow-start-step.ts";
import type { EngineStepRequest } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import {
  openSocketFixture,
  type SocketFixture,
} from "../helpers/events-socket.ts";
import { apiCall, expectJson } from "../helpers/fixed-coding-preset.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import {
  addMember,
  api,
  type SeededRun,
  seedRun,
  seedStep,
} from "../helpers/run-requests.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { workflowChainIssues } from "../../apps/server/src/modules/workflows/start-loops.ts";

const answers = [
  { id: "yes", label: "Yes, make it" },
  { id: "no", label: "No, skip it" },
];

function scopeOf(fixture: SocketFixture) {
  return {
    organizationId: fixture.organizationId,
    principalId: fixture.principalId,
    adminCookie: fixture.cookie,
  };
}

function requestFor(
  fixture: SocketFixture,
  run: SeededRun,
  stepKey: string,
  action: string,
  input: Record<string, unknown>,
): EngineStepRequest {
  return {
    organizationId: fixture.organizationId,
    runId: run.runId,
    taskId: run.taskId,
    repositoryId: null,
    requestedBy: fixture.principalId,
    traceId: "trace-1916-chains",
    stepKey,
    iteration: 0,
    action,
    input,
  };
}

async function withFixture(work: (fixture: SocketFixture) => Promise<void>) {
  const fixture = await openSocketFixture();
  try {
    await work(fixture);
  } finally {
    await cleanupAuthFixture(fixture.pgDatabase, [fixture.email]);
    await fixture.close();
  }
}

function researchDefinition(name: string, steps: unknown[] = [
  { id: "look", uses: "workflow.noop", with: {} },
]) {
  return {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name,
    description: "Looks one topic up.",
    inputs: { topic: { type: "string", required: true } },
    steps,
  };
}

async function publishResearch(fixture: SocketFixture, slug: string) {
  return await publishWorkflow(
    fixture,
    scopeOf(fixture),
    slug,
    researchDefinition(slug),
    { activate: true },
  );
}

async function askedQuestion(fixture: SocketFixture, runId: string) {
  const found = await fixture.pgDatabase.query<
    { id: string; status: string; options: unknown; audience: unknown }
  >(
    `select id, status, options, audience from bakery.questions
      where organization_id = $1 and run_id = $2 and subject_type = 'run_step'`,
    [fixture.organizationId, runId],
  );
  assertEquals(found.rows.length, 1);
  return found.rows[0]!;
}

async function transcriptQuestionIds(
  fixture: SocketFixture,
  taskId: string,
): Promise<string[]> {
  const response = await api(
    fixture,
    fixture.cookie,
    "GET",
    `/v1/tasks/${taskId}/transcript`,
  );
  assertEquals(response.status, 200);
  const body = await response.json() as {
    items: { kind: string; question: { id: string } | null }[];
  };
  return body.items.flatMap((item) =>
    item.kind === "question" && item.question !== null ? [item.question.id] : []
  );
}

async function openWaits(fixture: SocketFixture, runId: string) {
  const found = await fixture.pgDatabase.query<{ kind: string }>(
    `select kind from bakery.run_waits
      where organization_id = $1 and run_id = $2 and ended_at is null`,
    [fixture.organizationId, runId],
  );
  return found.rows.map((row) => row.kind);
}

async function askAndAnswer(answer: "yes" | "no") {
  await withFixture(async (fixture) => {
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "decide");
    const runner = createHumanAskStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const request = requestFor(fixture, run, "decide", "human.ask", {
      prompt: "Make a video for this release?",
      to: fixture.principalId,
      answers,
      defaultAnswer: "no",
      timeoutHours: 24,
    });
    assertEquals(await runner.run(request), { kind: "pending" });
    assertEquals(await runner.run(request), { kind: "pending" });
    const question = await askedQuestion(fixture, run.runId);
    assertEquals(question.status, "open");
    assertEquals(question.options, answers);
    assertEquals(question.audience, {
      type: "principals",
      principalIds: [fixture.principalId],
    });
    assertEquals(await openWaits(fixture, run.runId), ["human.ask"]);
    assertEquals(await transcriptQuestionIds(fixture, run.taskId), [
      question.id,
    ]);
    const answered = await api(
      fixture,
      fixture.cookie,
      "PUT",
      `/v1/questions/${question.id}/answer`,
      { answer: { optionId: answer } },
    );
    assertEquals(answered.status, 200);
    const done = await runner.run(request);
    assert(done.kind === "completed");
    const output = done.output as Record<string, unknown>;
    assertEquals(output.answer, answer);
    assertEquals(
      output.answerLabel,
      answers.find((item) => item.id === answer)!.label,
    );
    assertEquals(output.timedOut, false);
    assertEquals(output.answeredBy, fixture.principalId);
    assertEquals(output.questionId, question.id);
    assertEquals(await openWaits(fixture, run.runId), []);
    assertEquals(await runner.run(request), done);
  });
}

test("an Ask a person step follows a yes answer from the Inbox", async () => {
  await askAndAnswer("yes");
});

test("an Ask a person step follows a no answer from the Inbox", async () => {
  await askAndAnswer("no");
});

test("an Ask a person step takes the default answer when nobody answers in time", async () => {
  await withFixture(async (fixture) => {
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "decide");
    const runner = createHumanAskStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const request = requestFor(fixture, run, "decide", "human.ask", {
      prompt: "Make a video for this release?",
      to: fixture.principalId,
      answers,
      defaultAnswer: "no",
    });
    assertEquals(await runner.run(request), { kind: "pending" });
    const question = await askedQuestion(fixture, run.runId);
    await fixture.pgDatabase.query(
      `update bakery.questions set expires_at = now() - interval '1 second'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, question.id],
    );
    const done = await runner.run(request);
    assert(done.kind === "completed");
    const output = done.output as Record<string, unknown>;
    assertEquals(output.answer, "no");
    assertEquals(output.timedOut, true);
    assertEquals(output.answeredBy, undefined);
    assertEquals((await askedQuestion(fixture, run.runId)).status, "expired");
    assertEquals(await openWaits(fixture, run.runId), []);
    const late = await api(
      fixture,
      fixture.cookie,
      "PUT",
      `/v1/questions/${question.id}/answer`,
      { answer: { optionId: "yes" } },
    );
    assertEquals(late.status, 409);
  });
});

test("an Ask a person step with nobody to ask fails with a plain reason", async () => {
  await withFixture(async (fixture) => {
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "decide");
    const runner = createHumanAskStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const done = await runner.run(
      requestFor(fixture, run, "decide", "human.ask", {
        prompt: "Ship it?",
        to: "@nobody-holds-this-role",
        answers,
        defaultAnswer: "no",
      }),
    );
    assertEquals(done.kind, "failed");
  });
});

test("a Start a workflow step starts the child with the passed inputs and links both runs", async () => {
  await withFixture(async (fixture) => {
    const child = await publishResearch(fixture, "research");
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "kick");
    const runner = createWorkflowStartStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const request = requestFor(fixture, run, "kick", "workflow.start", {
      workflow: child.workflowId,
      with: { topic: "release notes" },
    });
    const done = await runner.run(request);
    assert(done.kind === "completed", JSON.stringify(done));
    const output = done.output as Record<string, unknown>;
    assertEquals(output.status, "started");
    assertEquals(output.workflowId, child.workflowId);
    assertEquals(output.versionId, child.versionId);
    const childRunId = output.runId as string;
    const stored = await fixture.pgDatabase.query<
      { spawnedBy: string; inputs: unknown; requestedBy: string }
    >(
      `select spawned_by_run_id as "spawnedBy",
              snapshot -> 'inputs' as inputs,
              requested_by as "requestedBy"
         from bakery.workflow_runs
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, childRunId],
    );
    assertEquals(stored.rows[0]?.spawnedBy, run.runId);
    assertEquals(stored.rows[0]?.requestedBy, fixture.principalId);
    assert(JSON.stringify(stored.rows[0]?.inputs).includes("release notes"));
    assertEquals(await runner.run(request), done);
    const childPage = await api(
      fixture,
      fixture.cookie,
      "GET",
      `/v1/runs/${childRunId}`,
    );
    assertEquals(childPage.status, 200);
    const childBody = await childPage.json() as {
      parentRun: { id: string } | null;
    };
    assertEquals(childBody.parentRun?.id, run.runId);
    const steps = await api(
      fixture,
      fixture.cookie,
      "GET",
      `/v1/runs/${run.runId}/steps`,
    );
    assertEquals(steps.status, 200);
    const stepsBody = await steps.json() as {
      items: { stepKey: string; childRun: { id: string } | null }[];
    };
    assertEquals(
      stepsBody.items.find((step) => step.stepKey === "kick")?.childRun?.id,
      childRunId,
    );
  });
});

test("a Start a workflow step that waits settles with the child's outcome", async () => {
  await withFixture(async (fixture) => {
    const child = await publishResearch(fixture, "research-wait");
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "kick");
    const runner = createWorkflowStartStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const request = requestFor(fixture, run, "kick", "workflow.start", {
      workflow: child.workflowId,
      with: { topic: "pricing" },
      wait: true,
    });
    assertEquals(await runner.run(request), { kind: "pending" });
    assertEquals(await runner.run(request), { kind: "pending" });
    const started = await fixture.pgDatabase.query<{ id: string }>(
      `select child.id from bakery.workflow_runs child
         join bakery.run_steps step
           on step.organization_id = child.organization_id
          and step.id = child.parent_step_id
        where step.run_id = $1`,
      [run.runId],
    );
    assertEquals(started.rows.length, 1);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set status = 'completed'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, started.rows[0]!.id],
    );
    const done = await runner.run(request);
    assert(done.kind === "completed", JSON.stringify(done));
    assertEquals((done.output as Record<string, unknown>).status, "completed");
  });
});

test("a Start a workflow step refuses a workflow already running up its chain", async () => {
  await withFixture(async (fixture) => {
    const child = await publishResearch(fixture, "research-loop");
    const run = await seedRun(fixture);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set workflow_version_id = $3
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, run.runId, child.versionId],
    );
    await seedStep(fixture, run, "kick");
    const runner = createWorkflowStartStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const done = await runner.run(
      requestFor(fixture, run, "kick", "workflow.start", {
        workflow: child.workflowId,
        with: { topic: "again" },
      }),
    );
    assert(done.kind === "failed");
    assertEquals(done.code, "WORKFLOW_START_LOOP");
  });
});

test("a Start a workflow step refuses a chain deeper than five runs", async () => {
  await withFixture(async (fixture) => {
    const child = await publishResearch(fixture, "research-deep");
    const runs: SeededRun[] = [];
    for (let index = 0; index < 5; index += 1) {
      runs.push(await seedRun(fixture));
    }
    for (let index = 1; index < runs.length; index += 1) {
      await fixture.pgDatabase.query(
        `update bakery.workflow_runs set spawned_by_run_id = $3
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, runs[index]!.runId, runs[index - 1]!.runId],
      );
    }
    const deepest = runs[runs.length - 1]!;
    await seedStep(fixture, deepest, "kick");
    const runner = createWorkflowStartStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const done = await runner.run(
      requestFor(fixture, deepest, "kick", "workflow.start", {
        workflow: child.workflowId,
        with: { topic: "deep" },
      }),
    );
    assert(done.kind === "failed");
    assertEquals(done.code, "WORKFLOW_START_TOO_DEEP");
  });
});

test("publishing a chain that would start itself is refused with a plain reason", async () => {
  await withFixture(async (fixture) => {
    const scope = scopeOf(fixture);
    const first = await publishResearch(fixture, "chain-a");
    await publishWorkflow(
      fixture,
      scope,
      "chain-b",
      researchDefinition("chain-b", [{
        id: "start_a",
        uses: "workflow.start",
        with: { workflow: first.workflowId, with: { topic: "a" } },
      }]),
      { activate: true },
    );
    const second = await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.workflow_definitions
        where organization_id = $1 and slug = 'chain-b'`,
      [fixture.organizationId],
    );
    const draft = await expectJson<{ id: string }>(
      await apiCall(
        fixture,
        scope,
        "POST",
        `/v1/workflows/${first.workflowId}/versions`,
        {
          body: {
            definition: researchDefinition("chain-a", [{
              id: "start_b",
              uses: "workflow.start",
              with: { workflow: second.rows[0]!.id, with: { topic: "b" } },
            }]),
          },
        },
      ),
      201,
    );
    const refused = await apiCall(
      fixture,
      scope,
      "POST",
      `/v1/workflows/${first.workflowId}/versions/${draft.id}/publish`,
      { body: {}, headers: { "If-Match": '"1"' } },
    );
    assertEquals(refused.status, 422);
    const body = await refused.text();
    assert(body.includes("workflow_start_loop"), body);
    assert(
      body.includes(
        "This workflow would start itself: chain-a starts chain-b, then chain-b starts chain-a.",
      ),
      body,
    );
  });
});

test("a Start a workflow step is refused when the publisher can't run the target", async () => {
  await withFixture(async (fixture) => {
    const target = await publishResearch(fixture, "research-guarded");
    const viewer = await addMember(fixture, "Viewer", "viewer");
    try {
      const definition = researchDefinition("starter", [{
        id: "kick",
        uses: "workflow.start",
        with: { workflow: target.workflowId, with: { topic: "x" } },
      }]);
      const issuesFor = (principalId: string) =>
        withPgTransaction(
          fixture.runtimePgDatabase,
          (transaction) =>
            workflowChainIssues(transaction, {
              organizationId: fixture.organizationId,
              workflowId: null,
              principalId,
              definition,
            }),
        );
      const forViewer = await issuesFor(viewer.principalId);
      assertEquals(forViewer.map((issue) => [issue.path, issue.code]), [
        ["/steps/0/with/workflow", "workflow_start_not_allowed"],
      ]);
      assert(forViewer[0]!.message.includes("research-guarded"));
      assertEquals(await issuesFor(fixture.principalId), []);
    } finally {
      await cleanupAuthFixture(fixture.pgDatabase, [viewer.email]);
    }
  });
});

test("a Start a workflow step starts nothing when the run's requester can't run the target", async () => {
  await withFixture(async (fixture) => {
    const target = await publishResearch(fixture, "research-requester");
    const viewer = await addMember(fixture, "Viewer", "viewer");
    try {
      const run = await seedRun(fixture);
      await fixture.pgDatabase.query(
        `update bakery.workflow_runs set requested_by = $3
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, run.runId, viewer.principalId],
      );
      await seedStep(fixture, run, "kick");
      const runner = createWorkflowStartStepRunner({
        database: fixture.runtimePgDatabase,
      });
      const done = await runner.run(
        requestFor(fixture, run, "kick", "workflow.start", {
          workflow: target.workflowId,
          with: { topic: "x" },
        }),
      );
      assert(done.kind === "failed");
      assertEquals(done.code, "WORKFLOW_START_NOT_ALLOWED");
      const children = await fixture.pgDatabase.query(
        `select 1 from bakery.workflow_runs
          where organization_id = $1 and spawned_by_run_id = $2`,
        [fixture.organizationId, run.runId],
      );
      assertEquals(children.rows.length, 0);
    } finally {
      await cleanupAuthFixture(fixture.pgDatabase, [viewer.email]);
    }
  });
});
