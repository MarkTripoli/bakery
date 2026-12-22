import { test } from "node:test";
import { createHash } from "node:crypto";
import { assert, assertEquals } from "../helpers/assert.ts";
import { openAuthFixture, signSessionCookie } from "../helpers/auth.ts";
import {
  call,
  cleanupSeededOrganizations,
  type Fixture,
  recordSeededEmail,
  type Seed,
  seedOrganization,
  sendMessage,
} from "../helpers/coordinator-turns.ts";
import type {
  CoordinatorEffect,
  CoordinatorTurnExecutor,
  CoordinatorTurnInput,
} from "../../apps/server/src/modules/conversation/coordinator.ts";
import { processNextConversationTurn } from "../../apps/server/src/modules/conversation/turn-runtime.ts";
import { readTaskState } from "../../apps/server/src/modules/conversation/task-state.ts";
import { publishedPlanVersionId } from "../../apps/server/src/modules/work/run-plan-read.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import {
  buildCoordinatorTurnJobInput,
  COORDINATOR_TASK_BRIEF_MAX_CHARS,
  CoordinatorTurnJobInputSchema,
} from "../../packages/contracts/src/coordinator-turn.ts";

type Colleague = Pick<Seed, "cookie" | "organizationId" | "principalId">;

async function withFixture(
  work: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const fixture = await openAuthFixture();
  try {
    await work(fixture);
  } finally {
    try {
      await cleanupSeededOrganizations(fixture);
    } finally {
      await fixture.close();
    }
  }
}

async function seedColleague(
  fixture: Fixture,
  seed: Seed,
  label: string,
): Promise<Colleague> {
  const providerUserId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const token = `side-${crypto.randomUUID()}`;
  const now = new Date();
  const email = `${label}-${providerUserId}@example.test`;
  recordSeededEmail(email);
  const db = fixture.pgDatabase;
  await db.query(
    `insert into public."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, true, $4, $4)`,
    [providerUserId, label, email, now],
  );
  await db.query(
    `insert into bakery.principals (id, provider_user_id, display_name, principal_type)
     values ($1, $2, $3, 'human')`,
    [principalId, providerUserId, label],
  );
  await db.query(
    `insert into bakery.organization_memberships (
       id, organization_id, principal_id, role, status, joined_at, created_at, updated_at, version
     ) values ($1, $2, $3, 'developer', 'active', $4, $4, $4, 1)`,
    [crypto.randomUUID(), seed.organizationId, principalId, now],
  );
  await db.query(
    `insert into public.session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
     values ($1, $2, $3, $4, $5, $5)`,
    [
      crypto.randomUUID(),
      token,
      providerUserId,
      new Date(now.getTime() + 3_600_000),
      now,
    ],
  );
  return {
    cookie: await signSessionCookie(token, fixture.config.auth!.secret),
    organizationId: seed.organizationId,
    principalId,
  };
}

