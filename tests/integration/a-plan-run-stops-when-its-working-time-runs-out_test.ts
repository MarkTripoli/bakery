import { assert, assertEquals } from "../helpers/assert.ts";
import { finding, fingerprintOf } from "../helpers/review-repair/fixtures.ts";
import {
  HEADS,
  loopFixtureCloseStep,
  loopTest,
  type LoopWorld,
  shareLoopFixture,
  withReviewedRun,
} from "../helpers/review-repair/loop-world.ts";

shareLoopFixture();

const DAY_MS = 86_400_000;
const PLAN = {
  repairs: 2,
  verification: true,
  limits: { wallClock: "4d" },
} as const;

async function accept(
  turn: { post(result: unknown): Promise<Response> },
  report: unknown,
) {
  const response = await turn.post(report);
  assertEquals(response.status, 200, await response.clone().text());
}

async function startedDaysAgo(world: LoopWorld, days: number) {
  await world.fixture.pgDatabase.query(
    `update bakery.workflow_runs
        set started_at = now() - make_interval(secs => $3),
            created_at = now() - make_interval(secs => $3)
      where organization_id = $1 and id = $2`,
    [world.fixture.organizationId, world.runId, (days * DAY_MS) / 1000],
  );
}

async function waitedDays(world: LoopWorld, from: number, to: number) {
  await world.fixture.pgDatabase.query(
    `insert into bakery.run_waits
       (organization_id, run_id, step_key, kind, started_at, ended_at)
     values ($1, $2, 'plan_signoff', 'human.approval',
             now() - make_interval(secs => $3),
             now() - make_interval(secs => $4))`,
    [
      world.fixture.organizationId,
      world.runId,
      (from * DAY_MS) / 1000,
      (to * DAY_MS) / 1000,
    ],
  );
}

async function finishedReview(world: LoopWorld) {
  const first = await world.review(0);
  await accept(first, first.report([]));
}

loopTest(
  "a plan run past its working time stops before the next step, with the limit in the reason",
  () =>
    withReviewedRun(async (world) => {
      await finishedReview(world);
      await startedDaysAgo(world, 5);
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
        outcome: "wall_clock_exhausted",
        reason:
          "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
      });
      const stops = await world.fixture.pgDatabase.query<{ reason: string }>(
        `select reason from bakery.decisions_ledger
          where organization_id = $1 and run_id = $2 and kind = 'stop'`,
        [world.fixture.organizationId, world.runId],
      );
      assertEquals(stops.rows.map(({ reason }) => reason), [
        ended.rows[0].reason,
      ]);
    }, { plan: PLAN }),
);

loopTest(
  "time spent waiting for a person does not count against the working time",
  () =>
    withReviewedRun(async (world) => {
      await finishedReview(world);
      await startedDaysAgo(world, 5);
      await waitedDays(world, 4.5, 1);
      assertEquals(await world.nextKey(), "verification");
      assertEquals(await world.runStatus(), "running");
    }, { plan: PLAN }),
);

loopTest(
  "a plan that declares four days keeps repairing past the old one day review clock",
  () =>
    withReviewedRun(async (world) => {
      const first = await world.review(0);
      await accept(
        first,
        first.report([
          finding({
            fingerprint: fingerprintOf(1),
            severity: "blocker",
            path: "src/upload.ts",
            line: 12,
          }),
        ]),
      );
      await world.fixture.pgDatabase.query(
        `update bakery.review_cycles
            set created_at = created_at - interval '26 hours'
          where organization_id = $1 and run_id = $2`,
        [world.fixture.organizationId, world.runId],
      );
      await world.repair(1, HEADS[1]);
      await world.check(1, HEADS[1], {});
      const second = await world.review(1);
      await accept(
        second,
        second.report([
          finding({
            fingerprint: fingerprintOf(2),
            severity: "blocker",
            path: "src/upload.ts",
            line: 12,
          }),
        ]),
      );
      const decisions = await world.decisions();
      const latest = decisions[decisions.length - 1];
      assert(latest, "the second review recorded a decision");
      assertEquals([latest.decision, latest.reason], [
        "repair",
        "repair_selected",
      ]);
    }, { plan: PLAN }),
);

loopFixtureCloseStep("plan working time cases");
