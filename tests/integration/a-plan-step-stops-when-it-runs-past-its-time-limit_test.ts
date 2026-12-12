import { assertEquals } from "../helpers/assert.ts";
import {
  loopFixtureCloseStep,
  loopTest,
  type LoopWorld,
  shareLoopFixture,
  withReviewedRun,
} from "../helpers/review-repair/loop-world.ts";

shareLoopFixture();

const MINUTE_S = 60;
const PLAN = { repairs: 2, verification: true } as const;

async function attemptRanFor(
  world: LoopWorld,
  attemptId: string,
  minutes: number,
) {
  await world.fixture.pgDatabase.query(
    `update bakery.job_attempts
        set started_at = now() - make_interval(secs => $3)
      where organization_id = $1 and id = $2`,
    [world.fixture.organizationId, attemptId, minutes * MINUTE_S],
  );
}

async function personHeldItFor(
  world: LoopWorld,
  fromMinutesAgo: number,
  toMinutesAgo: number,
) {
  await world.fixture.pgDatabase.query(
    `insert into bakery.run_waits
       (organization_id, run_id, step_key, kind, started_at, ended_at)
     values ($1, $2, 'plan_signoff', 'human.approval',
             now() - make_interval(secs => $3),
             now() - make_interval(secs => $4))`,
    [
      world.fixture.organizationId,
      world.runId,
      fromMinutesAgo * MINUTE_S,
      toMinutesAgo * MINUTE_S,
    ],
  );
}

loopTest(
  "a step that runs past its time limit stops the run and tells its worker to cancel",
  () =>
    withReviewedRun(async (world) => {
      const turn = await world.review(0);
      await attemptRanFor(world, turn.attemptId, 120);
      assertEquals(await world.nextKey(), undefined);
      assertEquals(await world.runStatus(), "canceled");
      const ended = await world.fixture.pgDatabase.query<
        { outcome: string; reason: string }
      >(
        `select outcome, outcome_reason as reason from bakery.workflow_runs
          where organization_id = $1 and id = $2`,
        [world.fixture.organizationId, world.runId],
      );
      assertEquals(ended.rows[0], {
        outcome: "step_time_exhausted",
        reason:
          "A step ran past its time limit. Review had 30 minutes, so Bakery stopped the run. Read the step, then start a new run.",
      });
      const commands = await world.fixture.pgDatabase.query<
        { command_type: string }
      >(
        `select command_type from bakery.worker_commands
          where organization_id = $1 and attempt_id = $2`,
        [world.fixture.organizationId, turn.attemptId],
      );
      assertEquals(commands.rows.map((row) => row.command_type), ["cancel"]);
    }, { plan: PLAN }),
);

loopTest(
  "a step inside its time limit keeps running",
  () =>
    withReviewedRun(async (world) => {
      const turn = await world.review(0);
      await attemptRanFor(world, turn.attemptId, 10);
      assertEquals(await world.nextKey(), "review");
      assertEquals(await world.runStatus(), "running");
    }, { plan: PLAN }),
);

loopTest(
  "time a person kept the step waiting does not count against its limit",
  () =>
    withReviewedRun(async (world) => {
      const turn = await world.review(0);
      await attemptRanFor(world, turn.attemptId, 120);
      await personHeldItFor(world, 110, 5);
      assertEquals(await world.nextKey(), "review");
      assertEquals(await world.runStatus(), "running");
    }, { plan: PLAN }),
);

loopFixtureCloseStep("a step that ran past its time limit");