async function seedTask(fixture: Fixture, seed: Seed): Promise<string> {
  const taskId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.tasks (id, organization_id, application_id, repository_id, conversation_id, title, task_type, created_by)
     values ($1, $2, $3, $4, $5, 'Add a notes line', 'feature', $6)`,
    [
      taskId,
      seed.organizationId,
      seed.applicationId,
      seed.repositoryId,
      seed.conversationId,
      seed.principalId,
    ],
  );
  return taskId;
}

async function openSideChat(
  fixture: Fixture,
  who: Colleague,
  taskId: string,
): Promise<string> {
  const response = await call(fixture, who, "/v1/conversations", {
    method: "POST",
    body: { sideOfTaskId: taskId, title: "Side chat" },
  });
  assert(
    response.status === 201 || response.status === 200,
    `${response.status}`,
  );
  return ((await response.json()) as { id: string }).id;
}

function answering(effects: readonly CoordinatorEffect[]) {
  const inputs: CoordinatorTurnInput[] = [];
  const executor: CoordinatorTurnExecutor = {
    execute(input) {
      inputs.push(input);
      return Promise.resolve({ status: "completed", effects });
    },
  };
  return { executor, inputs };
}

function runtime(fixture: Fixture, executor: CoordinatorTurnExecutor) {
  return {
    database: fixture.runtimePgDatabase,
    executor,
    leaseMs: 60_000,
    heartbeatMs: 100,
  };
}

test("a side chat is one private conversation per person and task, outside every list", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-open");
    const taskId = await seedTask(fixture, seed);
    const colleague = await seedColleague(fixture, seed, "colleague");
    const mine = await openSideChat(fixture, seed, taskId);
    assertEquals(await openSideChat(fixture, seed, taskId), mine);
    const theirs = await openSideChat(fixture, colleague, taskId);
    assert(theirs !== mine);
    for (const who of [seed, colleague]) {
      const list = await call(fixture, who, "/v1/conversations?limit=100");
      const ids = ((await list.json()) as { items: { id: string }[] }).items
        .map((item) => item.id);
      assert(ids.includes(seed.conversationId));
      assert(!ids.includes(mine) && !ids.includes(theirs));
    }
    const unknownTask = await call(fixture, seed, "/v1/conversations", {
      method: "POST",
      body: { sideOfTaskId: crypto.randomUUID(), title: "Side chat" },
    });
    assertEquals(unknownTask.status, 404);
  }));

test("only the asker can read, write or run a side chat", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-private");
    const taskId = await seedTask(fixture, seed);
    const colleague = await seedColleague(fixture, seed, "colleague");
    const sideId = await openSideChat(fixture, seed, taskId);
    const sent = await call(
      fixture,
      seed,
      `/v1/conversations/${sideId}/messages`,
      {
        method: "POST",
        body: {
          body: "Is it covered by tests?",
          clientMessageId: crypto.randomUUID(),
          intent: "agent_request",
        },
      },
    );
    assertEquals(sent.status, 201);
    const turns = await call(
      fixture,
      seed,
      `/v1/conversations/${sideId}/turns`,
    );
    const turn = ((await turns.json()) as {
      items: { id: string; version: number }[];
    }).items[0];
    const turnId = turn.id;
    const turnVersion = turn.version;

    for (
      const path of [
        `/v1/conversations/${sideId}`,
        `/v1/conversations/${sideId}/messages`,
        `/v1/conversations/${sideId}/turns`,
        `/v1/conversations/${sideId}/participants`,
        `/v1/conversation-turns/${turnId}`,
      ]
    ) {
      assertEquals(
        (await call(fixture, seed, path)).status,
        200,
        `owner reads ${path}`,
      );
      const other = await call(fixture, colleague, path);
      assertEquals(other.status, 404, `colleague reads ${path}`);
      await other.body?.cancel();
    }
    const syncPath = `/v1/sync?scopeType=conversation&scopeId=${sideId}`;
    const ownSync = await call(fixture, seed, syncPath);
    assertEquals(ownSync.status, 200);
    await ownSync.body?.cancel();
    const otherSync = await call(fixture, colleague, syncPath);
    assertEquals(otherSync.status, 404);
    await otherSync.body?.cancel();
    const intruder = await call(
      fixture,
      colleague,
      `/v1/conversations/${sideId}/messages`,
      {
        method: "POST",
        body: {
          body: "hello",
          clientMessageId: crypto.randomUUID(),
          intent: "discussion",
        },
      },
    );
    assertEquals(intruder.status, 404);
    const cancel = await call(
      fixture,
      colleague,
      `/v1/conversation-turns/${turnId}/cancel`,
      {
        method: "POST",
        ifMatch: turnVersion,
      },
    );
    assertEquals(cancel.status, 404);
    const rename = await call(
      fixture,
      colleague,
      `/v1/conversations/${sideId}`,
      {
        method: "PATCH",
        ifMatch: 1,
        body: { title: "mine now" },
      },
    );
    assertEquals(rename.status, 404);
    const stillQueued = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.conversation_turns where id = $1`,
      [turnId],
    );
    assertEquals(stillQueued.rows[0]?.status, "queued");
  }));

