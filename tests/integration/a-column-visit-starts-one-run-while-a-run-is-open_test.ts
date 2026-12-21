import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { resolveOrganizationActor } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { createRunCommand } from "../../apps/server/src/modules/work/run-command.ts";
import { endTaskWithRun } from "../../apps/server/src/modules/work/run-end.ts";
import { changeTaskStatus } from "../../apps/server/src/modules/work/task-status-change.ts";
import {
  createPresetTask,
  presetBudgetEnv,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

async function repository(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(
    fixture,
    fixture,
    `cv-${crypto.randomUUID().slice(0, 8)}`,
  );
  return await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
}

type Repository = Awaited<ReturnType<typeof repository>>;

const moveInto = (
  fixture: WorkerFixture,
  repo: Repository,
  taskId: string,
) =>
  withPgTransaction(fixture.pgDatabase, async (transaction) => {
    const actor = await resolveOrganizationActor(
      transaction,
      fixture.principalId as never,
      fixture.organizationId as never,
    );
    const context = {
      request: new Request("https://internal.invalid/column-visit-test"),
      params: { id: taskId },
      requestId: crypto.randomUUID(),
      traceId: crypto.randomUUID().replaceAll("-", ""),
      signal: new AbortController().signal,
      principal: actor.subject,
      authority: actor,
      transaction,
      commandMetadata: {
        operation: "runs.create",
        idempotencyKey: `column-visit-${crypto.randomUUID()}`,
        target: `/v1/tasks/${taskId}/runs`,
      },
    } as ActionContext;
    return await createRunCommand(
      context,
      contractSchemas.RunCreate.parse(presetRunBody(repo)),
    );
  });

const visitsOf = async (fixture: WorkerFixture, taskId: string) =>
  (await fixture.pgDatabase.query<
    { from_status: string; to_status: string; run_id: string | null }
  >(
    `select from_status, to_status, run_id from bakery.task_column_visits
      where task_id = $1 order by visited_at, id`,
    [taskId],
  )).rows;

const runCount = async (fixture: WorkerFixture, taskId: string) =>
  Number(
    (await fixture.pgDatabase.query<{ count: string }>(
      `select count(*) as count from bakery.workflow_runs where task_id = $1`,
      [taskId],
    )).rows[0].count,
  );

test("a task moving into a workflow column records one visit with the run it started", () =>
  withFixture(async (fixture) => {
    const repo = await repository(fixture);
    const task = await createPresetTask(fixture, fixture, repo);
    const run = await moveInto(fixture, repo, task.id);
    const visits = await visitsOf(fixture, task.id);
    assertEquals(visits.length, 1);
    assertEquals(visits[0].from_status, "draft");
    assertEquals(visits[0].run_id, run.id);
    assertEquals(await runCount(fixture, task.id), 1);
  }));

test("a task leaving and re-entering the column while its run is open starts no second run", () =>
  withFixture(async (fixture) => {
    const repo = await repository(fixture);
    const task = await createPresetTask(fixture, fixture, repo);
    const first = await moveInto(fixture, repo, task.id);
    await withPgTransaction(fixture.pgDatabase, async (transaction) => {
      await changeTaskStatus(transaction, {
        organizationId: fixture.organizationId,
        taskId: task.id,
        toStatus: "draft",
        guardRunId: first.id,
      });
    });
    const again = await moveInto(fixture, repo, task.id);
    assertEquals(again.id, first.id);
    assertEquals(await runCount(fixture, task.id), 1);
    const visits = await visitsOf(fixture, task.id);
    const column = visits[0].to_status;
    assertEquals(visits, [
      { from_status: "draft", to_status: column, run_id: first.id },
      { from_status: column, to_status: "draft", run_id: null },
      { from_status: "draft", to_status: column, run_id: null },
    ]);
    const current = (await fixture.pgDatabase.query<
      { status: string; current_run_id: string }
    >(
      `select status, current_run_id from bakery.tasks where id = $1`,
      [task.id],
    )).rows[0];
    assertEquals(current, { status: column, current_run_id: first.id });
  }));

test("a task re-entering the column after its run ended starts a new run the visit names", () =>
  withFixture(async (fixture) => {
    const repo = await repository(fixture);
    const task = await createPresetTask(fixture, fixture, repo);
    const first = await moveInto(fixture, repo, task.id);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set status = 'failed', finished_at = now(), version = version + 1
        where id = $1`,
      [first.id],
    );
    const scope = (await fixture.pgDatabase.query<{
      application_id: string | null;
      repository_id: string | null;
      conversation_id: string;
    }>(
      `select application_id, repository_id, conversation_id
         from bakery.tasks where id = $1`,
      [task.id],
    )).rows[0];
    await withPgTransaction(fixture.pgDatabase, async (transaction) => {
      await endTaskWithRun(transaction, {
        organizationId: fixture.organizationId,
        runId: first.id,
        taskId: task.id,
        applicationId: scope.application_id,
        repositoryId: scope.repository_id,
        conversationId: scope.conversation_id,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        runVersion: first.version + 1,
      }, "failed");
    });
    const second = await moveInto(fixture, repo, task.id);
    assertEquals(second.id === first.id, false);
    assertEquals(await runCount(fixture, task.id), 2);
    const visits = await visitsOf(fixture, task.id);
    assertEquals(visits[visits.length - 1].run_id, second.id);
  }));

test("two simultaneous moves into the column start one run", () =>
  withFixture(async (fixture) => {
    const repo = await repository(fixture);
    const task = await createPresetTask(fixture, fixture, repo);
    const outcomes = await Promise.allSettled([
      moveInto(fixture, repo, task.id),
      moveInto(fixture, repo, task.id),
    ]);
    const started = outcomes.flatMap((outcome) =>
      outcome.status === "fulfilled" ? [outcome.value] : []
    );
    assertEquals(started.length, 1);
    assertEquals(await runCount(fixture, task.id), 1);
    const visits = await visitsOf(fixture, task.id);
    assertEquals(visits.length, 1);
    assertEquals(visits[0].run_id, started[0].id);
  }));
