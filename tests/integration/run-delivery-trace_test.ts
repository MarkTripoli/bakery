import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { DeliveryImplementedAction } from "../../packages/contracts/src/implemented-actions.ts";
import { defaultTicketSourcePolicy } from "../../packages/contracts/src/ticket-admission.ts";
import {
  createDeliveryActionRegistry,
  createDeliveryHandlers,
} from "../../apps/server/src/modules/delivery/index.ts";
import {
  mergePullRequest,
  reconcileMergeAttempts,
} from "../../apps/server/src/modules/delivery/merge-dispatch.ts";
import { readRunDelivery } from "../../apps/server/src/modules/delivery/run-delivery.ts";
import type {
  GitHubAppClient,
  GitHubPullRequest,
} from "../../apps/server/src/modules/integrations/github-app.ts";
import { apiCall } from "../helpers/fixed-coding-preset.ts";
import { insertCheckRun } from "../helpers/deterministic-checks/run-fixture.ts";
import { openChecksFixture } from "../helpers/deterministic-checks/checks-fixture.ts";
import {
  mergeDispatchStub,
  registrationStub,
} from "../helpers/merge-dispatch-stub.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import { fakeRepositories } from "../helpers/fake-github-app.ts";
import { finding, fingerprintOf } from "../helpers/review-repair/fixtures.ts";
import { expectJson } from "../helpers/fixed-coding-preset.ts";
import { heartbeatRequest } from "../helpers/worker-execution/scenarios.ts";
import {
  insertReviewCycle,
  seedReviewRun,
} from "../helpers/review-repair/run-fixture.ts";
import {
  HEADS,
  loopFixtureCloseStep,
  loopTest,
  type LoopWorld,
  type ReviewTurn,
  type SeededChecks,
  shareLoopFixture,
  withReviewedRun,
} from "../helpers/review-repair/loop-world.ts";

type RunDelivery = {
  runId: string;
  issue: { id: string; key: string; url: string; state: string } | null;
  run: { id: string; taskId: string; status: string };
  candidate: {
    headSha: string;
    baseSha: string | null;
    policyDigest: string | null;
  } | null;
  checks: Array<{
    checkId: string;
    kind: string;
    mode: string;
    status: string;
    blocking: boolean;
    checkRunId: string | null;
  }>;
  review: {
    cycleId: string;
    status: string;
    findingCount: number;
    blockingFindings: number;
    accepted: boolean;
  } | null;
  repairs: { tries: number; remaining: number; exhausted: boolean };
  mergeBlocked: boolean;
  missingEvidence: string[];
  pullRequest: { id: string; url: string; providerNumber: number } | null;
  merge: { state: string; mergedSha: string | null; attemptId: string | null };
  deployment: {
    id: string;
    environment: string;
    revision: string;
    status: string;
    health: string;
    rollback: {
      available: boolean;
      failed: boolean;
      previousRevision: string | null;
    };
  } | null;
  pendingApproval: { id: string; stage: string; version: number } | null;
  allowedActions: string[];
};

const MERGED = "6".repeat(40);
const OTHER_BASE = "9".repeat(40);
const OTHER_SUBJECT = "f".repeat(64);

async function readTrace(world: LoopWorld): Promise<RunDelivery> {
  const response = await apiCall(
    world.fixture,
    world.fixture,
    "GET",
    `/v1/runs/${world.runId}/delivery`,
  );
  const text = await response.text();
  assertEquals(response.status, 200, text);
  return contractSchemas.RunDelivery.parse(JSON.parse(text)) as RunDelivery;
}

async function cleanReview(world: LoopWorld): Promise<ReviewTurn> {
  const review = await world.review(0);
  const response = await review.post(review.report([]));
  assertEquals(response.status, 200, await response.clone().text());
  return review;
}

async function seedPullRequest(
  world: LoopWorld,
  status: "open" | "merged",
): Promise<string> {
  const id = crypto.randomUUID();
  await world.fixture.pgDatabase.query(
    `insert into bakery.pull_requests (
       id, organization_id, task_id, repository_id, run_id, provider_number,
       url, head_sha, base_sha, status, merged_sha, version
     ) values ($1, $2, $3, $4, $5, 41, $6, $7, $8, $9, $10, 1)`,
    [
      id,
      world.fixture.organizationId,
      world.taskId,
      world.repository.repositoryId,
      world.runId,
      "https://github.example/acme/widgets/pull/41",
      HEADS[0],
      OTHER_BASE,
      status,
      status === "merged" ? MERGED : null,
    ],
  );
  return id;
}