test("a side question takes plain questions only: no mentions, no discussion", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-input");
    const taskId = await seedTask(fixture, seed);
    const colleague = await seedColleague(fixture, seed, "colleague");
    const sideId = await openSideChat(fixture, seed, taskId);
    const post = (body: Record<string, unknown>) =>
      call(fixture, seed, `/v1/conversations/${sideId}/messages`, {
        method: "POST",
        body: { clientMessageId: crypto.randomUUID(), ...body },
      });
    const discussion = await post({ body: "note", intent: "discussion" });
    assertEquals(discussion.status, 422);
    await discussion.body?.cancel();
    const mention = await post({
      body: "ask them",
      intent: "agent_request",
      mentions: [colleague.principalId],
    });
    assertEquals(mention.status, 422);
    await mention.body?.cancel();
    const grants = await fixture.pgDatabase.query(
      `select 1 from bakery.conversation_access_grants where conversation_id = $1`,
      [sideId],
    );
    assertEquals(grants.rows.length, 0);
  }));

test("a side question is answered from the task and only ever replies", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-answer");
    const taskId = await seedTask(fixture, seed);
    await sendMessage(fixture, seed, "discussion", "Please add the notes line");
    const sideId = await openSideChat(fixture, seed, taskId);
    const asked = await call(
      fixture,
      seed,
      `/v1/conversations/${sideId}/messages`,
      {
        method: "POST",
        body: {
          body: "What is left to do?",
          clientMessageId: crypto.randomUUID(),
          intent: "agent_request",
        },
      },
    );
    assertEquals(asked.status, 201);
    const probe = answering([
      { type: "reply", body: "Nothing is left." },
      { type: "question", prompt: "Shall I start?" },
      {
        type: "planRevision",
        title: "Plan",
        steps: [{ id: "a", title: "A", detail: "" }],
      },
    ]);
    const done = await processNextConversationTurn(
      runtime(fixture, probe.executor),
      { organizationId: seed.organizationId, conversationId: sideId },
    );
    assertEquals(done.kind, "processed");
    assertEquals(probe.inputs.length, 1);
    const input = probe.inputs[0];
    assertEquals(input.scope.taskId, taskId);
    assertEquals(input.scope.repositoryId, seed.repositoryId);
    assertEquals(input.messages.map((m) => m.body), ["What is left to do?"]);
    assertEquals(
      input.sideChat?.taskMessages.map((m) => m.body),
      ["Please add the notes line"],
    );

    const side = await call(
      fixture,
      seed,
      `/v1/conversations/${sideId}/messages`,
    );
    const sideBodies = ((await side.json()) as {
      items: { body: string; intent: string }[];
    }).items.map((m) => [m.intent, m.body]);
    assertEquals(sideBodies.sort(), [
      ["agent_output", "Nothing is left."],
      ["agent_request", "What is left to do?"],
    ]);
    const effects = await fixture.pgDatabase.query<{ kind: string; n: number }>(
      `select 'questions' as kind, count(*)::int as n from bakery.questions where organization_id = $1
       union all select 'plans', count(*)::int from bakery.plan_revisions where organization_id = $1
       union all select 'main turns', count(*)::int from bakery.conversation_turns where conversation_id = $2
       union all select 'main messages', count(*)::int from bakery.messages where conversation_id = $2`,
      [seed.organizationId, seed.conversationId],
    );
    assertEquals(
      Object.fromEntries(effects.rows.map((row) => [row.kind, row.n])),
      { questions: 0, plans: 0, "main turns": 0, "main messages": 1 },
    );
  }));

