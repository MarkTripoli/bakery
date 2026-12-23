import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type PgDatabase,
  withPgTransaction,
} from "../../apps/server/src/platform/database.ts";
import {
  type Transact,
  waitForBaseCheck,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import { createClaimsRepository } from "../../packages/persistence/src/claims.ts";
import type { WorkerIdentity } from "../../packages/persistence/src/types.ts";
import { seedPresetRepository } from "../helpers/fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const ROLLED_BACK = Symbol("rolled back");

async function identityOf(
  fixture: WorkerFixture,
  workerHostId: string,
): Promise<WorkerIdentity> {
  const stored = await fixture.pgDatabase.query<{
    id: string;
    principal_id: string;
    principal_type: string;
    name: string;
    os: string;
    architecture: string;
    capabilities: unknown;
    slots: number;
    status: string;
    desired_mode: string;
    credential_hash: string;
    credential_generation: number;
    protocol_version: number;
    inventory_revision: number;
    readiness_revision: number;
    worker_session_id: string | null;
    worker_session_generation: string;
    last_heartbeat_at: Date | null;
  }>(
    `select id, principal_id, principal_type, name, os, architecture,
            capabilities, slots, status, desired_mode, credential_hash,
            credential_generation, protocol_version, inventory_revision,
            readiness_revision, worker_session_id,
            worker_session_generation::text, last_heartbeat_at
       from bakery.worker_hosts
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, workerHostId],
  );
  const row = stored.rows[0];
  return {
    tokenHash: row.credential_hash,
    host: {
      id: row.id,
      organizationId: fixture.organizationId,
      principalId: row.principal_id,
      principalType: row.principal_type,
      name: row.name,
      os: row.os,
      architecture: row.architecture,
      capabilities: row.capabilities,
      slots: row.slots,
      status: row.status,
      desiredMode: row.desired_mode,
      credentialHash: row.credential_hash,
      credentialGeneration: row.credential_generation,
      protocolVersion: row.protocol_version,
      inventoryRevision: row.inventory_revision,
      readinessRevision: row.readiness_revision,
      workerSessionId: row.worker_session_id,
      workerSessionGeneration: row.worker_session_generation,
      lastHeartbeatAt: row.last_heartbeat_at,
    },
  };
}

async function pickedJob(
  database: PgDatabase,
  identity: WorkerIdentity,
  supportedActions: readonly string[],
): Promise<string | null> {
  let picked: string | null = null;
  try {
    await withPgTransaction(database, async (transaction) => {
      const claims = createClaimsRepository(transaction, identity);
      const job = await claims.findClaimableJob({
        organizationId: identity.host.organizationId,
        requestedCapabilities: workerFixtureCapabilities,
        supportedActions,
        reservedForInspect: true,
        metadata: {
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID(),
        },
        principalId: identity.host.principalId,
      });
      picked = job?.id ?? null;
      throw ROLLED_BACK;
    });
  } catch (error) {
    if (error !== ROLLED_BACK) throw error;
  }
  return picked;
}

type Repository = Awaited<ReturnType<typeof seedPresetRepository>>;

async function queueInspectJob(
  fixture: WorkerFixture,
  repository: Repository,
  withOnboarding: boolean,
): Promise<string> {
  const jobId = crypto.randomUUID();
  const input = JSON.stringify({ baseline: repository.profileId, jobId });
  await fixture.pgDatabase.query(
    `insert into bakery.jobs (
       id, organization_id, action, input, requirements, status, max_attempts,
       application_id, repository_id, repository_profile_id,
       repository_profile_revision, repository_profile_digest
     )
     select $1, $2, 'repository.inspect', $3::jsonb,
            '{"capabilities":["git"]}'::jsonb, 'queued', 1, $4, $5,
            profile.id, profile.revision, profile.digest
       from bakery.repository_profiles profile
      where profile.organization_id = $2 and profile.id = $6`,
    [
      jobId,
      fixture.organizationId,
      input,
      repository.applicationId,
      repository.repositoryId,
      repository.profileId,
    ],
  );
  if (withOnboarding) {
    await fixture.pgDatabase.query(
      `insert into bakery.repository_onboardings (
         id, organization_id, application_id, repository_id, job_id,
         requested_by, input, input_digest, source_envelope
       ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, '{}')`,
      [
        crypto.randomUUID(),
        fixture.organizationId,
        repository.applicationId,
        repository.repositoryId,
        jobId,
        fixture.principalId,
        input,
        "f".repeat(64),
      ],
    );
  }
  return jobId;
}

async function queueBuildJob(
  fixture: WorkerFixture,
  repository: Repository,
): Promise<string> {
  const jobId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.jobs (
       id, organization_id, action, input, requirements, status, max_attempts,
       application_id, repository_id
     ) values ($1, $2, 'quality.check', '{}'::jsonb,
               '{"capabilities":["git"]}'::jsonb, 'queued', 1, $3, $4)`,
    [
      jobId,
      fixture.organizationId,
      repository.applicationId,
      repository.repositoryId,
    ],
  );
  return jobId;
}

async function runInspectAttempt(
  fixture: WorkerFixture,
  repository: Repository,
  identity: WorkerIdentity,
): Promise<void> {
  const jobId = await queueInspectJob(fixture, repository, false);
  await fixture.pgDatabase.query(
    `update bakery.jobs set status = 'running', current_fence = 1
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.job_attempts (
       id, organization_id, job_id, worker_host_id, worker_session_id,
       worker_session_generation, attempt_no, fence, lease_token_hash,
       lease_expires_at, status, started_at
     ) values ($1, $2, $3, $4, $5, $6::bigint, 1, 1, $7,
               clock_timestamp() + interval '30 minutes', 'running',
               clock_timestamp())`,
    [
      crypto.randomUUID(),
      fixture.organizationId,
      jobId,
      identity.host.id,
      identity.host.workerSessionId,
      identity.host.workerSessionGeneration,
      `lease-${jobId}`,
    ],
  );
}

async function runBuildAttempt(
  fixture: WorkerFixture,
  repository: Repository,
  identity: WorkerIdentity,
): Promise<void> {
  const jobId = await queueBuildJob(fixture, repository);
  await fixture.pgDatabase.query(
    `update bakery.jobs set status = 'running', current_fence = 1
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.job_attempts (
       id, organization_id, job_id, worker_host_id, worker_session_id,
       worker_session_generation, attempt_no, fence, lease_token_hash,
       lease_expires_at, status, started_at
     ) values ($1, $2, $3, $4, $5, $6::bigint, 1, 1, $7,
               clock_timestamp() + interval '30 minutes', 'running',
               clock_timestamp())`,
    [
      crypto.randomUUID(),
      fixture.organizationId,
      jobId,
      identity.host.id,
      identity.host.workerSessionId,
      identity.host.workerSessionGeneration,
      `lease-${jobId}`,
    ],
  );
}

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work);

