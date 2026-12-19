import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import {
  removeSeed,
  seedTaskAndRepository,
} from "../helpers/github-intake/seed.ts";
import {
  type Fixture,
  removeRunSeed,
  type Seed,
  seedAttempt,
  seedRun,
} from "../helpers/workflow-step-run-seed.ts";
import {
  BASE_BUNDLE_MEDIA_TYPE,
  readPublishedRunRevision,
} from "../../apps/server/src/modules/projects/base-bundle-route.ts";
import type { PgTransactionClient } from "../../apps/server/src/modules/execution/shared.ts";

async function publishBundle(
  fixture: Fixture,
  seed: Seed,
  runId: string,
  attemptId: string,
  revision: string,
  bytes: Uint8Array,
): Promise<void> {
  const artifactId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type,
       name)
     values ($1, $2, $3, 'other', $4)`,
    [artifactId, seed.organizationId, seed.taskId, `${artifactId}.bundle`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, subject_revision, subject_base_revision,
       metadata, content, sha256, size_bytes, media_type, run_id,
       attempt_id, publication_status)
     values ($1, $2, $3, 1, $4, $5, $6, '{"immutable":true}', $7, $8, $9, $10,
       $11, $12, 'current')`,
    [
      seed.organizationId,
      artifactId,
      seed.taskId,
      fixture.adminId,
      revision,
      "0".repeat(40),
      bytes,
      "e".repeat(64),
      bytes.byteLength,
      BASE_BUNDLE_MEDIA_TYPE,
      runId,
      attemptId,
    ],
  );
}

async function copyRun(
  fixture: Fixture,
  organizationId: string,
  runId: string,
): Promise<string> {
  const id = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.workflow_runs (
       id, organization_id, task_id, workflow_version_id, requested_by, status,
       snapshot, budget_limit_usd
     ) select $3, organization_id, task_id, workflow_version_id, requested_by,
              status, snapshot, budget_limit_usd
         from bakery.workflow_runs
        where organization_id = $1 and id = $2`,
    [organizationId, runId, id],
  );
  return id;
}

async function setAttemptStatus(
  fixture: Fixture,
  attemptId: string,
  status: string,
): Promise<void> {
  await fixture.pgDatabase.query(
    "update bakery.job_attempts set status = $2 where id = $1",
    [attemptId, status],
  );
}

test("a step reads only a completed bundle its own run published", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const ownRun = await seedRun(fixture, seed);
    const otherRun = await copyRun(fixture, seed.organizationId, ownRun);
    const ownAttempt = await seedAttempt(fixture, seed.organizationId, ownRun);
    const otherAttempt = await seedAttempt(
      fixture,
      seed.organizationId,
      otherRun,
    );
    const ownRevision = "a".repeat(40);
    const otherRevision = "b".repeat(40);
    const ownBytes = new TextEncoder().encode("own run bundle");
    await publishBundle(
      fixture,
      seed,
      ownRun,
      ownAttempt,
      ownRevision,
      ownBytes,
    );
    await publishBundle(
      fixture,
      seed,
      otherRun,
      otherAttempt,
      otherRevision,
      new TextEncoder().encode("other run bundle"),
    );
    await setAttemptStatus(fixture, otherAttempt, "completed");
    const database = fixture.pgDatabase as unknown as PgTransactionClient;
    const read = (revision: string) =>
      readPublishedRunRevision(
        database,
        seed!.organizationId,
        ownAttempt,
        revision,
      );

    assertEquals(await read(otherRevision), null);
    for (const status of ["running", "failed", "canceled", "lost"]) {
      await setAttemptStatus(fixture, ownAttempt, status);
      assertEquals(await read(ownRevision), null, status);
    }

    await setAttemptStatus(fixture, ownAttempt, "completed");
    const served = await read(ownRevision);
    assertEquals(served?.subject_revision, ownRevision);
    assertEquals(new Uint8Array(served!.content!), ownBytes);
    assertEquals(await read(otherRevision), null);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});
