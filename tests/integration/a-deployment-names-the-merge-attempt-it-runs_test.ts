import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  createDeployment,
  type DeploymentCreateInput,
  listDeployments,
} from "../../apps/server/src/modules/delivery/deployments.ts";
import { seedFundedModelJob } from "../helpers/funded-model-job.ts";
import {
  insertMergeAttempt,
  insertMergedPullRequest,
} from "../helpers/merged-pull-request.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const TRACE = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const SECRET = "deployment-merge-attempt-cursor-secret";
const SHA = (n: number) => n.toString(16).padStart(40, "0");
const DIGEST = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;

async function refusal(
  promise: Promise<unknown>,
): Promise<[string, string | undefined]> {
  const error = await promise.then(() => undefined, (caught) => caught);
  assert(error instanceof StandardError, "expected a StandardError");
  return [
    error.code,
    (error.params as { reason?: string } | undefined)?.reason,
  ];
}

test("deployments.create requires a merge attempt in its contract (#57)", () => {
  const input = {
    repositoryId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    environment: "staging",
    commitSha: SHA(1),
    artifactDigest: "1".padStart(64, "0"),
  };
  assertEquals(
    contractSchemas.DeploymentCreate.safeParse(input).success,
    false,
    "a deployment that names no merge attempt is refused",
  );
  assertEquals(
    contractSchemas.DeploymentCreate.safeParse({
      ...input,
      mergeAttemptId: crypto.randomUUID(),
    }).success,
    true,
  );
});

test("a deployment runs only the SHA its named merge attempt confirmed, and names that attempt (#57)", () =>
  withWorkerFixture(async (fixture) => {
    const database = fixture.pgDatabase;
    const organizationId = fixture.organizationId;
    const principal = fixture.principalId;
    const job = await seedFundedModelJob(database, organizationId, principal);
    const repositoryId = (await database.query<{ id: string }>(
      `select repository_id as id from bakery.workflow_runs where id = $1`,
      [job.runId],
    )).rows[0].id;
    const merged = await insertMergedPullRequest(database, {
      organizationId,
      taskId: job.taskId,
      repositoryId,
      runId: job.runId,
      providerNumber: 571,
      headSha: SHA(1571),
      baseSha: SHA(1),
      mergedSha: SHA(571),
      requestedById: principal,
    });
    const pending = await insertMergeAttempt(database, {
      organizationId,
      pullRequestId: merged.pullRequestId,
      repositoryId,
      providerNumber: 571,
      headSha: SHA(1571),
      state: "unknown",
      mergedSha: SHA(571),
      requestedById: principal,
    });
    const refused = await insertMergeAttempt(database, {
      organizationId,
      pullRequestId: merged.pullRequestId,
      repositoryId,
      providerNumber: 571,
      headSha: SHA(1571),
      state: "refused",
      mergedSha: SHA(571),
      requestedById: principal,
    });
    const request = (
      overrides: Partial<DeploymentCreateInput> = {},
    ): DeploymentCreateInput => ({
      repositoryId,
      runId: job.runId,
      environment: "staging",
      commitSha: SHA(571),
      artifactDigest: DIGEST(571),
      mergeAttemptId: merged.mergeAttemptId,
      ...overrides,
    });
    const create = (input: DeploymentCreateInput) =>
      withPgTransaction(
        database,
        (transaction) =>
          createDeployment(transaction, organizationId, principal, {
            requestId: `request-${crypto.randomUUID()}`,
            traceId: TRACE,
            create: input,
          }),
      );

    try {
      assertEquals(
        await refusal(create(request({ mergeAttemptId: crypto.randomUUID() }))),
        ["UNPROCESSABLE", "merge_attempt_not_found"],
        "an attempt that does not exist is refused",
      );
      assertEquals(
        await refusal(create(request({ runId: crypto.randomUUID() }))),
        ["UNPROCESSABLE", "merge_attempt_not_found"],
        "an attempt for another run's pull request is not this run's",
      );
      assertEquals(
        await refusal(create(request({ mergeAttemptId: pending }))),
        ["UNPROCESSABLE", "merge_not_confirmed"],
        "an attempt whose outcome is unknown confirmed no SHA",
      );
      assertEquals(
        await refusal(create(request({ mergeAttemptId: refused }))),
        ["UNPROCESSABLE", "merge_not_confirmed"],
        "a refused attempt merged nothing",
      );
      assertEquals(
        await refusal(create(request({ commitSha: SHA(99) }))),
        ["UNPROCESSABLE", "revision_not_merged"],
        "a commit other than the confirmed SHA is refused",
      );

      const deployed = await create(request());
      assertEquals(deployed.mergeAttemptId, merged.mergeAttemptId);
      assertEquals(deployed.commitSha, SHA(571));
      assertEquals(
        contractSchemas.Deployment.parse({ ...deployed, address: null })
          .mergeAttemptId,
        merged.mergeAttemptId,
      );
      const listed = await withPgTransaction(
        database,
        (transaction) =>
          listDeployments(transaction, organizationId, principal, SECRET, {
            runId: job.runId,
          }),
      );
      assertEquals(
        listed.items.map((item) => [item.id, item.mergeAttemptId]),
        [[deployed.id, merged.mergeAttemptId]],
      );
      const audit = await database.query<
        { details: { mergeAttemptId: string } }
      >(
        `select details from bakery.audit_events
          where organization_id = $1 and resource_id = $2
            and operation = 'deployments.create'`,
        [organizationId, deployed.id],
      );
      assertEquals(
        audit.rows[0]?.details.mergeAttemptId,
        merged.mergeAttemptId,
      );

      await database.query(
        `update bakery.pull_request_merge_attempts
            set state = 'merged', merged_sha = $2, provider_status = 200,
                settled_at = now()
          where id = $1`,
        [pending, SHA(571)],
      );
      assertEquals(
        await refusal(create(request({ mergeAttemptId: pending }))),
        ["STATE_CONFLICT", "deployment_in_progress"],
        "another attempt is another request while one is in flight",
      );
      assertEquals(
        (await create(request())).id,
        deployed.id,
        "the same request answers with the deployment in flight",
      );
    } finally {
      await database.query(
        "delete from bakery.deployments where organization_id = $1 and run_id = $2",
        [organizationId, job.runId],
      );
      await database.query(
        "delete from bakery.pull_requests where organization_id = $1 and run_id = $2",
        [organizationId, job.runId],
      );
    }
  }));
