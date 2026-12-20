import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
} from "@std/assert";
import {
  evaluateDeliveryCandidate,
  REVIEW_RECORD_OPERATION,
} from "../../../apps/server/src/modules/delivery/index.ts";
import { ensureChildFolder } from "../../../apps/server/src/modules/knowledge/storage-tree.ts";
import { withPgTransaction } from "../../../apps/server/src/platform/database.ts";
import { WORKFLOW_PROJECTION_OPERATION } from "../../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  PLAN_DELIVERY_STOPPED_CODE,
  PLAN_REPAIR_FAILED_CODE,
} from "../../../apps/server/src/modules/delivery/plan-host.ts";
import { finding, fingerprintOf } from "./fixtures.ts";
import { allowMoreRepairTries } from "../../../apps/server/src/modules/delivery/repair-allowance.ts";
import { readRepairTries } from "../../../apps/server/src/modules/delivery/repair-tries.ts";
import {
  HEADS,
  loopTest,
  type LoopWorld,
  planHalt,
  withReviewedRun,
} from "./loop-world.ts";
import { apiCall, expectJson } from "../fixed-coding-preset.ts";
import { answer, claimingWorker } from "../claim-plan-step.ts";
import { UNVERIFIED_STOP_SENTENCE } from "../../../packages/contracts/src/review-evidence.ts";

// #397. The review and repair loop on a compiled plan: the same verification,
// the same evidence rows and the same decisions as a flat run, with the plan's
// own `repeat` running each repair and its recorded stop halting the run. Each
// case drives a real plan run through the production engine and the real
// worker result route, then reads back what the tables hold.

const PLAN = { repairs: 2 } as const;

const keys = (steps: Array<{ step_key: string; iteration: number }>) =>
  steps.map((step) => `${step.step_key}@${step.iteration}`);

async function accept(
  turn: { post(result: unknown): Promise<Response> },
  report: unknown,
) {
  const response = await turn.post(report);
  assertEquals(response.status, 200, await response.clone().text());
}

const blocker = (line = 12, mark = 1) =>
  finding({
    fingerprint: fingerprintOf(mark),
    severity: "blocker",
    path: "src/upload.ts",
    line,
  });

/** The delivery gate, read with the application role like a merge consumer. */
function gate(world: LoopWorld) {
  return withPgTransaction(
    world.fixture.runtimePgDatabase,
    (transaction) =>
      evaluateDeliveryCandidate(transaction, {
        organizationId: world.fixture.organizationId,
        runId: world.runId,
      }),
  );
}

/** What a gate-failed audit of the engine says, for the run. */
async function planFailures(world: LoopWorld): Promise<string[]> {
  const rows = await world.fixture.pgDatabase.query<{ code: string }>(
    `select details ->> 'code' as code from bakery.audit_events
      where organization_id = $1 and operation = 'workflow.plan_failed'
        and resource_id = $2 order by created_at, id`,
    [world.fixture.organizationId, world.runId],
  );
  return rows.rows.map(({ code }) => code);
}

/** The projection audit entries of a run, oldest first. */
async function projectionAudits(world: LoopWorld) {
  const rows = await world.fixture.pgDatabase.query<
    { details: Record<string, unknown> }
  >(
    `select details from bakery.audit_events
      where organization_id = $1 and operation = $2
        and details ->> 'runId' = $3
      order by created_at, id`,
    [world.fixture.organizationId, WORKFLOW_PROJECTION_OPERATION, world.runId],
  );
  return rows.rows.map(({ details }) => details);
}

async function reviewSteps(world: LoopWorld) {
  const listed = await expectJson<{
    items: Array<{
      stepKey: string;
      review?: {
        phaseRound?: {
          round: number;
          maxRounds: number;
          startedAt: string | null;
          passed: boolean;
        };
      };
    }>;
  }>(
    await apiCall(
      world.fixture,
      world.fixture,
      "GET",
      `/v1/runs/${world.runId}/steps?limit=100`,
    ),
    200,
  );
  return listed.items.flatMap(({ stepKey, review }) =>
    review === undefined ? [] : [{ stepKey, ...review }]
  );
}

const PROJECTED = "repair@1.candidate_evidence";

/** Drives a plan run through a blocking review, a repair and a clean second review. */
async function repairedOnce(world: LoopWorld) {
  const first = await world.review(0);
  await accept(first, first.report([blocker()]));
  await world.repair(1, HEADS[1]);
  await world.check(1, HEADS[1]);
  const second = await world.review(1);
  const report = second.report([]);
  await accept(second, report);
  return report;
}

export function registerPlanCases(): void {
  registerProjectionCases();
  registerReviewCases();
  registerPhaseCases();
  registerDisputeCases();
  registerFailedRepairCases();
  registerVerdictCases();
  registerPullRequestDescriptionCases();
  registerRulingCases();
}