async function seedMergeAttempt(
  world: LoopWorld,
  pullRequestId: string,
  state: "merged" | "unknown",
): Promise<string> {
  const result = await world.fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.pull_request_merge_attempts (
       organization_id, pull_request_id, repository_id, provider_number,
       base_branch, expected_head_sha, merge_method, state, merged_sha,
       requested_by_id, request_id, trace_id, settled_at
     ) values ($1, $2, $3, 41, 'main', $4, 'squash', $5, $6, $7, $8, $8,
       case when $5 = 'merged' then now() end)
     returning id`,
    [
      world.fixture.organizationId,
      pullRequestId,
      world.repository.repositoryId,
      HEADS[0],
      state,
      state === "merged" ? MERGED : null,
      world.fixture.principalId,
      crypto.randomUUID(),
    ],
  );
  return result.rows[0].id;
}

async function seedDeployment(
  world: LoopWorld,
  status: "healthy" | "unknown",
): Promise<string> {
  const result = await world.fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.deployments (
       organization_id, repository_id, run_id, environment, commit_sha,
       artifact_digest, status, requested_by_id, request_id, trace_id
     ) values ($1, $2, $3, 'staging', $4, $5, $6, $7, $8, $8)
     returning id`,
    [
      world.fixture.organizationId,
      world.repository.repositoryId,
      world.runId,
      MERGED,
      "e".repeat(64),
      status,
      world.fixture.principalId,
      crypto.randomUUID(),
    ],
  );
  return result.rows[0].id;
}

async function withDeliveryRun(
  work: (
    world: LoopWorld,
    seeded: SeededChecks,
  ) => Promise<void>,
  options: { plan?: { readonly repairs: number } } = {},
): Promise<void> {
  await withReviewedRun(async (world, seeded) => {
    try {
      await work(world, seeded);
    } finally {
      await world.fixture.pgDatabase.query(
        `delete from bakery.deployments where organization_id = $1 and run_id = $2`,
        [world.fixture.organizationId, world.runId],
      );
      await world.fixture.pgDatabase.query(
        `delete from bakery.pull_requests where organization_id = $1 and run_id = $2`,
        [world.fixture.organizationId, world.runId],
      );
    }
  }, options);
}

const RUN_CONTROLS = ["pause", "resume", "cancel", "interrupt"];

const blocker = (n: number) =>
  finding({
    fingerprint: fingerprintOf(n),
    severity: "blocker",
    path: "src/upload.ts",
    line: 10 + n,
  });

async function postReview(
  world: LoopWorld,
  iteration: number,
  findings: ReturnType<typeof finding>[],
): Promise<void> {
  const turn = await world.review(iteration);
  const response = await turn.post(turn.report(findings));
  assertEquals(response.status, 200, await response.clone().text());
}

async function addServiceAdmin(world: LoopWorld): Promise<string> {
  const principalId = crypto.randomUUID();
  const { pgDatabase, organizationId } = world.fixture;
  await pgDatabase.query(
    `insert into bakery.principals
       (id, provider_user_id, display_name, principal_type)
     values ($1, null, 'Delivery service', 'service')`,
    [principalId],
  );
  await pgDatabase.query(
    `insert into bakery.organization_memberships
       (id, organization_id, principal_id, role, status, joined_at,
        created_at, updated_at, version)
     values ($1, $2, $3, 'admin', 'active', now(), now(), now(), 1)`,
    [crypto.randomUUID(), organizationId, principalId],
  );
  return principalId;
}

async function removeServiceAdmin(
  world: LoopWorld,
  principalId: string,
): Promise<void> {
  await world.fixture.pgDatabase.query(
    "delete from bakery.organization_memberships where principal_id = $1",
    [principalId],
  );
  await world.fixture.pgDatabase.query(
    "delete from bakery.principals where id = $1",
    [principalId],
  );
}

async function readTraceAsService(
  world: LoopWorld,
  principalId: string,
): Promise<RunDelivery> {
  const registry = createDeliveryActionRegistry(
    world.fixture.runtimePgDatabase,
    createDeliveryHandlers(
      "run-delivery-trace-secret",
      mergeDispatchStub("run-delivery-trace"),
    ),
    registrationStub("run-delivery-trace", world.fixture.runtimePgDatabase),
  );
  const context: ActionContext = {
    request: new Request(`http://test/v1/runs/${world.runId}/delivery`, {
      headers: { "Bakery-Organization-Id": world.fixture.organizationId },
    }),
    params: { id: world.runId },
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
    signal: new AbortController().signal,
    principal: {
      principalId,
      principalType: "service",
      displayName: "Delivery service",
    },
  };
  return contractSchemas.RunDelivery.parse(
    await registry.execute(
      DeliveryImplementedAction.RunDeliveryGet,
      context,
      { id: world.runId },
    ),
  ) as RunDelivery;
}

