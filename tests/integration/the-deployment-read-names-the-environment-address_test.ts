import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { createDeliveryHandlers } from "../../apps/server/src/modules/delivery/handlers.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { createDeployment } from "../../apps/server/src/modules/delivery/deployments.ts";
import { seedFundedModelJob } from "../helpers/funded-model-job.ts";
import { mergeDispatchStub } from "../helpers/merge-dispatch-stub.ts";
import { insertMergedPullRequest } from "../helpers/merged-pull-request.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const SECRET = "deployment-address-cursor-secret";
const SHA = (n: number) => n.toString(16).padStart(40, "0");
const DIGEST = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
const STAGING = "https://staging.example.test";

type DeploymentPage = Readonly<{
  items: readonly Readonly<{ id: string; address: string | null }>[];
}>;

function isDeploymentPage(value: unknown): value is DeploymentPage {
  if (value === null || typeof value !== "object" || !("items" in value)) {
    return false;
  }
  const { items } = value;
  return Array.isArray(items) &&
    items.every((item) =>
      item !== null && typeof item === "object" && "id" in item &&
      typeof item.id === "string"
    );
}

function contextFor(
  organizationId: string,
  principalId: string,
  transaction: unknown,
): ActionContext {
  return {
    transaction,
    authority: {
      organizationId,
      subject: {
        principalId,
        principalType: "human",
        displayName: "Address regression",
      },
      role: "developer",
      capabilities: [],
    },
    params: {},
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  } as unknown as ActionContext;
}

test("deployment reads and writes name the environment's address, or null when none is configured", () =>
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
      providerNumber: 1,
      headSha: SHA(1001),
      baseSha: SHA(1),
      mergedSha: SHA(1000),
      requestedById: principal,
    });
    try {
      const created = await withPgTransaction(
        database,
        (transaction) =>
          createDeployment(transaction, organizationId, principal, {
            requestId: `request-${crypto.randomUUID()}`,
            traceId: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            create: {
              repositoryId,
              runId: job.runId,
              environment: "staging",
              commitSha: SHA(1000),
              artifactDigest: DIGEST(1000),
              mergeAttemptId: merged.mergeAttemptId,
            },
          }),
      );

      const page = async (
        environmentAddress: (environment: string) => string | null,
      ) => {
        const handlers = createDeliveryHandlers(
          SECRET,
          mergeDispatchStub("deployment address test"),
          environmentAddress,
        );
        const parsed = contractSchemas["Page<Deployment>"].parse(
          await withPgTransaction(
            database,
            (transaction) =>
              handlers.deploymentsList(
                contextFor(organizationId, principal, transaction),
                { runId: job.runId },
              ),
          ),
        );
        assert(isDeploymentPage(parsed));
        return parsed;
      };

      const configured = await page((environment) =>
        environment === "staging" ? STAGING : null
      );
      assertEquals(configured.items.map((item) => item.id), [created.id]);
      assertEquals(configured.items[0]?.address, STAGING);

      const unconfigured = await page(() => null);
      assertEquals(unconfigured.items[0]?.address, null);

      await database.query(
        `update bakery.deployments set status = 'healthy'
          where organization_id = $1 and id = $2`,
        [organizationId, created.id],
      );
      const configuredHandlers = createDeliveryHandlers(
        SECRET,
        mergeDispatchStub("deployment address test"),
        () => STAGING,
      );
      const createdWithAddress = contractSchemas.Deployment.parse(
        await withPgTransaction(
          database,
          (transaction) =>
            configuredHandlers.deploymentsCreate(
              contextFor(organizationId, principal, transaction),
              {
                repositoryId,
                runId: job.runId,
                environment: "staging",
                commitSha: SHA(1000),
                artifactDigest: DIGEST(1000),
                mergeAttemptId: merged.mergeAttemptId,
              },
            ),
        ),
      );
      assertEquals(createdWithAddress.address, STAGING);

      await database.query(
        `update bakery.deployments set status = 'healthy'
          where organization_id = $1 and id = $2`,
        [organizationId, createdWithAddress.id],
      );
      const noAddressHandlers = createDeliveryHandlers(
        SECRET,
        mergeDispatchStub("deployment address test"),
        () => null,
      );
      const rolledBackWithoutAddress = contractSchemas.Deployment.parse(
        await withPgTransaction(
          database,
          (transaction) =>
            noAddressHandlers.deploymentsRollback(
              {
                ...contextFor(organizationId, principal, transaction),
                params: { id: createdWithAddress.id },
              },
              { reason: "Address regression" },
            ),
        ),
      );
      assertEquals(rolledBackWithoutAddress.address, null);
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