function registerRulingCases(): void {
  const secondRound = async (
    world: LoopWorld,
    left?: ReturnType<typeof blocker>,
  ) => {
    const first = await world.review(0);
    await accept(first, first.report([blocker(12)]));
    await world.repair(1, HEADS[1]);
    await world.check(1, HEADS[1]);
    const second = await world.review(1);
    await accept(second, second.report(left === undefined ? [] : [left]));
  };
  const runRead = async (world: LoopWorld) =>
    await expectJson<{
      status: string;
      workflowStop?: { reason: string; fromDecision?: boolean } | null;
    }>(
      await apiCall(
        world.fixture,
        world.fixture,
        "GET",
        `/v1/runs/${world.runId}`,
      ),
      200,
    );

  loopTest(
    "a plan that stops on the review's ruling ends stopped, with the outcome and sentence of that ruling (#429)",
    () =>
      withReviewedRun(async (world) => {
        await secondRound(world, blocker(40));
        assertEquals(await world.nextKey(), "ruling.stop");
        assertEquals(await world.nextKey(), "ruling.stop");
        assertEquals((await world.admitNext()).terminal, true);
        const run = await runRead(world);
        assertEquals(run.status, "canceled");
        assertEquals(
          [run.workflowStop?.reason, run.workflowStop?.fromDecision],
          ["The same problem came back after a fix.", true],
        );
        const stored = await world.fixture.pgDatabase.query<
          { outcome: string }
        >("select outcome from bakery.workflow_runs where id = $1", [
          world.runId,
        ]);
        assertEquals(stored.rows[0].outcome, "no_progress");
        assertEquals(await planFailures(world), []);
      }, { plan: { repairs: 3, ruling: true } }),
  );

  loopTest(
    "a plan that stops on a ruling still fails when its tries run out, so more can be allowed (#429)",
    () =>
      withReviewedRun(async (world) => {
        await secondRound(world, blocker(40, 2));
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "failed");
        assertEquals(await planFailures(world), [PLAN_DELIVERY_STOPPED_CODE]);
        await withPgTransaction(
          world.fixture.pgDatabase,
          (transaction) =>
            allowMoreRepairTries(transaction, {
              organizationId: world.fixture.organizationId,
              principalId: world.fixture.principalId,
              runId: world.runId,
              tries: 1,
              requestId: "allow-ruled",
              traceId: "allow-ruled",
            }),
        );
        await world.resumeEngine();
        assertEquals(await world.nextKey(), "repair@2.repair_implement");
      }, { plan: { repairs: 1, ruling: true } }),
  );

  loopTest(
    "a reviewer that fails for good inside the fix loop fails the run with the reviewer stop, and Try again reruns that review (#2127)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker(12)]));
        await world.repair(1, HEADS[1]);
        await world.check(1, HEADS[1]);
        const second = await world.review(1);
        const response = await second.fail({
          code: "REVIEWER_UNAVAILABLE",
          retryable: false,
        });
        assertEquals(response.status, 200, await response.clone().text());
        assertEquals(
          (await world.decisions()).map((d) => [d.decision, d.reason]),
          [["repair", "repair_selected"], ["stop", "reviewer_unavailable"]],
        );
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "failed");
        assertEquals(await planFailures(world), [PLAN_DELIVERY_STOPPED_CODE]);
        assertEquals((await runRead(world)).workflowStop ?? null, null);
        assertEquals((await gate(world)).reasons, [
          "decision_stop:reviewer_unavailable",
        ]);

        const failed = (await world.steps()).find((step) =>
          step.id === second.stepId
        )!;
        assertEquals(failed.status, "failed");
        await expectJson(
          await apiCall(
            world.fixture,
            world.fixture,
            "POST",
            `/v1/runs/${world.runId}/retries`,
            { body: { fromStepId: failed.id } },
          ),
          201,
        );
        await world.resumeEngine();
        assertEquals(await world.nextKey(), failed.step_key);
      }, { plan: { repairs: 3, ruling: true } }),
  );

  loopTest(
    "a plan whose fix clears the review passes its ruling without stopping (#429)",
    () =>
      withReviewedRun(async (world) => {
        await secondRound(world);
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "completed");
        assertEquals((await runRead(world)).workflowStop, null);
      }, { plan: { repairs: 2, ruling: true } }),
  );
}

