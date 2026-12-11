import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { adminRequest } from "../helpers/worker-execution.ts";
import { type AgentFixture, agentSession } from "../helpers/agent-session.ts";

type Entry = {
  id: string;
  status: string;
  version: number;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  currentRevision: {
    reason: string | null;
    suggestedByRunStepId: string | null;
    suggestedByStepKey: string | null;
    suggestedByRunId: string | null;
    suggestedByTaskId: string | null;
  } | null;
};

async function seedEvidence(fixture: AgentFixture, taskId: string) {
  const db = fixture.pgDatabase;
  const applicationId = crypto.randomUUID();
  const repositoryId = crypto.randomUUID();
  const artifactId = crypto.randomUUID();
  const artifactVersionId = crypto.randomUUID();
  await db.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1, $2, $3, 'Suggestion application')`,
    [applicationId, fixture.organizationId, `app-${applicationId}`],
  );
  await db.query(
    `insert into bakery.repositories
       (id, organization_id, application_id, integration_connection_id,
        provider_repo_id, owner, name, default_branch)
     values ($1, $2, $3, $4, $5, 'suggest-owner', $5, 'main')`,
    [
      repositoryId,
      fixture.organizationId,
      applicationId,
      crypto.randomUUID(),
      `repo-${repositoryId}`,
    ],
  );
  await db.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type, name)
     values ($1, $2, $3, 'research', 'deploy notes')`,
    [artifactId, fixture.organizationId, taskId],
  );
  await db.query(
    `insert into bakery.artifact_versions
       (id, organization_id, artifact_id, task_id, author_id, revision,
        metadata, content, sha256, size_bytes, media_type)
     values ($1, $2, $3, $4, $5, 1, '{}'::jsonb, $6, $7, 1, 'text/plain')`,
    [
      artifactVersionId,
      fixture.organizationId,
      artifactId,
      taskId,
      fixture.principalId,
      new Uint8Array([1]),
      "a".repeat(64),
    ],
  );
  return { repositoryId, artifactVersionId };
}

function fact(
  evidence: { repositoryId: string; artifactVersionId: string },
  subject: string,
) {
  return {
    repositoryId: evidence.repositoryId,
    subject,
    content: "Deploys run from main.",
    provenance: {
      sourceArtifactVersionId: evidence.artifactVersionId,
      repositoryId: evidence.repositoryId,
      conflictScan: { verdict: "clean", conflictingMemoryIds: [] },
      confidence: 0.9,
      reviewPolicy: "on_source_change",
    },
  };
}

async function readEntry(fixture: AgentFixture, id: string): Promise<Entry> {
  const response = await adminRequest(
    fixture,
    `/v1/memories/${id}`,
    undefined,
    {
      method: "GET",
    },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as Entry;
}

test("a step's suggested fact waits for a person, who approves it", () =>
  withWorkerFixture(async (fixture) => {
    try {
      const session = await agentSession(fixture, { granted: null });
      assert((await session.tools()).includes("memories.create"));
      const step = await fixture.pgDatabase.query<
        { runStepId: string; stepKey: string; runId: string; taskId: string }
      >(
        `select step.id as "runStepId", step.step_key as "stepKey",
              step.run_id as "runId", run.task_id as "taskId"
         from bakery.job_attempts as attempt
         join bakery.jobs as job on job.id = attempt.job_id
         join bakery.run_steps as step on step.id = job.run_step_id
         join bakery.workflow_runs as run on run.id = step.run_id
        where attempt.id = $1`,
        [session.attemptId],
      );
      const origin = step.rows[0];
      const evidence = await seedEvidence(fixture, origin.taskId);

      const suggested = await session.call(
        "memories.create",
        fact(evidence, "deploy branch"),
      );
      assertEquals(suggested.status, 200, await suggested.clone().text());
      const created = (await suggested.json() as { result?: Entry }).result ??
        await suggested.json() as Entry;
      const waiting = await readEntry(fixture, created.id);
      assertEquals(waiting.status, "proposed");
      assertEquals(waiting.approvedBy, null);
      assertEquals(waiting.approvedAt, null);
      assertEquals(waiting.currentRevision?.reason, "suggested by a step");
      assertEquals(
        waiting.currentRevision?.suggestedByRunStepId,
        origin.runStepId,
      );
      assertEquals(waiting.currentRevision?.suggestedByStepKey, origin.stepKey);
      assertEquals(waiting.currentRevision?.suggestedByRunId, origin.runId);
      assertEquals(waiting.currentRevision?.suggestedByTaskId, origin.taskId);

      const approved = await adminRequest(
        fixture,
        `/v1/memories/${waiting.id}`,
        { status: "active" },
        {
          method: "PATCH",
          headers: { "If-Match": `"${waiting.version}"` },
          idempotencyKey: crypto.randomUUID(),
        },
      );
      assertEquals(approved.status, 200, await approved.clone().text());
      const active = await readEntry(fixture, waiting.id);
      assertEquals(active.status, "active");
      assertEquals(active.approvedBy, fixture.principalId);
      assert(active.approvedAt !== null);
      assertEquals(
        active.currentRevision?.suggestedByRunStepId,
        origin.runStepId,
      );
    } finally {
      await fixture.pgDatabase.query(
        "delete from bakery.memory_entries where organization_id = $1",
        [fixture.organizationId],
      );
    }
  }));

test("a person's own fact is active at once and names no step", () =>
  withWorkerFixture(async (fixture) => {
    try {
      const session = await agentSession(fixture, { granted: null });
      const task = await fixture.pgDatabase.query<{ taskId: string }>(
        `select run.task_id as "taskId"
         from bakery.job_attempts as attempt
         join bakery.jobs as job on job.id = attempt.job_id
         join bakery.run_steps as step on step.id = job.run_step_id
         join bakery.workflow_runs as run on run.id = step.run_id
        where attempt.id = $1`,
        [session.attemptId],
      );
      const evidence = await seedEvidence(fixture, task.rows[0].taskId);
      const response = await adminRequest(
        fixture,
        "/v1/memories",
        fact(evidence, "release day"),
        { idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(response.status, 201, await response.clone().text());
      const entry = await response.json() as Entry;
      assertEquals(entry.status, "active");
      assertEquals(entry.approvedBy, null);
      assertEquals(entry.currentRevision?.suggestedByRunStepId, null);
    } finally {
      await fixture.pgDatabase.query(
        "delete from bakery.memory_entries where organization_id = $1",
        [fixture.organizationId],
      );
    }
  }));