async function insertNewerRow(
  world: LoopWorld,
  seeded: SeededChecks,
  review: ReviewTurn,
  overrides: {
    result?: string;
    reason?: string;
    exitCode?: number | null;
    baseSha?: string;
    subjectDigest?: string;
  },
): Promise<{ id: string; checkId: string }> {
  const checkId = seeded.rows[0].checkId;
  const pin = review.pins.commands.find((command) =>
    command.checkId === checkId
  )!;
  const id = await insertCheckRun(world.fixture.pgDatabase, {
    organizationId: world.fixture.organizationId,
    runId: world.runId,
    runStepId: seeded.stepId,
    checkId,
    result: overrides.result ?? "passed",
    reason: overrides.reason ?? "verified",
    exitCode: overrides.exitCode ?? 0,
    headSha: HEADS[0],
    baseSha: overrides.baseSha ?? review.pins.baseSha,
    profileDigest: review.pins.profileDigest,
    policyDigest: review.pins.policyDigest,
    subjectDigest: overrides.subjectDigest ?? pin.subjectDigest,
    checkerDigest: review.pins.checkerDigest,
    createdAt: new Date(Date.now() + 60_000),
  });
  return { id, checkId };
}

async function deleteCheckRun(world: LoopWorld, id: string): Promise<void> {
  await world.fixture.pgDatabase.query(
    "delete from bakery.check_runs where id = $1",
    [id],
  );
}

shareLoopFixture();

loopTest(
  "a full trace reads run, candidate, checks, review, pull request, merge and deployment from one call",
  () =>
    withDeliveryRun(async (world, seeded) => {
      const review = await cleanReview(world);
      const pullRequestId = await seedPullRequest(world, "open");
      const [cycle] = await world.cycles();

      const ready = await readTrace(world);
      assertEquals(ready.runId, world.runId);
      assertEquals(ready.run.id, world.runId);
      assertEquals(ready.run.taskId, world.taskId);
      assertEquals(ready.issue, null);
      assertEquals(ready.candidate, {
        headSha: HEADS[0],
        baseSha: review.pins.baseSha,
        policyDigest: review.pins.policyDigest,
      });
      assert(ready.checks.length > 0);
      assertEquals(
        new Set(ready.checks.map((check) => check.checkId)),
        new Set(seeded.rows.map((row) => row.checkId)),
      );
      assert(ready.checks.every((check) => check.status === "passed"));
      assertEquals(ready.review, {
        cycleId: cycle.id,
        status: "approved",
        findingCount: 0,
        blockingFindings: 0,
        accepted: false,
      });
      assertEquals(ready.repairs.tries, 0);
      assertEquals(ready.repairs.exhausted, false);
      assertEquals(ready.mergeBlocked, false);
      assertEquals(ready.missingEvidence, []);
      assertEquals(ready.pullRequest, {
        id: pullRequestId,
        url: "https://github.example/acme/widgets/pull/41",
        providerNumber: 41,
      });
      assertEquals(ready.merge, {
        state: "none",
        mergedSha: null,
        attemptId: null,
      });
      assertEquals(ready.deployment, null);
      assertEquals(ready.pendingApproval, null);
      assert(
        ready.allowedActions.includes("merge"),
        ready.allowedActions.join(),
      );
      assert(!ready.allowedActions.includes("deploy"));

      const attemptId = await seedMergeAttempt(world, pullRequestId, "merged");
      const merged = await readTrace(world);
      assertEquals(merged.merge, {
        state: "merged",
        mergedSha: MERGED,
        attemptId,
      });
      assert(!merged.allowedActions.includes("merge"));
      assert(merged.allowedActions.includes("deploy"));

      const deploymentId = await seedDeployment(world, "healthy");
      const deployed = await readTrace(world);
      assertEquals(deployed.deployment, {
        id: deploymentId,
        environment: "staging",
        revision: MERGED,
        status: "healthy",
        health: "healthy",
        rollback: { available: true, failed: false, previousRevision: null },
      });
      assert(deployed.allowedActions.includes("rollback"));
    }),
);