function registerVerdictCases(): void {
  for (const verdict of ["approve", "changes"] as const) {
    loopTest(
      `a verification of the built candidate that says ${verdict} ${
        verdict === "approve" ? "lets the run finish" : "stops the run"
      } (#429)`,
      () =>
        withReviewedRun(async (world) => {
          const first = await world.review(0);
          await accept(first, first.report([]));
          const claim = await claimingWorker(world.fixture);
          const asked = await world.admitNext();
          assertEquals(asked.stepKey, "verification");
          const step = await claim("agent.freeform");
          const input = step.assignment.input as {
            revision?: string;
            repositoryProfile?: { baseSha?: string };
          };
          assertEquals(input.revision, HEADS[0]);
          assert(input.repositoryProfile?.baseSha);
          const gaps = await world.fixture.pgDatabase.query<
            { gaps: unknown }
          >(
            `select dispatch -> 'verificationGaps' as gaps
               from bakery.run_steps
              where organization_id = $1 and run_id = $2
                and step_key = 'verification'`,
            [world.fixture.organizationId, world.runId],
          );
          assertEquals(gaps.rows[0]?.gaps, []);
          const outcome = await answer(
            step,
            `# Verification\n\nVerdict: ${verdict}\n`,
          );
          assert(outcome.status === "completed", JSON.stringify(outcome));
          await step.complete(outcome);
          assertEquals(await world.nextKey(), undefined);
          const listed = await expectJson<{
            items: Array<{
              decision: string;
              reason: string;
              headSha: string;
              verdictArtifactId?: string | null;
            }>;
          }>(
            await apiCall(
              world.fixture,
              world.fixture,
              "GET",
              `/v1/runs/${world.runId}/delivery-decisions`,
            ),
            200,
          );
          const latest = listed.items.at(-1)!;
          if (verdict === "approve") {
            assertEquals(await world.runStatus(), "completed");
            assertEquals(latest.decision, "proceed");
            assertEquals((await gate(world)).mergeBlocked, false);
            return;
          }
          assertEquals(await world.runStatus(), "failed");
          assertEquals(await planFailures(world), [PLAN_DELIVERY_STOPPED_CODE]);
          assertEquals(
            [latest.decision, latest.reason, latest.headSha],
            ["stop", "verifier_requested_changes", HEADS[0]],
          );
          const written = await world.fixture.pgDatabase.query<
            { artifact: string }
          >(
            `select version.artifact_id as artifact
               from bakery.artifact_versions version
               join bakery.run_steps step
                 on step.organization_id = version.organization_id
                and step.id = version.run_step_id
              where step.organization_id = $1 and step.run_id = $2
                and step.step_key = 'verification'`,
            [world.fixture.organizationId, world.runId],
          );
          assertEquals(latest.verdictArtifactId, written.rows[0].artifact);
          assertEquals((await gate(world)).reasons, [
            "decision_stop:verifier_requested_changes",
          ]);
        }, { plan: { repairs: 2, verification: true } }),
    );
  }
}

export function registerVerificationRepairCases(): void {
  const verifier = async (world: LoopWorld) => {
    const claim = await claimingWorker(world.fixture);
    return (key: string, verdict: string) => verify(world, claim, key, verdict);
  };
  const verify = async (
    world: LoopWorld,
    claim: Awaited<ReturnType<typeof claimingWorker>>,
    key: string,
    verdict: string,
  ) => {
    assertEquals((await world.admitNext()).stepKey, key);
    const step = await claim("agent.freeform");
    const outcome = await answer(
      step,
      `# Verification\n\nVerdict: ${verdict}\n`,
    );
    assert(outcome.status === "completed", JSON.stringify(outcome));
    await step.complete(outcome);
  };
  const decisions = async (world: LoopWorld) =>
    (await expectJson<{ items: Array<{ decision: string; reason: string }> }>(
      await apiCall(
        world.fixture,
        world.fixture,
        "GET",
        `/v1/runs/${world.runId}/delivery-decisions`,
      ),
      200,
    )).items.map(({ decision, reason }) => `${decision}:${reason}`);

  loopTest(
    "a verification that asks for changes enters the verification fix loop instead of stopping the run (#2111)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([]));
        const check = await verifier(world);
        await check("verification", "changes");
        assertEquals(
          await world.nextKey(),
          "verification_fix@1.verify_the_fix",
        );
        assert(
          !(await decisions(world)).includes("stop:verifier_requested_changes"),
        );
        await check("verification_fix@1.verify_the_fix", "approve");
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "completed");
        assertEquals(await planFailures(world), []);
      }, { plan: { repairs: 2, verificationRepair: true } }),
  );

  loopTest(
    "a verification still asking for changes after every fix try ends the run saying so (#2111)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([]));
        const check = await verifier(world);
        await check("verification", "changes");
        await check("verification_fix@1.verify_the_fix", "changes");
        await check("verification_fix@2.verify_the_fix", "changes");
        assertEquals(
          await world.nextKey(),
          "verification_result.stop_on_failed_verification",
        );
        assertEquals((await world.admitNext()).terminal, true);
        const run = await expectJson<
          { workflowStop?: { reason: string } | null }
        >(
          await apiCall(
            world.fixture,
            world.fixture,
            "GET",
            `/v1/runs/${world.runId}`,
          ),
          200,
        );
        assertEquals(run.workflowStop?.reason, UNVERIFIED_STOP_SENTENCE);
        assertEquals(await planFailures(world), []);
        assert(
          !(await decisions(world)).includes("stop:verifier_requested_changes"),
        );
      }, { plan: { repairs: 2, verificationRepair: true } }),
  );
}

function registerPullRequestDescriptionCases(): void {
  loopTest(
    "the pull request description step a worker claims carries the repository context it recorded (#1966)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([]));
        const claim = await claimingWorker(world.fixture);
        const asked = await world.admitNext();
        assertEquals(asked.stepKey, "pr_description");
        const step = await claim("agent.freeform");
        const input = step.assignment.input as { prompt?: string };
        const recorded = await world.fixture.pgDatabase.query<
          { context: string | null }
        >(
          `select dispatch ->> 'pullRequestDescriptionContext' as context
             from bakery.run_steps
            where organization_id = $1 and run_id = $2
              and step_key = 'pr_description'`,
          [world.fixture.organizationId, world.runId],
        );
        const context = recorded.rows[0]?.context;
        assert(context, "the dispatch recorded no context");
        assertEquals(
          input.prompt,
          `Describe the pull request.\n\n${context}`,
        );
      }, { plan: { repairs: 2, description: true } }),
  );
}

