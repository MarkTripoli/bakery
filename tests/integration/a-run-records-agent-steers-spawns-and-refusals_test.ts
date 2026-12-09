import { assert, assertEquals } from "@std/assert";
import {
  type AgentFixture,
  agentSession,
  copyRunTo,
  insertChildTask,
  seedOtherRun,
} from "../helpers/agent-session.ts";
import { addMember } from "../helpers/run-requests.ts";
import { apiCall, expectJson } from "../helpers/fixed-coding-preset.ts";
import { enforceSpendLimits } from "../helpers/spend-limits.ts";
import type { JobSeed } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Session = Awaited<ReturnType<typeof agentSession>>;

type Entry = {
  id: string;
  kind: string;
  actorKind: string;
  actorName: string | null;
  stepKey: string | null;
  message: string | null;
  steersReviewer: boolean;
  taskId: string | null;
  taskTitle: string | null;
  refusalReason: string | null;
  limit: number | null;
};

type Page = { items: Entry[]; nextCursor: string | null };

type Target = { target: JobSeed; stepKey: string };

const activity = async (fixture: AgentFixture, runId: string, query = "") =>
  await expectJson<Page>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/runs/${runId}/activity${query}`,
    ),
    200,
  );

async function withPendingStep(
  fixture: AgentFixture,
  target: JobSeed,
): Promise<Target> {
  const step = await fixture.pgDatabase.query<{ step_key: string }>(
    `update bakery.run_steps set status = 'pending'
      where organization_id = $1 and id = $2
      returning step_key`,
    [fixture.organizationId, target.runStepId],
  );
  return { target, stepKey: step.rows[0].step_key };
}

async function spawnedTarget(fixture: AgentFixture, session: Session) {
  const target = await seedOtherRun(fixture);
  await fixture.pgDatabase.query(
    `update bakery.workflow_runs set spawned_by_run_id = $3
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, target.runId, session.own.runId],
  );
  return await withPendingStep(fixture, target);
}

const note = (session: Session, target: Target, body = "Use staging.") =>
  session.call("runSteps.note", {
    id: target.target.runId,
    stepKey: target.stepKey,
    body,
  });

async function status(response: Promise<Response>): Promise<number> {
  const settled = await response;
  await settled.body?.cancel();
  return settled.status;
}

const refusalRows = async (fixture: AgentFixture) =>
  (await fixture.pgDatabase.query<{
    operation: string;
    outcome: string;
    resource_id: string;
    details: Record<string, unknown>;
  }>(
    `select operation, outcome, resource_id, details from bakery.audit_events
      where organization_id = $1
        and operation in ('runs.spawn.refused', 'runs.steer.refused')
      order by created_at, id`,
    [fixture.organizationId],
  )).rows;

const gatewayOutcomes = async (fixture: AgentFixture) =>
  (await fixture.pgDatabase.query<{ outcome: string }>(
    `select outcome from bakery.session_operation_audits
      where organization_id = $1`,
    [fixture.organizationId],
  )).rows.map((row) => row.outcome);

const refusals = async (fixture: AgentFixture, runId: string) =>
  (await activity(fixture, runId)).items.filter((item) =>
    item.kind.startsWith("refused_")
  );

Deno.test("a refused agent steer is on the agent's run once, with its reason", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const own = await withPendingStep(fixture, session.own);
    assertEquals(await status(note(session, own)), 403);
    assertEquals(await status(note(session, own, "Again.")), 403);

    const rows = await refusalRows(fixture);
    assertEquals(rows.length, 1);
    assertEquals(rows[0].operation, "runs.steer.refused");
    assertEquals(rows[0].outcome, "denied");
    assertEquals(rows[0].resource_id, session.own.runId);
    assertEquals(rows[0].details.actorKind, "agent");
    assertEquals(await gatewayOutcomes(fixture), ["denied", "denied"]);

    const page = await activity(fixture, session.own.runId);
    assertEquals(page.items.length, 1);
    assertEquals(page.items[0].kind, "refused_steer");
    assertEquals(page.items[0].actorKind, "agent");
    assertEquals(page.items[0].refusalReason, "steer_own_run");
    assertEquals(page.items[0].stepKey, own.stepKey);
    assertEquals(page.items[0].message, null);
  }));

Deno.test("a call the agent holds no grant for is recorded as refused", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: null });
    const target = await spawnedTarget(fixture, session);
    assertEquals(await status(note(session, target)), 403);
    const task = await insertChildTask(fixture, session.own);
    assertEquals(
      await status(session.call("runs.create", { id: task.taskId })),
      403,
    );

    assertEquals(await gatewayOutcomes(fixture), ["denied", "denied"]);
    assertEquals(
      (await refusals(fixture, session.own.runId))
        .map((item) => [item.kind, item.refusalReason, item.stepKey]),
      [
        ["refused_steer", "steer_requires_grant", target.stepKey],
        ["refused_start_task", "spawn_requires_grant", null],
      ],
    );
  }));