loopTest(
  "a changed base, policy or candidate shows the checks stale and offers no merge",
  () =>
    withDeliveryRun(async (world, seeded) => {
      const review = await cleanReview(world);
      await seedPullRequest(world, "open");
      assert((await readTrace(world)).allowedActions.includes("merge"));

      for (
        const changed of [{ baseSha: OTHER_BASE }, {
          subjectDigest: OTHER_SUBJECT,
        }]
      ) {
        const row = await insertNewerRow(world, seeded, review, changed);
        try {
          const trace = await readTrace(world);
          const check = trace.checks.find((entry) =>
            entry.checkId === row.checkId
          )!;
          assertEquals([check.status, check.blocking, check.checkRunId], [
            "stale",
            true,
            row.id,
          ]);
          assertEquals(trace.mergeBlocked, true);
          assertEquals(trace.missingEvidence, ["checks_blocked"]);
          assert(!trace.allowedActions.includes("merge"));
        } finally {
          await deleteCheckRun(world, row.id);
        }
      }

      await world.fixture.pgDatabase.query(
        `update bakery.run_steps
            set output = jsonb_set(output, '{headSha}', to_jsonb($3::text))
          where organization_id = $1 and run_id = $2 and step_key = 'implement'`,
        [world.fixture.organizationId, world.runId, HEADS[1]],
      );
      const moved = await readTrace(world);
      assertEquals(moved.candidate?.headSha, HEADS[1]);
      assertEquals(moved.missingEvidence, ["candidate_moved"]);
      assert(moved.checks.length > 0);
      assert(moved.checks.every((check) => check.status === "stale"));
      assertEquals(moved.review, null);
      assert(!moved.allowedActions.includes("merge"));
    }),
);

loopTest(
  "a clean review with a failed check reads blocked and offers no merge",
  () =>
    withDeliveryRun(async (world, seeded) => {
      const review = await cleanReview(world);
      await seedPullRequest(world, "open");
      const failed = await insertNewerRow(world, seeded, review, {
        result: "failed",
        reason: "exit_nonzero",
        exitCode: 1,
      });
      const trace = await readTrace(world);
      assertEquals(trace.review?.status, "approved");
      const check = trace.checks.find((entry) =>
        entry.checkId === failed.checkId
      )!;
      assertEquals([check.status, check.blocking], ["failed", true]);
      assertEquals(trace.mergeBlocked, true);
      assertEquals(trace.missingEvidence, ["checks_blocked"]);
      assert(!trace.allowedActions.includes("merge"));
    }),
);

loopTest(
  "a merge attempt whose answer was lost reads unknown even when the pull request row says merged",
  () =>
    withDeliveryRun(async (world) => {
      await cleanReview(world);
      const pullRequestId = await seedPullRequest(world, "merged");
      const attemptId = await seedMergeAttempt(world, pullRequestId, "unknown");
      const trace = await readTrace(world);
      assertEquals(trace.merge, {
        state: "unknown",
        mergedSha: null,
        attemptId,
      });
      assert(trace.allowedActions.includes("reconcile_merge"));
      assert(!trace.allowedActions.includes("merge"));
      assert(!trace.allowedActions.includes("deploy"));
    }),
);

loopTest(
  "a deployment whose answer was lost reads unknown and offers neither deploy nor rollback",
  () =>
    withDeliveryRun(async (world) => {
      await cleanReview(world);
      const pullRequestId = await seedPullRequest(world, "merged");
      await seedMergeAttempt(world, pullRequestId, "merged");
      const deploymentId = await seedDeployment(world, "unknown");
      const trace = await readTrace(world);
      assertEquals(trace.deployment?.id, deploymentId);
      assertEquals(trace.deployment?.status, "unknown");
      assertEquals(trace.deployment?.health, "unknown");
      assertEquals(trace.deployment?.rollback.available, false);
      assert(!trace.allowedActions.includes("deploy"));
      assert(!trace.allowedActions.includes("rollback"));
    }),
);

loopTest(
  "an open pull request whose merge attempt lost its answer reads unknown and offers reconcile, not merge",
  () =>
    withDeliveryRun(async (world) => {
      await cleanReview(world);
      const pullRequestId = await seedPullRequest(world, "open");
      assert((await readTrace(world)).allowedActions.includes("merge"));
      const attemptId = await seedMergeAttempt(world, pullRequestId, "unknown");
      const trace = await readTrace(world);
      assertEquals(trace.mergeBlocked, false);
      assertEquals(trace.merge, {
        state: "unknown",
        mergedSha: null,
        attemptId,
      });
      assert(trace.allowedActions.includes("reconcile_merge"));
      assert(!trace.allowedActions.includes("merge"));
    }),
);

