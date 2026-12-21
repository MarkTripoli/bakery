import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { startPointForRerun } from "../../apps/server/src/modules/delivery/continued-pull-request.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  admitPresetRun,
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";

const PUSHED_HEAD = "a".repeat(40);

test("a rerun starts from the branch the earlier run pushed, and a fresh one from the base", () =>
  withWorkerFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "rerun");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await createPresetTask(fixture, fixture, repository);
    const run = await expectJson<{ id: string; workflowVersionId: string }>(
      await startPresetRun(fixture, fixture, task, repository),
      201,
    );
    await admitPresetRun(fixture.pgDatabase, fixture, run);
    const firstSnapshot = (await fixture.pgDatabase.query<{
      snapshot: Record<string, unknown>;
    }>(
      `select snapshot from bakery.workflow_runs where id = $1`,
      [run.id],
    )).rows[0]!.snapshot;
    assertEquals(firstSnapshot.startsFromBase, { reason: "no_earlier_run" });
    const read = await expectJson<{ startPoint?: string }>(
      await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}`),
      200,
    );
    assertEquals(read.startPoint, "no_earlier_run");
    const startPoint = (startFresh: boolean) =>
      withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          startPointForRerun(transaction, fixture.organizationId, {
            id: task.id,
            repository_id: repository.repositoryId,
          }, startFresh),
      );
    assertEquals(await startPoint(false), {
      startsFromBase: { reason: "earlier_run_pushed_no_branch" },
    });
    const pushed = await fixture.pgDatabase.query(
      `update bakery.run_steps
          set status = 'completed',
              output = jsonb_build_object(
                'repositoryId', $2::text,
                'branch', 'bakery/run-earlier',
                'headSha', $3::text)
        where id = (select id from bakery.run_steps
                     where run_id = $1 order by position limit 1)`,
      [run.id, repository.repositoryId, PUSHED_HEAD],
    );
    assertEquals(pushed.rowCount, 1);
    assertEquals(await startPoint(false), {
      continuesBranch: {
        repositoryId: repository.repositoryId,
        branch: "bakery/run-earlier",
        headSha: PUSHED_HEAD,
      },
    });
    assertEquals(await startPoint(true), {
      startsFromBase: { reason: "start_fresh" },
    });
  }, { env: presetBudgetEnv }));