Deno.test("a refusal never copies what the agent named outside its own tree", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: null });
    const stranger = await withPendingStep(
      fixture,
      await seedOtherRun(fixture),
    );
    assertEquals(await status(note(session, stranger)), 403);
    assertEquals(
      await status(session.call("runSteps.note", {
        id: "not-a-run",
        stepKey: "anything the agent typed",
        body: "x",
      })),
      403,
    );
    const target = await spawnedTarget(fixture, session);
    assertEquals(
      await status(session.call("runSteps.note", {
        id: target.target.runId,
        stepKey: "no-such-step",
        body: "x",
      })),
      403,
    );

    const rows = await refusalRows(fixture);
    assertEquals(rows.length, 1);
    assertEquals("targetRunId" in rows[0].details, false);
    assertEquals("stepKey" in rows[0].details, false);
    assertEquals((await activity(fixture, stranger.target.runId)).items, []);
  }));

Deno.test("an unknown target stays unknown and leaves no refusal row", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const stranger = await withPendingStep(
      fixture,
      await seedOtherRun(fixture),
    );
    assertEquals(await status(note(session, stranger)), 404);
    assertEquals(await refusalRows(fixture), []);
  }));

Deno.test("a bound that was reached is recorded with the bound", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const target = await spawnedTarget(fixture, session);
    for (let index = 0; index < 20; index += 1) {
      await fixture.pgDatabase.query(
        `insert into bakery.decisions_ledger (
           organization_id, task_id, run_id, kind, subject_kind, subject_id,
           decided_by, detail
         ) values ($1, $2, $3, 'steer', 'run', $3, $4, $5::jsonb)`,
        [
          fixture.organizationId,
          target.target.taskId,
          target.target.runId,
          fixture.principalId,
          JSON.stringify({ actorKind: "agent", fromRunId: session.own.runId }),
        ],
      );
    }
    assertEquals(await status(note(session, target)), 409);
    const [entry] = await refusals(fixture, session.own.runId);
    assertEquals(entry.refusalReason, "steer_count_exceeded");
    assertEquals(entry.limit, 20);

    const first = await activity(fixture, target.target.runId, "?limit=15");
    assert(first.nextCursor !== null);
    const rest = await activity(
      fixture,
      target.target.runId,
      `?limit=15&cursor=${encodeURIComponent(first.nextCursor)}`,
    );
    const ids = [...first.items, ...rest.items].map((item) => item.id);
    assertEquals(new Set(ids).size, ids.length);
    assertEquals(
      [...first.items, ...rest.items].filter((item) => item.kind === "steered")
        .length,
      20,
    );
    assertEquals(rest.nextCursor, null);
  }));

Deno.test("a steer shows on the steered run for an agent and a person alike", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const target = await spawnedTarget(fixture, session);
    assertEquals(await status(note(session, target, "From the agent.")), 200);
    assertEquals(
      await status(apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/runs/${target.target.runId}/steps/${target.stepKey}/notes`,
        { body: { body: "From a person." } },
      )),
      201,
    );

    const steers = (await activity(fixture, target.target.runId)).items
      .filter((item) => item.kind === "steered");
    assertEquals(
      steers.map((item) => [item.actorKind, item.message, item.stepKey]),
      [
        ["agent", "From the agent.", target.stepKey],
        ["person", "From a person.", target.stepKey],
      ],
    );
    assertEquals(steers[0].actorName, null);
    assert(steers[1].actorName !== null);
    assertEquals(steers.map((item) => item.steersReviewer), [false, false]);
  }));

Deno.test("a task an agent starts shows on both runs, linked both ways", () =>
  withWorkerFixture(async (fixture) => {
    await enforceSpendLimits(fixture.pgDatabase, fixture.organizationId);
    const session = await agentSession(fixture, { granted: "run_start" });
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set budget_limit_usd = 0.05
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, session.own.runId],
    );
    const child = await insertChildTask(fixture, session.own);
    const profile = await fixture.pgDatabase.query<{ id: string }>(
      `select repository_profile_id as id from bakery.tasks
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, child.taskId],
    );
    const spawn = (budgetLimitUsd?: string) =>
      session.call("runs.create", {
        id: child.taskId,
        workflowVersionId: session.own.workflowVersionId,
        repositoryProfileId: profile.rows[0].id,
        executionMode: "repository",
        ...(budgetLimitUsd === undefined ? {} : { budgetLimitUsd }),
        inputs: { taskId: child.taskId },
      });
    assertEquals(await status(spawn()), 409);
    const started = await expectJson<{ result: { id: string } }>(
      await spawn("0.010000"),
      200,
    );

    const parent = (await activity(fixture, session.own.runId)).items;
    assertEquals(
      parent.map((item) => [item.kind, item.refusalReason, item.taskId]),
      [
        ["refused_start_task", "spawn_budget_required", null],
        ["started_task", null, child.taskId],
      ],
    );
    assertEquals(parent[1].taskTitle, "child");
    const own = (await activity(fixture, started.result.id)).items;
    assertEquals(own.map((item) => item.kind), ["started_by_agent"]);
    assertEquals(own[0].taskId, session.own.taskId);
    assert(own[0].taskTitle !== null);
  }));

