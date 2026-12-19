import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { resolveOrganizationActor } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import {
  type RunStartBase,
  transactOn,
  waitForBaseCheck,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  createRunCommand,
  prepareRunBaseRefresh,
} from "../../apps/server/src/modules/work/run-command.ts";
import {
  createPresetTask,
  presetBudgetEnv,
  presetRunBody,
} from "../helpers/fixed-coding-preset.ts";
import {
  fundedAgents,
  openObservedRepository,
} from "../helpers/review-repair/preset-integration-cases.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";

type Pins = { observation_id: string; base_revision: string };

async function taskPins(fixture: WorkerFixture, id: string): Promise<Pins> {
  return (await fixture.pgDatabase.query<Pins>(
    "select observation_id, base_revision from bakery.tasks where id = $1",
    [id],
  )).rows[0];
}

async function runPins(fixture: WorkerFixture, id: string): Promise<Pins> {
  return (await fixture.pgDatabase.query<Pins>(
    `select observation_id, base_revision from bakery.workflow_runs
      where id = $1`,
    [id],
  )).rows[0];
}

async function latestCheck(
  fixture: WorkerFixture,
  profileId: string,
): Promise<{ id: string; base_sha: string }> {
  return (await fixture.pgDatabase.query<{ id: string; base_sha: string }>(
    `select id, base_sha from bakery.repository_profile_observations
      where profile_id = $1 order by observed_at desc, id desc limit 1`,
    [profileId],
  )).rows[0];
}

async function actingAs(
  fixture: WorkerFixture,
  taskId: string,
  transaction: PgTransactionClient,
): Promise<ActionContext> {
  const actor = await resolveOrganizationActor(
    transaction,
    fixture.principalId as never,
    fixture.organizationId as never,
  );
  return {
    request: new Request("https://internal.invalid/refreshed-base-test"),
    params: { id: taskId },
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID().replaceAll("-", ""),
    signal: new AbortController().signal,
    principal: actor.subject,
    authority: actor,
    transaction,
    commandMetadata: {
      operation: "runs.create",
      idempotencyKey: `refreshed-base-${crypto.randomUUID()}`,
      target: `/v1/tasks/${taskId}/runs`,
    },
  } as ActionContext;
}

test("a run started after main moved waits for the readiness check and records the new head as its baseSha", () =>
  withWorkerFixture(async (fixture) => {
    const bindings = await fundedAgents(fixture, "refreshed-base");
    const observed = await openObservedRepository(fixture, bindings);
    try {
      const repo = observed.repository;
      const task = await createPresetTask(fixture, fixture, repo);
      const before = await taskPins(fixture, task.id);
      assertEquals(
        before.observation_id,
        (await latestCheck(fixture, repo.profileId)).id,
      );
      const movedHead = await observed.advance();
      assert(movedHead !== before.base_revision);

      let finishing: Promise<{ profileId: string }> | undefined;
      const runStartBase: RunStartBase = async (scope, signal) => {
        await observed.startCheck();
        finishing = observed.finishCheck();
        const check = await waitForBaseCheck(
          transactOn(fixture.pgDatabase),
          scope,
          { signal, pollMs: 50 },
        );
        return { outcome: "check_started", check };
      };
      const input = contractSchemas.RunCreate.parse(presetRunBody(repo));
      const afterCommit = await withPgTransaction(
        fixture.pgDatabase,
        async (transaction) =>
          await prepareRunBaseRefresh(
            await actingAs(fixture, task.id, transaction),
            input,
            runStartBase,
          ),
      );
      assertEquals(finishing, undefined);
      assert(afterCommit !== undefined);
      assertEquals(await afterCommit(), undefined);
      assert(finishing !== undefined);
      const refreshed = await latestCheck(fixture, (await finishing).profileId);
      assertEquals(refreshed.base_sha, movedHead);

      const run = await withPgTransaction(
        fixture.pgDatabase,
        async (transaction) =>
          await createRunCommand(
            await actingAs(fixture, task.id, transaction),
            input,
          ),
      );
      assertEquals(run.baseSha, movedHead);
      assertEquals(await runPins(fixture, run.id), {
        observation_id: refreshed.id,
        base_revision: movedHead,
      });
    } finally {
      await observed.close();
    }
  }, { env: presetBudgetEnv }));