loopTest(
  "a pending review approval is offered to a person who may decide it, never to a service caller, and is gone once answered",
  () =>
    withDeliveryRun(async (world) => {
      const { pgDatabase, organizationId } = world.fixture;
      await pgDatabase.query(
        `update bakery.tasks set approval_policy = $3::jsonb
          where organization_id = $1 and id = $2`,
        [
          organizationId,
          world.taskId,
          JSON.stringify({ plan: "automatic", review: "human_approval" }),
        ],
      );
      await cleanReview(world);
      const approval = (await pgDatabase.query<{ id: string; version: number }>(
        `select id, version from bakery.questions
          where organization_id = $1 and task_id = $2 and kind = 'approval'
            and subject_type = 'run_stage' and status = 'open'`,
        [organizationId, world.taskId],
      )).rows[0];
      assert(approval !== undefined);

      const pending = await readTrace(world);
      assertEquals(pending.pendingApproval, {
        id: approval.id,
        stage: "review",
        version: approval.version,
      });
      assert(
        pending.allowedActions.includes("decide_approval"),
        pending.allowedActions.join(),
      );

      const service = await addServiceAdmin(world);
      try {
        const asService = await readTraceAsService(world, service);
        assertEquals(asService.pendingApproval?.id, approval.id);
        assert(!asService.allowedActions.includes("decide_approval"));
      } finally {
        await removeServiceAdmin(world, service);
      }

      const decided = await apiCall(
        world.fixture,
        world.fixture,
        "POST",
        `/v1/approvals/${approval.id}/decision`,
        { body: { decision: "approve", expectedVersion: approval.version } },
      );
      assertEquals(decided.status, 200, await decided.clone().text());
      const answered = await readTrace(world);
      assertEquals(answered.pendingApproval, null);
      assert(!answered.allowedActions.includes("decide_approval"));
    }),
);

loopTest(
  "a review that requested changes offers accept_review until a person accepts it",
  () =>
    withDeliveryRun(async (world) => {
      await postReview(world, 0, [blocker(1)]);
      const [cycle] = await world.cycles();
      const blocked = await readTrace(world);
      assertEquals(blocked.review?.cycleId, cycle.id);
      assertEquals(blocked.review?.status, "changes_requested");
      assertEquals(blocked.review?.accepted, false);
      assert(
        blocked.allowedActions.includes("accept_review"),
        blocked.allowedActions.join(),
      );
      const reviewService = await addServiceAdmin(world);
      try {
        const asService = await readTraceAsService(world, reviewService);
        assertEquals(asService.review?.status, "changes_requested");
        assert(
          !asService.allowedActions.includes("accept_review"),
          asService.allowedActions.join(),
        );
      } finally {
        await removeServiceAdmin(world, reviewService);
      }

      const accepted = await apiCall(
        world.fixture,
        world.fixture,
        "POST",
        `/v1/runs/${world.runId}/reviews/${cycle.id}/accept`,
        {
          body: { reason: "The blocker flags generated code we do not ship." },
        },
      );
      assertEquals(accepted.status, 201, await accepted.clone().text());
      const after = await readTrace(world);
      assertEquals(after.review?.accepted, true);
      assert(!after.allowedActions.includes("accept_review"));
    }),
);

loopTest(
  "tries and remaining count each repair, and only repairs that ran out offer allow_more_tries",
  () =>
    withDeliveryRun(async (world) => {
      await postReview(world, 0, [blocker(1)]);
      await world.repair(1, HEADS[1]);
      await world.check(1, HEADS[1]);
      await postReview(world, 1, [blocker(2)]);
      const once = await readTrace(world);
      assertEquals(once.repairs, { tries: 1, remaining: 1, exhausted: false });
      assert(!once.allowedActions.includes("allow_more_tries"));

      await world.repair(2, HEADS[2]);
      await world.check(2, HEADS[2]);
      await postReview(world, 2, [blocker(3)]);
      assertEquals(await world.runStatus(), "failed");
      const spent = await readTrace(world);
      assertEquals(spent.repairs, { tries: 2, remaining: 0, exhausted: true });
      assert(
        spent.allowedActions.includes("allow_more_tries"),
        spent.allowedActions.join(),
      );
      const repairService = await addServiceAdmin(world);
      try {
        const asService = await readTraceAsService(world, repairService);
        assertEquals(asService.repairs.exhausted, true);
        assert(
          !asService.allowedActions.includes("allow_more_tries"),
          asService.allowedActions.join(),
        );
      } finally {
        await removeServiceAdmin(world, repairService);
      }
    }, { plan: { repairs: 2 } }),
);