Deno.test("activity of a run that does not exist is not found", () =>
  withWorkerFixture(async (fixture) => {
    assertEquals(
      await status(apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/runs/${crypto.randomUUID()}/activity`,
      )),
      404,
    );
  }));

async function childInSecondRepository(
  fixture: AgentFixture,
  session: Session,
) {
  const parent = await fixture.pgDatabase.query<{ repository_id: string }>(
    `select repository_id from bakery.tasks
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, session.own.taskId],
  );
  const parentRepository = parent.rows[0].repository_id;
  const second = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.repositories
       (organization_id, application_id, integration_connection_id,
        provider_repo_id, owner, name, default_branch)
     select organization_id, application_id, integration_connection_id,
            'second-' || gen_random_uuid()::text, owner, name || '-second',
            default_branch
       from bakery.repositories
      where organization_id = $1 and id = $2
     returning id`,
    [fixture.organizationId, parentRepository],
  );
  const childRepository = second.rows[0].id;
  const child = await insertChildTask(fixture, session.own);
  await fixture.pgDatabase.query(
    `update bakery.tasks
        set repository_id = $3, repository_profile_id = null,
            repository_profile_revision = null,
            repository_profile_digest = null
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, child.taskId, childRepository],
  );
  await fixture.pgDatabase.query(
    `update bakery.conversations set repository_id = $3
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, child.conversationId, childRepository],
  );
  const childRunId = await copyRunTo(fixture, session.own.runId, {
    taskId: child.taskId,
  });
  await fixture.pgDatabase.query(
    `update bakery.workflow_runs set spawned_by_run_id = $3
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, childRunId, session.own.runId],
  );
  return { parentRepository, childRepository, childRunId, child };
}

async function repositoryGuest(
  fixture: AgentFixture,
  label: string,
  repositoryIds: readonly string[],
) {
  const member = await addMember(fixture, label, "guest");
  for (const repositoryId of repositoryIds) {
    await fixture.pgDatabase.query(
      `insert into bakery.access_bindings
         (organization_id, principal_id, role_key, scope_type, repository_id,
          granted_by_principal_id)
       values ($1, $2, 'developer', 'repository', $3, $4)`,
      [
        fixture.organizationId,
        member.principalId,
        repositoryId,
        fixture.principalId,
      ],
    );
  }
  return member;
}

async function linkedTasks(
  fixture: AgentFixture,
  cookie: string,
  runId: string,
) {
  const page = await expectJson<Page>(
    await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}/activity`, {
      cookie,
    }),
    200,
  );
  return page.items.map((item) => [item.kind, item.taskId, item.taskTitle]);
}

Deno.test("run activity resolves linked tasks per reader", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: null });
    const made = await childInSecondRepository(fixture, session);
    const titles = await fixture.pgDatabase.query<
      { id: string; title: string }
    >(
      `select id, title from bakery.tasks
        where organization_id = $1 and id = any($2::uuid[])`,
      [fixture.organizationId, [session.own.taskId, made.child.taskId]],
    );
    const linked = (kind: string, taskId: string) => [
      kind,
      taskId,
      titles.rows.find((row) => row.id === taskId)!.title,
    ];
    const parentReader = await repositoryGuest(fixture, "parent", [
      made.parentRepository,
    ]);
    const childReader = await repositoryGuest(fixture, "child", [
      made.childRepository,
    ]);
    const bothReader = await repositoryGuest(fixture, "both", [
      made.parentRepository,
      made.childRepository,
    ]);

    assertEquals(
      await linkedTasks(fixture, parentReader.cookie, session.own.runId),
      [["started_task", null, null]],
    );
    assertEquals(
      await linkedTasks(fixture, childReader.cookie, made.childRunId),
      [["started_by_agent", null, null]],
    );
    assertEquals(
      await linkedTasks(fixture, bothReader.cookie, session.own.runId),
      [linked("started_task", made.child.taskId)],
    );
    assertEquals(
      await linkedTasks(fixture, bothReader.cookie, made.childRunId),
      [linked("started_by_agent", session.own.taskId)],
    );
    assertEquals(
      await linkedTasks(fixture, fixture.adminCookie, session.own.runId),
      [linked("started_task", made.child.taskId)],
    );
  }));