test("a full host claims a queued repository check", () =>
  withFixture(async (fixture) => {
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture);
    const worker = await registeredWorker(fixture, {
      name: "full-host",
      capabilities: workerFixtureCapabilities,
    });
    const identity = await identityOf(
      fixture,
      worker.registration.workerHostId,
    );
    const inspectId = await queueInspectJob(fixture, repository, true);
    assertEquals(
      await pickedJob(fixture.runtimePgDatabase, identity, [
        "repository.inspect",
      ]),
      inspectId,
    );
  }));

test("a run start waits on the check a busy host claimed and proceeds once it settles", () =>
  withFixture(async (fixture) => {
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture);
    const worker = await registeredWorker(fixture, {
      name: "full-host-run-start",
      capabilities: workerFixtureCapabilities,
    });
    const identity = await identityOf(
      fixture,
      worker.registration.workerHostId,
    );
    await runBuildAttempt(fixture, repository, identity);
    const inspectId = await queueInspectJob(fixture, repository, true);
    const transact: Transact = (work) =>
      withPgTransaction(fixture.runtimePgDatabase, work);
    const scope = {
      organizationId: fixture.organizationId,
      repositoryId: repository.repositoryId,
    };
    const signal = new AbortController().signal;
    assertEquals(
      await pickedJob(fixture.runtimePgDatabase, identity, [
        "repository.inspect",
      ]),
      inspectId,
    );
    const waiting = waitForBaseCheck(transact, scope, {
      signal,
      pollMs: 10,
    });
    await fixture.pgDatabase.query(
      `update bakery.jobs set status = 'completed'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, inspectId],
    );
    assertEquals(await waiting, "settled");
  }));

test("a full host with only a build step claims nothing", () =>
  withFixture(async (fixture) => {
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture);
    const worker = await registeredWorker(fixture, {
      name: "full-host-build",
      capabilities: workerFixtureCapabilities,
    });
    const identity = await identityOf(
      fixture,
      worker.registration.workerHostId,
    );
    await queueBuildJob(fixture, repository);
    assertEquals(
      await pickedJob(fixture.runtimePgDatabase, identity, [
        "repository.inspect",
      ]),
      null,
    );
  }));

test("a host already running a repository check gets no second one", () =>
  withFixture(async (fixture) => {
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture);
    const worker = await registeredWorker(fixture, {
      name: "full-host-inspecting",
      capabilities: workerFixtureCapabilities,
    });
    const identity = await identityOf(
      fixture,
      worker.registration.workerHostId,
    );
    await runInspectAttempt(fixture, repository, identity);
    await queueInspectJob(fixture, repository, true);
    assertEquals(
      await pickedJob(fixture.runtimePgDatabase, identity, [
        "repository.inspect",
      ]),
      null,
    );
  }));
