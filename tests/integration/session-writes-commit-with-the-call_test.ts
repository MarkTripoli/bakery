import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { JobSeed } from "../helpers/worker-execution.ts";
import {
  type AgentFixture,
  agentSession,
  insertChildTask,
  seedOtherRun,
} from "../helpers/agent-session.ts";

type Session = Awaited<ReturnType<typeof agentSession>>;
type Target = { target: JobSeed; stepKey: string };

async function spawnedTarget(
  fixture: AgentFixture,
  session: Session,
): Promise<Target> {
  const target = await seedOtherRun(fixture);
  await fixture.pgDatabase.query(
    `update bakery.workflow_runs set spawned_by_run_id = $3
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, target.runId, session.own.runId],
  );
  const step = await fixture.pgDatabase.query<{ step_key: string }>(
    `update bakery.run_steps set status = 'pending'
      where organization_id = $1 and id = $2
      returning step_key`,
    [fixture.organizationId, target.runStepId],
  );
  return { target, stepKey: step.rows[0].step_key };
}

const note = (session: Session, target: Target, body = "Use staging.") =>
  session.call("runSteps.note", {
    id: target.target.runId,
    stepKey: target.stepKey,
    body,
  });

async function spawn(fixture: AgentFixture, session: Session) {
  await fixture.pgDatabase.query(
    `update bakery.workflow_runs set budget_limit_usd = '0.050000'
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, session.own.runId],
  );
  const child = await insertChildTask(fixture, session.own);
  const profile = await fixture.pgDatabase.query<{ id: string }>(
    `select repository_profile_id as id from bakery.tasks
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, child.taskId],
  );
  return () =>
    session.call("runs.create", {
      id: child.taskId,
      workflowVersionId: session.own.workflowVersionId,
      repositoryProfileId: profile.rows[0].id,
      executionMode: "repository",
      budgetLimitUsd: "0.010000",
      inputs: { taskId: child.taskId },
    });
}

const count = async (
  fixture: AgentFixture,
  sql: string,
  params: unknown[] = [],
) =>
  (await fixture.pgDatabase.query<{ n: number }>(
    `select count(*)::int as n from ${sql}`,
    [fixture.organizationId, ...params],
  )).rows[0].n;

const steerLedger = (fixture: AgentFixture, runId: string) =>
  count(
    fixture,
    "bakery.decisions_ledger where organization_id = $1 and run_id = $2 and kind = 'steer'",
    [runId],
  );

const runs = (fixture: AgentFixture) =>
  count(fixture, "bakery.workflow_runs where organization_id = $1");

const gatewayOutcomes = async (fixture: AgentFixture, operation: string) =>
  (await fixture.pgDatabase.query<{ outcome: string }>(
    `select outcome from bakery.session_operation_audits
      where organization_id = $1 and operation = $2`,
    [fixture.organizationId, operation],
  )).rows.map((row) => row.outcome);

async function waitForBlockedWrite(
  fixture: AgentFixture,
  relation: string,
  answered: () => Response | undefined,
) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const early = answered();
    if (early !== undefined) {
      throw new Error(
        "the call answered before its write: " + early.status + " " +
          await early.clone().text(),
      );
    }
    const waiting = await fixture.pgDatabase.query<{ n: number }>(
      "select count(*)::int as n from pg_locks where relation = $1::regclass and not granted",
      [relation],
    );
    if (waiting.rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the operation never reached its write");
}

async function callAsLeaseLapses(
  fixture: AgentFixture,
  session: Session,
  relation: string,
  call: () => Promise<Response>,
): Promise<Response> {
  await fixture.pgDatabase.query(
    "update bakery.job_attempts set lease_expires_at = clock_timestamp() + interval '12 seconds' where id = $1",
    [session.attemptId],
  );
  const holder = await fixture.pgDatabase.connect();
  try {
    await holder.query("begin");
    await holder.query(`lock table ${relation} in share row exclusive mode`);
    let settled: Response | undefined;
    const pending = call().then((response) => {
      settled = response;
      return response;
    });
    await waitForBlockedWrite(fixture, relation, () => settled);
    await holder.query(
      "select pg_sleep(greatest(0, extract(epoch from lease_expires_at - clock_timestamp()) + 0.5)) from bakery.job_attempts where id = $1",
      [session.attemptId],
    );
    await holder.query("commit");
    return await pending;
  } finally {
    await holder.query("rollback");
    holder.release();
  }
}

async function expectLeaseExpired(response: Response) {
  const text = await response.text();
  assertEquals(response.status, 409, text);
  assertEquals((JSON.parse(text) as { code: string }).code, "LEASE_EXPIRED");
}

test("session writes commit with the call: a steer note rolls back when the lease lapses", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const target = await spawnedTarget(fixture, session);
    await expectLeaseExpired(
      await callAsLeaseLapses(
        fixture,
        session,
        "bakery.decisions_ledger",
        () => note(session, target),
      ),
    );
    assertEquals(await steerLedger(fixture, target.target.runId), 0);
    assertEquals(
      await count(
        fixture,
        "bakery.audit_events where organization_id = $1 and operation = 'runSteps.note'",
      ),
      0,
    );
    assertEquals(await gatewayOutcomes(fixture, "runSteps.note"), ["unknown"]);
  }));

test("session writes commit with the call: a started run rolls back when the lease lapses", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "run_start" });
    const start = await spawn(fixture, session);
    const before = await runs(fixture);
    await expectLeaseExpired(
      await callAsLeaseLapses(
        fixture,
        session,
        "bakery.workflow_runs",
        start,
      ),
    );
    assertEquals(await runs(fixture), before);
    assertEquals(
      await count(
        fixture,
        "bakery.audit_events where organization_id = $1 and operation = 'runs.spawn.agent'",
      ),
      0,
    );
    assertEquals(await gatewayOutcomes(fixture, "runs.create"), ["unknown"]);
  }));

test("session writes commit with the call: a call on a live lease keeps its writes", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const target = await spawnedTarget(fixture, session);
    const response = await note(session, target);
    assertEquals(response.status, 200, await response.text());
    assertEquals(await steerLedger(fixture, target.target.runId), 1);
    assertEquals(await gatewayOutcomes(fixture, "runSteps.note"), ["allowed"]);
  }));

test("session writes commit with the call: a refused steer keeps its refusal record", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const own = await fixture.pgDatabase.query<{ step_key: string }>(
      `update bakery.run_steps set status = 'pending'
        where organization_id = $1 and id = $2
        returning step_key`,
      [fixture.organizationId, session.own.runStepId],
    );
    const response = await note(session, {
      target: session.own,
      stepKey: own.rows[0].step_key,
    });
    assertEquals(response.status, 403, await response.text());
    assertEquals(
      await count(
        fixture,
        "bakery.audit_events where organization_id = $1 and operation = 'runs.steer.refused'",
      ),
      1,
    );
    assertEquals(await steerLedger(fixture, session.own.runId), 0);
    assertEquals(await gatewayOutcomes(fixture, "runSteps.note"), ["denied"]);
  }));

test("session writes commit with the call: a call the caller abandons keeps no write", () =>
  withWorkerFixture(async (fixture) => {
    const session = await agentSession(fixture, { granted: "steer" });
    const target = await spawnedTarget(fixture, session);
    const abort = new AbortController();
    const fetch = fixture.app.fetch;
    fixture.app.fetch = ((request: Request) =>
      fetch.call(
        fixture.app,
        new Request(request, { signal: abort.signal }),
      )) as typeof fetch;
    const holder = await fixture.pgDatabase.connect();
    try {
      await holder.query("begin");
      await holder.query(
        "lock table bakery.decisions_ledger in share row exclusive mode",
      );
      let answered = false;
      const pending = note(session, target).then(async (response) => {
        answered = true;
        await response.body?.cancel();
        return response.status;
      });
      await waitForBlockedWrite(
        fixture,
        "bakery.decisions_ledger",
        () => undefined,
      );
      abort.abort();
      const deadline = Date.now() + 4000;
      while (!answered && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assertEquals(answered, true, "the abandoned call still waits");
      assertEquals(await pending, 500);
      await holder.query("commit");
      assertEquals(await steerLedger(fixture, target.target.runId), 0);
      assertEquals(await gatewayOutcomes(fixture, "runSteps.note"), [
        "unknown",
      ]);
    } finally {
      fixture.app.fetch = fetch;
      await holder.query("rollback");
      holder.release();
    }
  }));