const DISPUTE = "The retry is already bounded by the caller.";

async function writtenDocument(world: LoopWorld, versionId: string) {
  const found = await world.fixture.pgDatabase.query<
    { kind: string; text: string }
  >(
    `select kind.key as kind, convert_from(version.content, 'UTF8') as text
       from bakery.artifact_versions version
       join bakery.artifacts artifact on artifact.id = version.artifact_id
       join bakery.artifact_kind_versions pinned
         on pinned.id = artifact.kind_version_id
       join bakery.artifact_kinds kind on kind.id = pinned.kind_id
      where version.organization_id = $1 and version.id = $2`,
    [world.fixture.organizationId, versionId],
  );
  return found.rows[0];
}

const documentVersion = (step: { output: unknown }) =>
  (step.output as { document: { versionId: string } }).document.versionId;

function registerFailedRepairCases(): void {
  for (
    const [what, phases, failing] of [
      ["a repair that fails", false, "repair"],
      ["a repair that fails in a phase", true, "repair"],
      ["a check that fails to run inside a repair round", false, "check"],
    ] as const
  ) {
    loopTest(
      `${what} ends the plan run failed, never completed (#429)`,
      () =>
        withReviewedRun(async (world) => {
          const first = await world.review(0);
          await accept(first, first.report([blocker()]));
          if (failing === "check") await world.repair(1, HEADS[1]);
          await world.failStep(failing, 1);
          assertEquals(await world.nextKey(), undefined);
          assertEquals(await world.runStatus(), "failed");
          assertEquals(await planFailures(world), ["delivery_repair_failed"]);
        }, { plan: { repairs: 2, phases } }),
    );
  }
  loopTest(
    "a failed repair step that Try again retired no longer ends the plan run as a failed repair",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker()]));
        await world.failStep("repair", 1);
        assertEquals(await planHalt(world), PLAN_REPAIR_FAILED_CODE);
        await world.fixture.pgDatabase.query(
          `update bakery.run_steps set iteration = -1
            where organization_id = $1 and run_id = $2
              and status in ('failed', 'timed_out')`,
          [world.fixture.organizationId, world.runId],
        );
        assertNotEquals(await planHalt(world), PLAN_REPAIR_FAILED_CODE);
      }, { plan: { repairs: 2 } }),
  );
}

type RunFolderEntry = {
  id: string;
  runFolder: string | null;
  runStepKey: string | null;
  runStepPasses?: unknown;
  runStepReview?: unknown;
};

async function assertStepFoldersReadAsTheRunPage(world: LoopWorld) {
  const read = async <T>(path: string) =>
    await expectJson<{ items: T[] }>(
      await apiCall(world.fixture, world.fixture, "GET", path),
      200,
    );
  const children = async (folderId: string) =>
    (await read<RunFolderEntry>(
      `/v1/storage/folders/${folderId}/entries?limit=100`,
    )).items;
  const root = await world.fixture.pgDatabase.query<{ id: string }>(
    `select folder.id from bakery.storage_entries folder
       join bakery.workflow_runs run
         on folder.system_key = 'task:' || run.task_id::text
      where run.organization_id = $1 and run.id = $2`,
    [world.fixture.organizationId, world.runId],
  );
  const runs = (await children(root.rows[0].id)).find((entry) =>
    entry.runFolder === "runs"
  )!;
  const steps = (await read<
    { stepKey: string; passes?: unknown; review?: unknown }
  >(`/v1/runs/${world.runId}/steps?limit=100`)).items;
  const folderUnder = async (parentId: string, segment: string) =>
    (await ensureChildFolder(world.fixture.pgDatabase, {
      organizationId: world.fixture.organizationId,
      parentId,
      segment,
    }))!;
  const runFolderId = await folderUnder(runs.id, world.runId);
  const loopKeys = steps.map((step) => step.stepKey).filter((key) =>
    key.includes("@")
  );
  assert(loopKeys.length > 0, "no step inside a loop");
  for (const key of loopKeys) {
    await folderUnder(runFolderId, key.replaceAll("/", "_"));
  }
  const looped = await children(runFolderId);
  assertEquals(looped.length, new Set(loopKeys).size);
  for (const folder of looped) {
    const step = steps.find((one) => one.stepKey === folder.runStepKey)!;
    assert(folder.runStepPasses, folder.runStepKey!);
    assertEquals(folder.runStepPasses, step.passes);
    assertEquals(folder.runStepReview, step.review);
  }
}

