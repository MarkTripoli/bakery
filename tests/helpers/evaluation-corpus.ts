/**
 * Shared setup for the evaluation corpus journeys (#41): a worker fixture, a
 * case with a recorded output, a dataset, two scorers, and the calls that
 * run and read a batch over the real routes.
 */

import { assertEquals } from "@std/assert";
import { seedEligibleJob } from "./worker-execution.ts";
import { enforceSpendLimits } from "./spend-limits.ts";
import type { withWorkerFixture } from "./worker-execution/scenarios.ts";
import type { OrganizationBlobStore } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { scoreEvaluationBatch } from "../../apps/server/src/modules/evaluations/scoring-workflow.ts";

export type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];
export type Json = Record<string, unknown>;

export function call(
  fixture: Fixture,
  method: string,
  path: string,
  options: { body?: unknown; ifMatch?: number; organizationId?: string } = {},
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(fixture.config.publicBaseUrl + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": options.organizationId ??
          fixture.organizationId,
        Cookie: fixture.adminCookie,
        ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
        ...(options.ifMatch === undefined
          ? {}
          : { "If-Match": '"' + options.ifMatch + '"' }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    }),
  ));
}

export async function ok(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  assertEquals(response.status, status, text);
  return JSON.parse(text) as Json;
}

/** A repository, an input artifact version, two cases, a dataset, two scorers. */
export async function world(fixture: Fixture) {
  const db = fixture.pgDatabase;
  await enforceSpendLimits(db, fixture.organizationId);
  const job = await seedEligibleJob(
    db,
    fixture.organizationId,
    fixture.principalId,
  );
  const repositoryId = crypto.randomUUID();
  await db.query(
    `insert into bakery.repositories (id, organization_id, application_id,
       integration_connection_id, provider_repo_id, owner, name, default_branch)
     values ($1, $2, $3, $4, 'eval-44', 'acme', 'evals', 'main')`,
    [
      repositoryId,
      fixture.organizationId,
      job.applicationId,
      crypto.randomUUID(),
    ],
  );
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await db.query(
    "insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name) values ($1,$2,$3,'document','input')",
    [artifactId, fixture.organizationId, job.taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions (id,organization_id,artifact_id,task_id,
       author_id,revision,content,sha256,size_bytes,media_type,retention_class)
     values ($1,$2,$3,$4,$5,1,$6,$7,2,'text/plain','evidence')`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      job.taskId,
      fixture.principalId,
      new TextEncoder().encode("hi"),
      "8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4",
    ],
  );
  const cases = [];
  for (const name of ["first", "second"]) {
    cases.push(
      await ok(
        await call(fixture, "POST", "/v1/evaluation-cases", {
          body: {
            repositoryId,
            name,
            inputArtifactVersionId: versionId,
            expected: { ok: true },
          },
        }),
        201,
      ),
    );
  }
  const scorer = async (
    slug: string,
    revision = 1,
    evaluatorType = "deterministic",
  ) =>
    await ok(
      await call(fixture, "POST", "/v1/evaluation-definitions", {
        body: {
          slug,
          revision,
          evaluatorType,
          config: evaluatorType === "model"
            ? await modelScorerConfig(fixture)
            : { check: slug },
        },
      }),
      201,
    );
  const schema = await scorer("schema");
  const rubric = await scorer("rubric", 1, "model");
  const dataset = await ok(
    await call(fixture, "POST", "/v1/evaluation-datasets", {
      body: { name: "smoke", caseIds: cases.map((c) => c.id) },
    }),
    201,
  );
  return { cases, schema, rubric, dataset, scorer, versionId };
}

export const MODEL_SCORER_CONFIG = Object.freeze({
  harness: "claude_code",
  model: "claude-sonnet-5-5",
  rubric: "Score 1 when the output answers the case input, else 0.",
  passThreshold: 0.5,
});

export const SCORER_BILLING = Object.freeze({
  provider: "anthropic",
  billingAccountId: "scorer-test-account",
  model: MODEL_SCORER_CONFIG.model,
  billingRoute: "api",
  maxTokens: 4096,
  maxUsdReservation: 0.1,
  pricingMetadataSnapshot: "scorer-test-price-v1",
});

type AgentSeedFixture = Readonly<{
  pgDatabase: Readonly<{
    query: (sql: string, params: unknown[]) => Promise<unknown>;
  }>;
  organizationId: string;
  principalId: string;
}>;

export async function billedScorerAgent(
  fixture: AgentSeedFixture,
  harness: string = MODEL_SCORER_CONFIG.harness,
  model: string = MODEL_SCORER_CONFIG.model,
): Promise<string> {
  const agentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.agent_definitions (
       id, organization_id, slug, name, description, enabled
     ) values ($1, $2, $3, 'Scorer agent', '', true)`,
    [agentId, fixture.organizationId, `scorer-agent-${agentId}`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.agent_versions (
       id, organization_id, agent_id, revision, config, digest, created_by
     ) values ($1, $2, $3, 1, $4::jsonb, $5, $6)`,
    [
      versionId,
      fixture.organizationId,
      agentId,
      JSON.stringify({
        harness,
        billing: { ...SCORER_BILLING, model },
      }),
      "a".repeat(64),
      fixture.principalId,
    ],
  );
  return versionId;
}

export async function modelScorerConfig(fixture: AgentSeedFixture) {
  return {
    ...MODEL_SCORER_CONFIG,
    agentVersionId: await billedScorerAgent(fixture),
  };
}

export async function results(
  fixture: Fixture,
  batchId: unknown,
  state?: string,
) {
  const page = await ok(
    await call(
      fixture,
      "GET",
      "/v1/evaluation-batches/" + batchId + "/results" +
        (state ? "?state=" + state : ""),
    ),
  );
  return page.items as Json[];
}

/** A scorer revision with its own config (a deterministic check is {kind, config}). */
export async function definition(
  fixture: Fixture,
  slug: string,
  evaluatorType: string,
  config: unknown,
) {
  return await ok(
    await call(fixture, "POST", "/v1/evaluation-definitions", {
      body: { slug, revision: 1, evaluatorType, config },
    }),
    201,
  );
}

export async function scoreInBackground(
  fixture: Fixture,
  batchId: unknown,
  blobStore?: OrganizationBlobStore,
) {
  return await scoreEvaluationBatch(fixture.pgDatabase, {
    organizationId: fixture.organizationId,
    batchId: String(batchId),
  }, blobStore);
}

export async function runBatch(
  fixture: Fixture,
  batchId: unknown,
  blobStore?: OrganizationBlobStore,
) {
  await ok(
    await call(fixture, "POST", "/v1/evaluation-batches/" + batchId + "/run", {
      body: {},
    }),
  );
  await scoreInBackground(fixture, batchId, blobStore);
  return await ok(
    await call(fixture, "GET", "/v1/evaluation-batches/" + batchId),
  );
}

/** Each case x scorer with its verdict, in a fixed order: result ids are random, so listing order is not. */