loopTest(
  "the run controls offered are exactly the ones the run can take now",
  () =>
    withDeliveryRun(async (world) => {
      const turn = await world.review(0);
      const heartbeat = await heartbeatRequest(world.fixture, turn.worker, {
        activeAttemptIds: [turn.attemptId],
        adapterCapabilities: ["interrupt"],
      });
      assertEquals(heartbeat.status, 200, await heartbeat.clone().text());
      const capabilities = await expectJson<{
        actions: Array<{ action: string; canRequest: boolean }>;
      }>(
        await apiCall(
          world.fixture,
          world.fixture,
          "GET",
          `/v1/runs/${world.runId}/controls`,
        ),
        200,
      );
      const takeable = capabilities.actions.filter((entry) => entry.canRequest)
        .map((entry) => entry.action);
      assert(takeable.includes("pause"), JSON.stringify(capabilities));
      assert(takeable.length < RUN_CONTROLS.length);
      const trace = await readTrace(world);
      assertEquals(
        trace.allowedActions.filter((action) => RUN_CONTROLS.includes(action))
          .sort(),
        [...takeable].sort(),
      );
    }),
);

loopFixtureCloseStep("run delivery trace cases");

test("another organization's run and a caller without the read permission get the refusal checks.list gives", async () => {
  const checks = await openChecksFixture();
  try {
    const registry = createDeliveryActionRegistry(
      checks.fixture.appPg,
      createDeliveryHandlers(
        "run-delivery-trace-secret",
        mergeDispatchStub("run-delivery-trace"),
      ),
      registrationStub("run-delivery-trace", checks.fixture.appPg),
    );
    const call = async (
      action:
        | typeof DeliveryImplementedAction.ChecksList
        | typeof DeliveryImplementedAction.RunDeliveryGet,
      organizationId: string,
      runId: string,
      principalId: string,
    ): Promise<unknown> => {
      const context: ActionContext = {
        request: new Request(`http://test/v1/runs/${runId}/delivery`, {
          headers: { "Bakery-Organization-Id": organizationId },
        }),
        params: { id: runId },
        requestId: crypto.randomUUID(),
        traceId: crypto.randomUUID(),
        signal: new AbortController().signal,
        principal: {
          principalId,
          principalType: "service",
          displayName: "Delivery reader",
        },
      };
      try {
        return await registry.execute(
          action,
          context,
          action === DeliveryImplementedAction.RunDeliveryGet
            ? { id: runId }
            : {},
        );
      } catch (error) {
        if (error instanceof StandardError) return error.code;
        throw error;
      }
    };
    const own = await seedReviewRun(checks.owner, checks.scope());
    const foreignOwner = await checks.addPrincipal(
      checks.otherOrganizationId,
      "admin",
    );
    const foreign = await seedReviewRun(checks.owner, {
      organizationId: checks.otherOrganizationId,
      principalId: foreignOwner,
    });

    const read = await call(
      DeliveryImplementedAction.RunDeliveryGet,
      checks.fixture.organizationId,
      own.runId,
      checks.principalId,
    ) as RunDelivery;
    assertEquals(read.runId, own.runId);
    assertEquals(read.missingEvidence, ["no_decision"]);
    assertEquals(read.merge.state, "none");

    assertEquals(
      await call(
        DeliveryImplementedAction.RunDeliveryGet,
        checks.fixture.organizationId,
        foreign.runId,
        checks.principalId,
      ),
      "RESOURCE_NOT_FOUND",
    );
    assertEquals(
      await call(
        DeliveryImplementedAction.ChecksList,
        checks.fixture.organizationId,
        foreign.runId,
        checks.principalId,
      ),
      "RESOURCE_NOT_FOUND",
    );

    const guest = await checks.addPrincipal(
      checks.fixture.organizationId,
      "guest",
    );
    const outsider = await checks.addPrincipal(
      checks.fixture.organizationId,
      null,
    );
    for (const principalId of [guest, outsider]) {
      const refused = await call(
        DeliveryImplementedAction.RunDeliveryGet,
        checks.fixture.organizationId,
        own.runId,
        principalId,
      );
      assertEquals(typeof refused, "string");
      assertEquals(
        refused,
        await call(
          DeliveryImplementedAction.ChecksList,
          checks.fixture.organizationId,
          own.runId,
          principalId,
        ),
      );
    }
  } finally {
    await checks.close();
  }
});

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const BASE = "2222222222222222222222222222222222222222";
const POLICY = "c".repeat(64);