function registerDisputeCases(): void {
  loopTest(
    "a disputed blocker the next review still blocks on stops the run, with the review and fix report written (#429)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker()]));
        const repair = await world.repair(1, HEADS[0], undefined, [
          { fingerprint: fingerprintOf(1), evidence: DISPUTE },
        ]);
        await world.check(1, HEADS[0]);
        const second = await world.review(1);
        await accept(second, second.report([blocker()]));
        assertEquals(
          (await world.decisions()).at(-1)!.reason,
          "dispute_upheld",
        );

        const steps = await world.steps();
        const stepOf = (id: string) => steps.find((step) => step.id === id)!;
        const record = await writtenDocument(
          world,
          documentVersion(stepOf(second.stepId)),
        );
        assertEquals(record.kind, "bakery-review-record");
        assert(record.text.includes(fingerprintOf(1)), record.text);
        const report = await writtenDocument(
          world,
          documentVersion(stepOf(repair.stepId)),
        );
        assertEquals(report.kind, "bakery-repair-receipt");
        assert(
          report.text.includes(`**Disputed**\n\n${DISPUTE}`),
          report.text,
        );
        assert(report.text.includes("No new commit."), report.text);
        const named = await world.fixture.pgDatabase.query<
          { name: string; versions: number }
        >(
          `select artifact.name, count(*)::int as versions
             from bakery.artifact_versions version
             join bakery.artifacts artifact on artifact.id = version.artifact_id
            where version.organization_id = $1
              and version.metadata ->> 'source'
                in ('review.independent', 'harness.repair')
            group by artifact.id, artifact.name
            order by artifact.name`,
          [world.fixture.organizationId],
        );
        assertEquals(
          named.rows.map((row) => [row.name, row.versions]),
          [["fix_report.md", 1], ["review.md", 2]],
        );
        await assertStepFoldersReadAsTheRunPage(world);

        const listed = await expectJson<{
          items: Array<{
            reason: string;
            dispute?: {
              findingBody: string;
              reviewArtifactId: string | null;
              fixReportArtifactId: string | null;
            };
          }>;
        }>(
          await apiCall(
            world.fixture,
            world.fixture,
            "GET",
            `/v1/runs/${world.runId}/delivery-decisions`,
          ),
          200,
        );
        assertEquals(
          listed.items.map(({ dispute }) => dispute !== undefined),
          [false, true],
        );
        const dispute = listed.items[1].dispute!;
        assertEquals(dispute.findingBody, blocker().detail);
        assert(dispute.reviewArtifactId, JSON.stringify(dispute));
        assert(dispute.fixReportArtifactId, JSON.stringify(dispute));
        const run = await expectJson<{ status: string; stage?: string }>(
          await apiCall(
            world.fixture,
            world.fixture,
            "GET",
            `/v1/runs/${world.runId}`,
          ),
          200,
        );
        assertEquals(run.stage, "review");
      }, { plan: { repairs: 2, documents: true } }),
  );

  loopTest(
    "a dispute an earlier repair made no longer counts once a later repair claims the finding is fixed (#429)",
    () =>
      withReviewedRun(async (world) => {
        const reviewed = async (iteration: number, report: unknown[]) => {
          const review = await world.review(iteration);
          await accept(review, review.report(report as never));
          return (await world.decisions()).at(-1)!.reason;
        };
        await reviewed(0, [blocker()]);
        await world.repair(1, HEADS[0], undefined, [
          { fingerprint: fingerprintOf(1), evidence: DISPUTE },
        ]);
        await world.check(1, HEADS[0]);
        await reviewed(1, [blocker(20, 2)]);
        await world.repair(2, HEADS[1]);
        await world.check(2, HEADS[1]);
        await reviewed(2, [blocker()]);
        await world.repair(3, HEADS[2]);
        await world.check(3, HEADS[2]);
        assertEquals(await reviewed(3, [blocker()]), "repeated_blocker");
      }, { plan: { repairs: 4, documents: true } }),
  );

  loopTest(
    "a repair cannot dispute a finding it was not given (#429)",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker()]));
        await assertRejects(() =>
          world.repair(1, HEADS[0], undefined, [
            { fingerprint: fingerprintOf(9), evidence: DISPUTE },
          ])
        );
        assertEquals((await world.decisions()).length, 1);
      }, { plan: { repairs: 2, documents: true } }),
  );
}

