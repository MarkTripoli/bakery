import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  type ChecksFixture,
  openChecksFixture,
} from "../helpers/deterministic-checks/checks-fixture.ts";
import {
  insertCheckRun,
  seedRun,
  type SeededRun,
} from "../helpers/deterministic-checks/run-fixture.ts";

const FAILING_OUTPUT =
  "lint: 3 problems found\nsrc/index.ts:1:1 no-unused-vars";

async function seedEvidence(
  checks: ChecksFixture,
  run: SeededRun,
  text: string,
): Promise<string> {
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const content = new TextEncoder().encode(text);
  await checks.owner.query(
    `insert into bakery.artifacts
       (id, organization_id, task_id, artifact_type, name)
     values ($1, $2, $3, 'check', $4)`,
    [artifactId, checks.fixture.organizationId, run.taskId, `out-${versionId}`],
  );
  await checks.owner.query(
    `insert into bakery.artifact_versions
       (id, organization_id, artifact_id, task_id, run_step_id, author_id,
        revision, content, sha256, size_bytes, media_type)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, 'text/plain')`,
    [
      versionId,
      checks.fixture.organizationId,
      artifactId,
      run.taskId,
      run.stepId,
      checks.principalId,
      content,
      "a".repeat(64),
      content.length,
    ],
  );
  return versionId;
}

async function assertNotFound(read: () => Promise<unknown>): Promise<void> {
  const error = await assertRejects(read, StandardError);
  assertEquals((error as StandardError).code, "RESOURCE_NOT_FOUND");
}

test("a check run listed on a run is returned by id", async () => {
  const checks = await openChecksFixture();
  try {
    const organizationId = checks.fixture.organizationId;
    const run = await seedRun(checks.owner, checks.scope());
    const checkRunId = await insertCheckRun(checks.owner, {
      organizationId,
      runId: run.runId,
      runStepId: run.stepId,
      checkId: "lint",
      result: "passed",
      reason: "verified",
      exitCode: 0,
    });
    const listed = await checks.list(organizationId, run.runId);
    assertEquals(listed.items.map((item) => item.id), [checkRunId]);
    const read = await checks.get(organizationId, checkRunId);
    assertEquals(read.id, checkRunId);
    assertEquals(read.runId, run.runId);
    assertEquals(read.checkId, "lint");
    assertEquals(read.result, "passed");
    assertEquals(read.failingCommand, undefined);
    assertEquals(read.failingOutput, undefined);
  } finally {
    await checks.close();
  }
});

test("a failed check returns its failing command and output", async () => {
  const checks = await openChecksFixture();
  try {
    const organizationId = checks.fixture.organizationId;
    const run = await seedRun(checks.owner, checks.scope());
    const versionId = await seedEvidence(checks, run, FAILING_OUTPUT);
    const checkRunId = await insertCheckRun(checks.owner, {
      organizationId,
      runId: run.runId,
      runStepId: run.stepId,
      checkId: "lint",
      result: "failed",
      reason: "exit_nonzero",
      exitCode: 1,
      evidenceVersionId: versionId,
    });
    const read = await checks.get(organizationId, checkRunId);
    assertEquals(read.result, "failed");
    assertEquals(read.exitCode, 1);
    assertEquals(read.failingCommand, "lint");
    assertEquals(read.failingOutput, FAILING_OUTPUT);
  } finally {
    await checks.close();
  }
});

test("a failed check without retained output returns an empty output", async () => {
  const checks = await openChecksFixture();
  try {
    const organizationId = checks.fixture.organizationId;
    const run = await seedRun(checks.owner, checks.scope());
    const checkRunId = await insertCheckRun(checks.owner, {
      organizationId,
      runId: run.runId,
      runStepId: run.stepId,
      checkId: "typecheck",
      result: "failed",
      reason: "exit_nonzero",
      exitCode: 2,
    });
    const read = await checks.get(organizationId, checkRunId);
    assertEquals(read.failingCommand, "typecheck");
    assertEquals(read.failingOutput, "");
  } finally {
    await checks.close();
  }
});

test("a check run of another organization is not found", async () => {
  const checks = await openChecksFixture();
  try {
    const otherScope = checks.scope(checks.otherOrganizationId);
    const run = await seedRun(checks.owner, otherScope);
    const checkRunId = await insertCheckRun(checks.owner, {
      organizationId: checks.otherOrganizationId,
      runId: run.runId,
      runStepId: run.stepId,
      checkId: "lint",
    });
    await assertNotFound(() =>
      checks.get(checks.fixture.organizationId, checkRunId)
    );
  } finally {
    await checks.close();
  }
});

test("an unknown check run id is not found", async () => {
  const checks = await openChecksFixture();
  try {
    await assertNotFound(() =>
      checks.get(checks.fixture.organizationId, crypto.randomUUID())
    );
  } finally {
    await checks.close();
  }
});