test("a side question the agent answers with no reply fails the turn", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-fail");
    const taskId = await seedTask(fixture, seed);
    const sideId = await openSideChat(fixture, seed, taskId);
    await call(fixture, seed, `/v1/conversations/${sideId}/messages`, {
      method: "POST",
      body: {
        body: "Ship it?",
        clientMessageId: crypto.randomUUID(),
        intent: "agent_request",
      },
    });
    const probe = answering([{ type: "question", prompt: "Which one?" }]);
    await processNextConversationTurn(runtime(fixture, probe.executor), {
      organizationId: seed.organizationId,
      conversationId: sideId,
    });
    const turn = await fixture.pgDatabase.query<
      { status: string; failure: { code: string } }
    >(
      `select status, failure from bakery.conversation_turns where conversation_id = $1`,
      [sideId],
    );
    assertEquals(turn.rows[0]?.status, "failed");
    assertEquals(turn.rows[0]?.failure.code, "side_chat_answer_missing");
  }));

async function seedTaskState(fixture: Fixture, seed: Seed, taskId: string) {
  const db = fixture.pgDatabase;
  const workflowId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const planStepId = crypto.randomUUID();
  const artifactId = crypto.randomUUID();
  const planVersionId = crypto.randomUUID();
  const plan = "# Plan\n\n## Phase 1: Add the HTTP step\n\nWrite it.\n";
  const content = Buffer.from(plan);
  await db.query(
    `update bakery.tasks set description = $3, status = 'failed'
      where organization_id = $1 and id = $2`,
    [seed.organizationId, taskId, "BRIEF-7c1e " + "x".repeat(9_000)],
  );
  await db.query(
    `insert into bakery.workflow_definitions (id, organization_id, slug, name)
     values ($1, $2, $3, 'Deliver')`,
    [workflowId, seed.organizationId, `d-${workflowId}`],
  );
  await db.query(
    `insert into bakery.workflow_versions (id, organization_id, workflow_id,
       revision, source_yaml, normalized_spec, digest, status, created_by)
     values ($1, $2, $3, 1, 'name: d', '{"name":"d"}', $4, 'published', $5)`,
    [
      versionId,
      seed.organizationId,
      workflowId,
      `d-${versionId}`,
      seed.principalId,
    ],
  );
  await db.query(
    `insert into bakery.workflow_runs (id, organization_id, task_id,
       workflow_version_id, requested_by, status, snapshot, budget_limit_usd)
     values ($1, $2, $3, $4, $5, 'failed', '{"name":"d"}', 0)`,
    [runId, seed.organizationId, taskId, versionId, seed.principalId],
  );
  await db.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input, output)
     values ($1, $2, $3, 'plan', 1, 0, 'completed', '{}', $4)`,
    [
      planStepId,
      seed.organizationId,
      runId,
      JSON.stringify({ artifacts: [{ versionId: planVersionId }] }),
    ],
  );
  await db.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input, error)
     values ($1, $2, $3, 'verification', 2, 0, 'failed', '{}', $4)`,
    [
      crypto.randomUUID(),
      seed.organizationId,
      runId,
      JSON.stringify({ code: "checks_failed", message: "pnpm lint exited 1" }),
    ],
  );
  await db.query(
    `insert into bakery.artifacts
       (id, organization_id, task_id, artifact_type, name, revision, version)
     values ($1, $2, $3, 'bakery-plan', 'Plan', 1, 1)`,
    [artifactId, seed.organizationId, taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions
       (id, organization_id, artifact_id, task_id, run_id, run_step_id,
        revision, author_id, metadata, content, sha256, size_bytes, media_type)
     values ($1, $2, $3, $4, $5, $6, 1, $7, '{}', $8, $9, $10, 'text/markdown')`,
    [
      planVersionId,
      seed.organizationId,
      artifactId,
      taskId,
      runId,
      planStepId,
      seed.principalId,
      content,
      createHash("sha256").update(content).digest("hex"),
      content.byteLength,
    ],
  );
  await db.query(
    `insert into bakery.questions (organization_id, kind, conversation_id,
       task_id, run_id, generation, prompt, status, decision, plan_version_id)
     values ($1, 'approval', $2, $3, $4, 1, 'Approve the plan?', 'answered',
             'approve', $5)`,
    [seed.organizationId, seed.conversationId, taskId, runId, planVersionId],
  );
  await db.query(
    `insert into bakery.questions (organization_id, kind, conversation_id,
       task_id, generation, prompt)
     values ($1, 'question', $2, $3, 1, 'Which port should it use?')`,
    [seed.organizationId, seed.conversationId, taskId],
  );
  return { runId, plan };
}

test("both chats answer from the task's brief, approved plan, run steps and open questions", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "side-state");
    const taskId = await seedTask(fixture, seed);
    const { runId, plan } = await seedTaskState(fixture, seed, taskId);
    const sideId = await openSideChat(fixture, seed, taskId);
    const asked = await call(
      fixture,
      seed,
      `/v1/conversations/${sideId}/messages`,
      {
        method: "POST",
        body: {
          body: "What is left to do?",
          clientMessageId: crypto.randomUUID(),
          intent: "agent_request",
        },
      },
    );
    assertEquals(asked.status, 201);
    assertEquals(
      (await sendMessage(fixture, seed, "agent_request", "What is left to do?"))
        .status,
      201,
    );
    const probe = answering([{ type: "reply", body: "Fix the lint step." }]);
    for (const conversationId of [sideId, seed.conversationId]) {
      const done = await processNextConversationTurn(
        runtime(fixture, probe.executor),
        { organizationId: seed.organizationId, conversationId },
      );
      assertEquals(done.kind, "processed");
    }
    assertEquals(probe.inputs.length, 2);
    for (const input of probe.inputs) {
      const state = input.taskState;
      assert(state !== null && state !== undefined, "task state missing");
      assertEquals(state.title, "Add a notes line");
      assertEquals(state.status, "failed");
      assert(state.brief.startsWith("BRIEF-7c1e "));
      assertEquals(state.brief.length, COORDINATOR_TASK_BRIEF_MAX_CHARS);
      assertEquals(state.briefTruncated, true);
      assertEquals(state.approvedPlan, {
        source: "run_approval",
        approved: true,
        text: plan,
        truncated: false,
        approval: { decidedAt: null, note: null },
      });
      assertEquals(state.latestRun, {
        id: runId,
        workflowName: "Deliver",
        status: "failed",
        outcome: null,
        outcomeReason: null,
        steps: [
          { stepKey: "plan", status: "completed", failureReason: null },
          {
            stepKey: "verification",
            status: "failed",
            failureReason: "checks_failed: pnpm lint exited 1",
          },
        ],
        stepsOmitted: 0,
      });
      assertEquals(state.openQuestions, [
        { kind: "question", prompt: "Which port should it use?" },
      ]);
      const job = buildCoordinatorTurnJobInput(input);
      assertEquals(job.taskState, state);
      assert(CoordinatorTurnJobInputSchema.safeParse(job).success);
    }
  }));

async function seedSignedOffPlanOfOtherType(
  fixture: Fixture,
  seed: Seed,
  taskId: string,
  approvalAskedAt = "2026-12-21T17:30:00.000Z",
) {
  const db = fixture.pgDatabase;
  const workflowId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const planStepId = crypto.randomUUID();
  const artifactId = crypto.randomUUID();
  const planVersionId = crypto.randomUUID();
  const plan = "# Plan\n\n## Phase 1: Six new steps\n\nBuild them.\n";
  const content = Buffer.from(plan);
  const spec = {
    name: "d",
    steps: [
      { id: "brief", uses: "task.brief" },
      {
        id: "plan",
        uses: "agent.freeform",
        outputs: [{ name: "plan", kind: "bakery-plan" }],
      },
    ],
  };
  await db.query(
    `insert into bakery.workflow_definitions (id, organization_id, slug, name)
     values ($1, $2, $3, 'Deliver one shot')`,
    [workflowId, seed.organizationId, `d-${workflowId}`],
  );
  await db.query(
    `insert into bakery.workflow_versions (id, organization_id, workflow_id,
       revision, source_yaml, normalized_spec, digest, status, created_by)
     values ($1, $2, $3, 1, 'name: d', $4, $5, 'published', $6)`,
    [
      versionId,
      seed.organizationId,
      workflowId,
      JSON.stringify(spec),
      `d-${versionId}`,
      seed.principalId,
    ],
  );
  await db.query(
    `insert into bakery.workflow_runs (id, organization_id, task_id,
       workflow_version_id, requested_by, status, snapshot, budget_limit_usd)
     values ($1, $2, $3, $4, $5, 'failed', '{"name":"d"}', 0)`,
    [runId, seed.organizationId, taskId, versionId, seed.principalId],
  );
  await db.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input, output)
     values ($1, $2, $3, 'plan', 1, 0, 'completed', '{}', $4)`,
    [
      planStepId,
      seed.organizationId,
      runId,
      JSON.stringify({ artifacts: [{ versionId: planVersionId }] }),
    ],
  );
  await db.query(
    `insert into bakery.artifacts
       (id, organization_id, task_id, artifact_type, name, revision, version)
     values ($1, $2, $3, 'other', 'plan.md', 1, 1)`,
    [artifactId, seed.organizationId, taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions
       (id, organization_id, artifact_id, task_id, run_id, run_step_id,
        revision, author_id, metadata, content, sha256, size_bytes, media_type,
        created_at)
     values ($1, $2, $3, $4, $5, $6, 1, $7, '{}', $8, $9, $10, 'text/markdown',
             '2026-12-21T17:20:00.000Z')`,
    [
      planVersionId,
      seed.organizationId,
      artifactId,
      taskId,
      runId,
      planStepId,
      seed.principalId,
      content,
      createHash("sha256").update(content).digest("hex"),
      content.byteLength,
    ],
  );
  await db.query(
    `insert into bakery.questions (organization_id, kind, conversation_id,
       task_id, run_id, generation, prompt, status, decision, decided_at,
       decision_comment, step_key, subject_type, subject_id, created_at)
     values ($1, 'approval', $2, $3, $4, 1, 'Approve the plan?', 'answered',
             'approve', '2026-12-21T17:34:26.682Z',
             'Approved. Keep every earlier condition.',
             'plan_signoff.approve', 'run_step', $4, $5)`,
    [seed.organizationId, seed.conversationId, taskId, runId, approvalAskedAt],
  );
  return { runId, plan, planVersionId };
}

test("task state finds a signed-off plan the plan step stored as another type", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "plan-other-type");
    const taskId = await seedTask(fixture, seed);
    const { runId, plan, planVersionId } = await seedSignedOffPlanOfOtherType(
      fixture,
      seed,
      taskId,
    );
    const state = await readTaskState(
      fixture.runtimePgDatabase,
      seed.organizationId,
      taskId,
    );
    assertEquals(state?.approvedPlan, {
      source: "run_approval",
      approved: true,
      text: plan,
      truncated: false,
      approval: {
        decidedAt: "2026-12-21T17:34:26.682Z",
        note: "Approved. Keep every earlier condition.",
      },
    });
    const bound = await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) =>
        publishedPlanVersionId(transaction, seed.organizationId, runId),
    );
    assertEquals(bound, planVersionId);
  }));

test("an approval asked before the plan existed does not sign off that plan", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "plan-asked-before");
    const taskId = await seedTask(fixture, seed);
    const { plan } = await seedSignedOffPlanOfOtherType(
      fixture,
      seed,
      taskId,
      "2026-12-21T17:10:00.000Z",
    );
    const state = await readTaskState(
      fixture.runtimePgDatabase,
      seed.organizationId,
      taskId,
    );
    assertEquals(state?.approvedPlan?.approved, false);
    assertEquals(state?.approvedPlan?.text, plan);
    assertEquals(state?.approvedPlan?.approval, null);
  }));