function githubAnswering(pullRequest: Partial<GitHubPullRequest>) {
  const merges: string[] = [];
  const client = {
    readPullRequest: () =>
      Promise.resolve({
        number: 12,
        state: "open" as const,
        merged: false,
        headSha: HEAD,
        baseSha: BASE,
        mergedSha: null,
        updatedAt: "2026-10-01T00:00:00Z",
        url: "https://github.com/acme/widgets/pull/12",
        openedAt: null,
        closedAt: null,
        mergedAt: null,
        additions: null,
        deletions: null,
        changedFiles: null,
        ...pullRequest,
      }),
    listCheckRuns: () =>
      Promise.resolve({
        checkRuns: [{
          id: 1,
          name: "ci",
          headSha: HEAD,
          status: "completed",
          conclusion: "success",
          startedAt: null,
          completedAt: null,
          appId: null,
          appSlug: null,
        }],
        hasNext: false,
        totalCount: 1,
      }),
    mergePullRequest: (request: { headSha: string }) => {
      merges.push(request.headSha);
      return Promise.resolve({ kind: "unknown" as const });
    },
  } as unknown as GitHubAppClient;
  return { client, merges };
}

test("an unknown merge reads unknown until mergeAttempts.reconcile settles it, and a linked issue reads with the run", async () => {
  const f = await openGitHubAppFixture();
  const cleanup: Array<() => Promise<unknown>> = [];
  try {
    const { connectionId, selected } = await enabledConnection(f, {
      repositories: fakeRepositories(1, ["admin"]),
      selected: 1,
    });
    const resource = selected[0];
    const organizationId = f.organizationId;
    const principalId = (await f.pgDatabase.query<{ id: string }>(
      `select principal_id as id from bakery.organization_memberships
        where organization_id = $1 and role = 'admin'
        order by created_at, id limit 1`,
      [organizationId],
    )).rows[0]!.id;
    const run = await seedReviewRun(f.pgDatabase, {
      organizationId,
      principalId,
    });
    const applicationId = (await f.pgDatabase.query<{ id: string }>(
      "select application_id as id from bakery.tasks where id = $1",
      [run.taskId],
    )).rows[0]!.id;
    const repositoryId = crypto.randomUUID();
    const [owner, name] = resource.display_name.split("/");
    await f.pgDatabase.query(
      `insert into bakery.repositories (
         id, organization_id, application_id, integration_connection_id,
         provider_repo_id, owner, name, default_branch, version
       ) values ($1, $2, $3, $4, $5, $6, $7, 'main', 1)`,
      [
        repositoryId,
        organizationId,
        applicationId,
        connectionId,
        resource.external_id,
        owner,
        name,
      ],
    );
    const pullRequestId = crypto.randomUUID();
    await f.pgDatabase.query(
      `insert into bakery.pull_requests (
         id, organization_id, task_id, repository_id, run_id, provider_number,
         url, head_sha, base_sha, status, version
       ) values ($1, $2, $3, $4, $5, 12, $6, $7, $8, 'open', 1)`,
      [
        pullRequestId,
        organizationId,
        run.taskId,
        repositoryId,
        run.runId,
        `https://github.com/${resource.display_name}/pull/12`,
        HEAD,
        BASE,
      ],
    );
    const reviewCycleId = await insertReviewCycle(f.pgDatabase, {
      organizationId,
      runId: run.runId,
      runStepId: run.reviewStepId,
      reviewerSessionId: run.reviewerSessionId,
      implementerSessionId: run.implementerSessionId,
      headSha: HEAD,
      baseSha: BASE,
      policyDigest: POLICY,
    });
    cleanup.push(() =>
      f.pgDatabase.query("delete from bakery.review_cycles where id = $1", [
        reviewCycleId,
      ])
    );
    const checkRunId = await insertCheckRun(f.pgDatabase, {
      organizationId,
      runId: run.runId,
      headSha: HEAD,
      baseSha: BASE,
      policyDigest: POLICY,
      result: "passed",
    });
    cleanup.push(() =>
      f.pgDatabase.query("delete from bakery.check_runs where id = $1", [
        checkRunId,
      ])
    );
    const sourceId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    await f.pgDatabase.query(
      `insert into bakery.ticket_sources (
         id, organization_id, provider, integration_connection_id,
         integration_resource_id, application_id, repository_id,
         external_container_id, enabled, policy
       ) values ($1, $2, 'github', $3, $4, $5, $6, $7, true, $8::jsonb)`,
      [
        sourceId,
        organizationId,
        connectionId,
        resource.id,
        applicationId,
        repositoryId,
        resource.external_id,
        JSON.stringify(defaultTicketSourcePolicy()),
      ],
    );
    cleanup.push(() =>
      f.pgDatabase.query("delete from bakery.ticket_sources where id = $1", [
        sourceId,
      ])
    );
    await f.pgDatabase.query(
      `insert into bakery.external_tickets (
         id, organization_id, ticket_source_id, external_ticket_id, key, number,
         safe_url, snapshot, requirements_digest, provider_update_marker,
         visibility, state, last_observed_at
       ) values ($1, $2, $3, '9007', $4, '7', $5, '{}'::jsonb, $6,
         '2026-11-01T00:00:00.000Z', 'private', 'open', now())`,
      [
        ticketId,
        organizationId,
        sourceId,
        `${resource.display_name}#7`,
        `https://github.com/${resource.display_name}/issues/7`,
        "d".repeat(64),
      ],
    );
    await f.pgDatabase.query(
      `insert into bakery.ticket_task_links (
         id, organization_id, external_ticket_id, task_id, role
       ) values (gen_random_uuid(), $1, $2, $3, 'primary')`,
      [organizationId, ticketId, run.taskId],
    );
    cleanup.unshift(() =>
      f.pgDatabase.query(
        "delete from bakery.ticket_task_links where organization_id = $1 and task_id = $2",
        [organizationId, run.taskId],
      )
    );

    const contextOf = (transaction: unknown, id: string): ActionContext =>
      ({
        request: new Request(`http://test/v1/runs/${id}`, {
          headers: { "Bakery-Organization-Id": organizationId },
        }),
        params: { id },
        requestId: crypto.randomUUID(),
        traceId: crypto.randomUUID(),
        signal: new AbortController().signal,
        authority: {
          organizationId,
          role: "admin",
          capabilities: [],
          subject: { principalId, principalType: "human" },
        },
        transaction,
      }) as unknown as ActionContext;
    const read = () =>
      withPgTransaction(
        f.pgDatabase,
        async (transaction) =>
          contractSchemas.RunDelivery.parse(
            await readRunDelivery(contextOf(transaction, run.runId), "secret"),
          ) as RunDelivery,
      );

    const before = await read();
    assertEquals(before.issue, {
      id: ticketId,
      key: `${resource.display_name}#7`,
      url: `https://github.com/${resource.display_name}/issues/7`,
      state: "open",
    });
    assertEquals(before.merge.state, "none");

    const lost = githubAnswering({});
    const attempt = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        mergePullRequest(
          { github: lost.client, broker: f.broker },
          contextOf(transaction, pullRequestId),
          {
            expectedHeadSha: HEAD,
            expectedBaseSha: BASE,
            runId: run.runId,
            policyDigest: POLICY,
            reviewCycleId,
            checkRunIds: [checkRunId],
            mergeMethod: "squash",
          },
        ),
    );
    assertEquals(attempt.state, "unknown");
    assertEquals(lost.merges, [HEAD]);
    const unknown = await read();
    assertEquals(unknown.merge, {
      state: "unknown",
      mergedSha: null,
      attemptId: attempt.id,
    });
    await f.pgDatabase.query(
      "update bakery.pull_requests set status = 'merged', merged_sha = $2 where id = $1",
      [pullRequestId, MERGED],
    );
    assertEquals((await read()).merge.state, "unknown");

    const settled = githubAnswering({ merged: true, mergedSha: MERGED });
    const result = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        reconcileMergeAttempts(
          { github: settled.client, broker: f.broker },
          contextOf(transaction, pullRequestId),
          { pullRequestId },
        ),
    );
    assertEquals(result, { reconciled: 1, merged: 1, refused: 0 });
    assertEquals(settled.merges, []);
    const after = await read();
    assertEquals(after.merge, {
      state: "merged",
      mergedSha: MERGED,
      attemptId: attempt.id,
    });
  } finally {
    for (const step of cleanup) await step();
    await f.finish();
  }
});