function registerPhaseCases(): void {
  loopTest(
    "each phase of a plan has its own repair tries, and the candidate cannot merge while a phase is unbuilt (#429)",
    () =>
      withReviewedRun(async (world) => {
        const reasonsAfter = async (iteration: number, report: unknown[]) => {
          const review = await world.review(iteration);
          await accept(review, review.report(report as never));
          return (await world.decisions()).at(-1)!.reason;
        };
        const repairInto = async (iteration: number, head: string) => {
          await world.repair(iteration, head);
          await world.check(iteration, head);
        };
        assertEquals(await reasonsAfter(0, [blocker()]), "repair_selected");
        await repairInto(1, HEADS[1]);
        assertEquals(await reasonsAfter(1, []), "clean");
        assertEquals((await gate(world)).reasons, ["phases_remaining"]);
        const rounds = await reviewSteps(world);
        assertEquals(
          rounds.map(({ stepKey, phaseRound }) => [
            stepKey,
            phaseRound?.round,
            phaseRound?.maxRounds,
            phaseRound?.passed,
          ]),
          [
            ["each@1.review", 1, 2, false],
            ["each@1.repair@1.repair_review", 2, 2, true],
          ],
        );
        const [began, again] = rounds.map(({ phaseRound }) =>
          phaseRound?.startedAt
        );
        assert(typeof began === "string", JSON.stringify(rounds));
        assertEquals(again, began);

        await world.buildNextPhase(HEADS[2]);
        await world.check(0, HEADS[2]);
        assertEquals(await reasonsAfter(0, [blocker()]), "repair_selected");
        assertEquals(await tries(world), 0);
        await repairInto(1, HEADS[3]);
        assertEquals(
          await reasonsAfter(1, [blocker(40, 2)]),
          "repair_cycles_exhausted",
        );
        assertEquals(await tries(world), 1);
        assertEquals(await world.runStatus(), "failed");

        await withPgTransaction(
          world.fixture.pgDatabase,
          (transaction) =>
            allowMoreRepairTries(transaction, {
              organizationId: world.fixture.organizationId,
              principalId: world.fixture.principalId,
              runId: world.runId,
              tries: 1,
              requestId: "allow-phase",
              traceId: "allow-phase",
            }),
        );
        await world.resumeEngine();
        assertEquals(
          await world.nextKey(),
          "each@2.repair@2.repair_implement",
        );
        await repairInto(2, HEADS[4]);
        assertEquals(await reasonsAfter(2, []), "clean");
        assertEquals(
          (await reviewSteps(world)).filter(({ stepKey }) =>
            stepKey.startsWith("each@2.")
          ).map(({ phaseRound }) => [
            phaseRound?.round,
            phaseRound?.maxRounds,
          ]),
          [[1, 3], [2, 3], [3, 3]],
        );
      }, { plan: { repairs: 1, phases: true } }),
  );

  loopTest(
    "the repair clock of a phase starts at that phase's first review (#429)",
    () =>
      withReviewedRun(async (world) => {
        const reasonsAfter = async (iteration: number, report: unknown[]) => {
          const review = await world.review(iteration);
          await accept(review, review.report(report as never));
          return (await world.decisions()).at(-1)!.reason;
        };
        assertEquals(await reasonsAfter(0, []), "clean");
        await world.fixture.pgDatabase.query(
          `update bakery.review_cycles
              set created_at = created_at - interval '25 hours'
            where organization_id = $1 and run_id = $2`,
          [world.fixture.organizationId, world.runId],
        );
        await world.buildNextPhase(HEADS[1]);
        await world.check(0, HEADS[1]);
        assertEquals(await reasonsAfter(0, [blocker()]), "repair_selected");
        await world.repair(1, HEADS[2]);
        await world.check(1, HEADS[2]);
        await world.fixture.pgDatabase.query(
          `update bakery.review_cycles
              set created_at = created_at - interval '25 hours'
            where organization_id = $1 and run_id = $2 and ordinal = 1`,
          [world.fixture.organizationId, world.runId],
        );
        assertEquals(
          await reasonsAfter(1, [blocker(40, 2)]),
          "repair_time_exhausted",
        );
      }, { plan: { repairs: 2, phases: true } }),
  );
}

const tries = (world: LoopWorld) =>
  withPgTransaction(
    world.fixture.runtimePgDatabase,
    async (transaction) =>
      (await readRepairTries(transaction, {
        organizationId: world.fixture.organizationId,
        runId: world.runId,
      })).length,
  );

function registerProjectionCases(): void {
  loopTest(
    "the engine completes the candidate projection itself, with no job, and the repaired plan run finishes",
    () =>
      withReviewedRun(async (world) => {
        const report = await repairedOnce(world);
        // The engine completes the candidate projection itself, so the plan
        // never surfaces it as a step to admit: by the time the repair loop is
        // over the row is already there and the run is over.
        assertEquals(await world.nextKey(), undefined);
        const row = (await world.steps()).find((step) =>
          step.step_key === PROJECTED
        )!;
        assertEquals(row.status, "completed");
        // The output is exactly the input the plan resolved, which is the
        // candidate the second review judged.
        const input = await world.dispatchInput(PROJECTED);
        assertEquals(row.output, input);
        const output = row.output as Record<string, unknown>;
        assertEquals(output.headSha, HEADS[1]);
        assertEquals(output.reviewId, report.reviewId);
        assertEquals(output.blockingFindings, 0);
        assertEquals(output.checksPassed, true);
        const jobs = await world.fixture.pgDatabase.query<{ count: string }>(
          `select count(*)::text as count from bakery.jobs
            where organization_id = $1 and run_step_id = $2`,
          [world.fixture.organizationId, row.id],
        );
        assertEquals(jobs.rows[0].count, "0");
        assertEquals(await projectionAudits(world), [{
          runId: world.runId,
          stepKey: PROJECTED,
          action: "delivery.candidate_evidence",
        }]);

        // The repeat's `until` now reads the projected candidate: it holds, the
        // plan is over, the run and its task complete, and the candidate may merge.
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "completed");
        assertEquals(await world.taskStatus(), "completed");
        const evaluation = await gate(world);
        assertEquals(evaluation.reasons, []);
        assertEquals(evaluation.mergeBlocked, false);
        assertEquals(evaluation.decision?.decision, "proceed");
        assertEquals(evaluation.review?.id, report.reviewId);
      }, { plan: PLAN }),
  );

  loopTest(
    "admitting a completed projection again changes nothing and audits nothing more",
    () =>
      withReviewedRun(async (world) => {
        await repairedOnce(world);
        // The engine already completed the projection; re-admitting it is the
        // idempotent case under test.
        const before = (await world.steps()).find((step) =>
          step.step_key === PROJECTED
        )!;
        // A completed projection is the plan's last step, so the run is over by
        // the time it can be re-admitted, and the engine refuses the owner
        // rather than replaying. Nothing changed either way - which is the
        // property - and no second projection was audited.
        await assertRejects(
          () => world.admitKey(PROJECTED),
          Error,
          "WORKFLOW_ENGINE_OWNER_LOST",
        );
        const after = (await world.steps()).find((step) =>
          step.step_key === PROJECTED
        )!;
        assertEquals(after, before);
        assertEquals((await projectionAudits(world)).length, 1);
      }, { plan: PLAN }),
  );

  loopTest(
    "a candidate that is not the projection's shape is refused at admission and projects nothing",
    () =>
      withReviewedRun(async (world) => {
        // The engine admits the projection in the same flow that closes the
        // repeat iteration, so there is no window in which a candidate can be
        // malformed only for the projection: the refusal lands one step earlier,
        // on the step that would hand the bad candidate on. That is a fail-closed
        // guard, not a missing one, and nothing is projected either way.
        const first = await world.review(0);
        await accept(first, first.report([blocker()]));
        await world.repair(1, HEADS[1]);
        await world.check(1, HEADS[1]);
        // Nothing the real route accepts can leave this, so corrupt the stored check.
        await world.fixture.pgDatabase.query(
          `update bakery.run_steps
              set output = jsonb_set(output, '{checkRunIds}', '[]'::jsonb)
            where organization_id = $1 and run_id = $2
              and step_key = 'repair@1.repair_check'`,
          [world.fixture.organizationId, world.runId],
        );
        await assertRejects(
          () => world.review(1),
          Error,
          "STATE_CONFLICT",
        );
        assertEquals(
          (await world.steps()).some((step) => step.step_key === PROJECTED),
          false,
        );
        assertEquals(await projectionAudits(world), []);
      }, { plan: PLAN }),
  );
}

function registerReviewCases(): void {
  loopTest(
    "a clean review of a plan run records its cycle and decision, appends nothing, and the plan finishes",
    () =>
      withReviewedRun(async (world) => {
        // The seed admits the plan's own review step, so its row exists before
        // the case answers it: a step row is written at dispatch, not at
        // completion (06-workflows-delivery-and-acceptance.md).
        const before = keys(await world.steps());
        assertEquals(before, [
          "brief@0",
          "implement@0",
          "check@0",
          "review@0",
        ]);
        const review = await world.review(0);
        const report = review.report([]);
        await accept(review, report);

        const cycles = await world.cycles();
        assertEquals(cycles.length, 1);
        assertEquals(cycles[0].id, report.reviewId);
        assertEquals(cycles[0].ordinal, 0);
        assertEquals(cycles[0].status, "approved");
        assertEquals(cycles[0].head_sha, HEADS[0]);
        assertEquals(cycles[0].reviewer_session_id, review.sessionId);
        assertNotEquals(
          cycles[0].implementer_session_id,
          cycles[0].reviewer_session_id,
        );
        const decisions = await world.decisions();
        assertEquals(decisions.map((d) => [d.decision, d.reason]), [
          ["proceed", "clean"],
        ]);
        // The decision added no row; the review row is the plan's own.
        assertEquals(keys(await world.steps()), before);
        // The seed candidate is clean, so the repeat never runs and the plan is over.
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "completed");
        assertEquals(
          (await world.audits(REVIEW_RECORD_OPERATION, "succeeded")).length,
          1,
        );
        // The delivery gate reads the plan run's candidate like a flat run's.
        const evaluation = await gate(world);
        assertEquals(evaluation.reasons, []);
        assertEquals(evaluation.mergeBlocked, false);
        assertEquals(evaluation.decision?.decision, "proceed");
        assertEquals(evaluation.review?.id, report.reviewId);
      }, { plan: PLAN }),
  );

  loopTest(
    "a blocking review of a plan run records a repair decision and appends no step: the plan's repeat runs the repair with $delivery resolved",
    () =>
      withReviewedRun(async (world) => {
        const review = await world.review(0);
        await accept(review, review.report([blocker()]));

        const decisions = await world.decisions();
        assertEquals(decisions.map((d) => [d.decision, d.reason]), [
          ["repair", "repair_selected"],
        ]);
        assertEquals(decisions[0].blocking_fingerprints, [fingerprintOf(1)]);
        // The finalizer appended nothing: only the plan's own rows exist, and
        // every one of them is stored at iteration 0. The repair row is the
        // plan's own too - a blocking review makes `until` false, so the repeat
        // starts its next iteration and dispatches the repair itself.
        const steps = await world.steps();
        assertEquals(keys(steps), [
          "brief@0",
          "implement@0",
          "check@0",
          "review@0",
          "repair@1.repair_implement@0",
        ]);
        // The plan asks for the repair itself, over the evidence $delivery names.
        assertEquals(await world.nextKey(), "repair@1.repair_implement");
        const input = await world.dispatchInput("repair@1.repair_implement");
        assertEquals(input.revision, HEADS[0]);
        assertEquals(input.failedChecks, []);
        const findings = input.findings as Array<Record<string, unknown>>;
        assertEquals(findings.map((f) => f.fingerprint), [fingerprintOf(1)]);
        assertEquals(findings[0].blocking, true);
      }, { plan: PLAN }),
  );

  loopTest(
    "a plan run repairs, reviews the new candidate, and a clean second review proceeds",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker()]));
        await world.repair(1, HEADS[1]);
        await world.check(1, HEADS[1]);
        const second = await world.review(1);
        assertEquals(second.pins.headSha, HEADS[1]);
        await accept(second, second.report([]));

        const cycles = await world.cycles();
        assertEquals(cycles.map((c) => [c.ordinal, c.status, c.head_sha]), [
          [0, "changes_requested", HEADS[0]],
          [1, "approved", HEADS[1]],
        ]);
        assertEquals(
          (await world.decisions()).map((d) => [d.ordinal, d.decision]),
          [[0, "repair"], [1, "proceed"]],
        );
        // Every row is the plan's own; none came from the loop. The projection
        // is the engine's, completed with no job once `until` held.
        assertEquals(keys(await world.steps()), [
          "brief@0",
          "implement@0",
          "check@0",
          "review@0",
          "repair@1.repair_implement@0",
          "repair@1.repair_check@0",
          "repair@1.repair_review@0",
          "repair@1.candidate_evidence@0",
        ]);
        assertEquals(await reviewSteps(world), [
          { stepKey: "review" },
          { stepKey: "repair@1.repair_review" },
        ]);
      }, { plan: PLAN }),
  );

  loopTest(
    "a blocker that survives its repair records a stop and the engine halts the plan run with no delivery_gate row",
    () =>
      withReviewedRun(async (world) => {
        const first = await world.review(0);
        await accept(first, first.report([blocker(12)]));
        await world.repair(1, HEADS[1]);
        await world.check(1, HEADS[1]);
        const second = await world.review(1);
        await accept(second, second.report([blocker(40)]));

        const decisions = await world.decisions();
        assertEquals(decisions.map((d) => [d.decision, d.reason]), [
          ["repair", "repair_selected"],
          ["stop", "repeated_blocker"],
        ]);
        // The plan would run a third round (repeat max 3); the recorded stop ends it.
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "failed");
        assertEquals(await planFailures(world), [PLAN_DELIVERY_STOPPED_CODE]);
        assertEquals((await gate(world)).reasons, [
          "decision_stop:repeated_blocker",
        ]);
        const steps = await world.steps();
        assert(
          !steps.some((step) => step.step_key === "delivery_gate"),
          "a plan run gets no delivery_gate row",
        );
        assertEquals(steps.every((step) => step.iteration === 0), true);
      }, { plan: { repairs: 3 } }),
  );

  loopTest(
    "a review whose reviewer is the implementer's child session is refused and records nothing",
    () =>
      withReviewedRun(async (world) => {
        const review = await world.review(0);
        const implement = (await world.steps()).find((step) =>
          step.step_key === "implement"
        )!;
        const [implementer] = await world.sessionIds(implement.id);
        await world.fixture.pgDatabase.query(
          `update bakery.agent_sessions set parent_session_id = $3
            where organization_id = $1 and id = $2`,
          [world.fixture.organizationId, review.sessionId, implementer],
        );
        const response = await review.post(review.report([]));
        assertEquals(response.status, 422, await response.clone().text());
        assertEquals(await world.evidenceCounts(), {
          cycles: 0,
          findings: 0,
          decisions: 0,
        });
        const denied = await world.audits(REVIEW_RECORD_OPERATION, "denied");
        assertEquals(
          denied.map((entry) => entry.details.reason),
          ["review_not_independent"],
        );
      }, { plan: PLAN }),
  );

  loopTest(
    "a review of a head that is not the plan run's candidate is refused and records nothing",
    () =>
      withReviewedRun(async (world) => {
        const review = await world.review(0);
        const response = await review.post(
          review.report([], { headSha: HEADS[2] }),
        );
        assertEquals(response.status, 422, await response.clone().text());
        assertEquals(await world.evidenceCounts(), {
          cycles: 0,
          findings: 0,
          decisions: 0,
        });
        const denied = await world.audits(REVIEW_RECORD_OPERATION, "denied");
        assertEquals(
          denied.map((entry) => entry.details.reason),
          ["review_report_invalid"],
        );
      }, { plan: PLAN }),
  );

  loopTest(
    "a reviewer that fails for good stops a plan run: a stop decision with no cycle, and the run fails",
    () =>
      withReviewedRun(async (world) => {
        const review = await world.review(0);
        const response = await review.fail({
          code: "REVIEWER_UNAVAILABLE",
          retryable: false,
        });
        assertEquals(response.status, 200, await response.clone().text());
        const decisions = await world.decisions();
        assertEquals(decisions.map((d) => [d.decision, d.reason]), [
          ["stop", "reviewer_unavailable"],
        ]);
        assertEquals((await world.cycles()).length, 0);
        assertEquals(
          (await world.steps()).some((step) =>
            step.step_key === "delivery_gate"
          ),
          false,
        );
        assertEquals(await world.nextKey(), undefined);
        assertEquals(await world.runStatus(), "failed");
      }, { plan: PLAN }),
  );
}
