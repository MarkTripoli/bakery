import { test } from "node:test";
import { createHash } from "node:crypto";
import { assertEquals } from "../helpers/assert.ts";
import { requestHumanApproval } from "../../apps/server/src/modules/work/human-approval-store.ts";
import { readRunPlan } from "../../apps/server/src/modules/work/run-plan-read.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { openApprovalFixture } from "../helpers/scoped-approvals.ts";

const FIRST = [
  "# Plan",
  "",
  "## Phase 1: Expose the route",
  "",
  "Write the route.",
  "",
  "## Phase 2: Link it from the approval",
  "",
  "Add the link.",
  "",
].join("\n");

const SECOND = [
  "# Plan",
  "",
  "## Phase 1: A different plan",
  "",
  "Do something else.",
  "",
].join("\n");

type Fixture = Awaited<ReturnType<typeof openApprovalFixture>>;

async function seedRun(fixture: Fixture) {
  const task = await fixture.newTask();
  const started = await fixture.startRun(task.taskId);
  assertEquals(started.status, 201);
  const run = await started.json() as { id: string };
  const artifactId = crypto.randomUUID();
  await fixture.fx.owner`
    insert into bakery.artifacts
      (id, organization_id, task_id, artifact_type, name, revision, version)
    values (${artifactId}, ${fixture.fx.organizationId}, ${task.taskId},
            'bakery-plan', 'Plan', 1, 1)`;
  return { task, runId: run.id, artifactId, position: 900 };
}

async function publishPlan(
  fixture: Fixture,
  run: Awaited<ReturnType<typeof seedRun>>,
  revision: number,
  text: string,
  stepKey: string,
) {
  const versionId = crypto.randomUUID();
  const content = Buffer.from(text);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const stepId = crypto.randomUUID();
  await fixture.fx.owner`
    insert into bakery.run_steps
      (id, organization_id, run_id, step_key, position, iteration, status,
       input, output, finished_at)
    values (${stepId}, ${fixture.fx.organizationId}, ${run.runId}, ${stepKey},
            ${run.position + revision}, 0, 'completed', '{}'::jsonb,
            ${
    fixture.fx.owner.json({ artifacts: [{ versionId }] })
  }, clock_timestamp())`;
  await fixture.fx.owner`
    insert into bakery.artifact_versions
      (id, organization_id, artifact_id, task_id, run_id, run_step_id,
       revision, author_id, metadata, content, sha256, size_bytes, media_type)
    values (${versionId}, ${fixture.fx.organizationId}, ${run.artifactId},
            ${run.task.taskId}, ${run.runId}, ${stepId}, ${revision},
            ${fixture.fx.admin.principalId}, '{}'::jsonb, ${content},
            ${sha256}, ${content.byteLength}, 'text/markdown')`;
  return { versionId, sha256 };
}

async function askApproval(
  fixture: Fixture,
  run: Awaited<ReturnType<typeof seedRun>>,
  stepKey = "human.approval",
) {
  const application = (
    await fixture.fx.owner<{ application_id: string }[]>`
      select application_id from bakery.tasks
       where organization_id = ${fixture.fx.organizationId}
         and id = ${run.task.taskId}`
  )[0]!;
  return await requestHumanApproval(
    fixture.fx.ownerPg as unknown as PgTransactionClient,
    {
      organizationId: fixture.fx.organizationId,
      runId: run.runId,
      taskId: run.task.taskId,
      conversationId: run.task.conversationId,
      stepKey,
      prompt: "Approve the plan?",
      ownerPrincipalId: fixture.fx.admin.principalId,
      traceId: crypto.randomUUID(),
      applicationId: application.application_id,
      repositoryId: null,
    },
  );
}

async function readPlan(fixture: Fixture, runId: string) {
  return await fixture.call(
    await fixture.as(fixture.fx.admin),
    "GET",
    `/v1/runs/${runId}/plan`,
  );
}

test("a run waiting for plan approval returns its full plan phase by phase", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    const first = await publishPlan(fixture, run, 1, FIRST, "plan");
    await askApproval(fixture, run);
    const response = await readPlan(fixture, run.runId);
    assertEquals(response.status, 200);
    const plan = await response.json();
    assertEquals(plan.text, FIRST);
    assertEquals(plan.versionId, first.versionId);
    assertEquals(plan.sha256, first.sha256);
    assertEquals(
      plan.phases.map((phase: { number: number; title: string }) => [
        phase.number,
        phase.title,
      ]),
      [[1, "Expose the route"], [2, "Link it from the approval"]],
    );
  } finally {
    await fixture.close();
  }
});

test("the approval response links to the plan route of its run", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    await publishPlan(fixture, run, 1, FIRST, "plan");
    const asked = await askApproval(fixture, run);
    const decided = await fixture.decide(
      { id: asked.approvalId, version: 1 },
      "approve",
      { identity: await fixture.as(fixture.fx.admin) },
    );
    assertEquals(decided.status, 200);
    assertEquals((await decided.json()).plan, `/v1/runs/${run.runId}/plan`);
  } finally {
    await fixture.close();
  }
});

test("an approved run returns the exact plan version the build step is handed", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    const first = await publishPlan(fixture, run, 1, FIRST, "plan");
    const asked = await askApproval(fixture, run);
    const decided = await fixture.decide(
      { id: asked.approvalId, version: 1 },
      "approve",
      { identity: await fixture.as(fixture.fx.admin) },
    );
    assertEquals(decided.status, 200);
    const handed = (
      await fixture.fx.owner<{ version_id: string }[]>`
        select output #>> '{artifacts,0,versionId}' as version_id
          from bakery.run_steps
         where organization_id = ${fixture.fx.organizationId}
           and run_id = ${run.runId} and step_key = 'plan'`
    )[0]!.version_id;
    const plan = await (await readPlan(fixture, run.runId)).json();
    assertEquals(plan.versionId, handed);
    assertEquals(plan.versionId, first.versionId);
    assertEquals(plan.text, FIRST);
    const builderContent = (
      await fixture.fx.owner<{ content: Buffer }[]>`
        select version.content
          from bakery.run_steps step
          join bakery.artifact_versions version
            on version.organization_id = step.organization_id
           and version.id::text = step.output #>> '{artifacts,0,versionId}'
         where step.organization_id = ${fixture.fx.organizationId}
           and step.run_id = ${run.runId} and step.step_key = 'plan'`
    )[0]!.content;
    assertEquals(new TextDecoder().decode(builderContent), plan.text);
  } finally {
    await fixture.close();
  }
});

test("several approval questions with none approved return the newest asked plan", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    const first = await publishPlan(fixture, run, 1, FIRST, "plan");
    const firstAsked = await askApproval(fixture, run);
    const second = await publishPlan(fixture, run, 2, SECOND, "replan");
    const secondAsked = await askApproval(fixture, run, "human.reapproval");
    await fixture.fx.owner`
      update bakery.questions set created_at = now() - interval '1 hour'
       where id = ${firstAsked.approvalId}`;
    await fixture.fx.owner`
      update bakery.questions set plan_version_id = ${first.versionId}
       where id = ${firstAsked.approvalId}`;
    await fixture.fx.owner`
      update bakery.questions set plan_version_id = ${second.versionId}
       where id = ${secondAsked.approvalId}`;
    const response = await readPlan(fixture, run.runId);
    assertEquals(response.status, 200);
    const plan = await response.json();
    assertEquals(plan.versionId, second.versionId);
    assertEquals(plan.text, SECOND);
  } finally {
    await fixture.close();
  }
});

test("a later plan published for the run does not replace the approved plan", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    const first = await publishPlan(fixture, run, 1, FIRST, "plan");
    const asked = await askApproval(fixture, run);
    const decided = await fixture.decide(
      { id: asked.approvalId, version: 1 },
      "approve",
      { identity: await fixture.as(fixture.fx.admin) },
    );
    assertEquals(decided.status, 200);
    const later = await publishPlan(fixture, run, 2, SECOND, "replan");
    const plan = await (await readPlan(fixture, run.runId)).json();
    assertEquals(plan.versionId, first.versionId);
    assertEquals(plan.versionId === later.versionId, false);
    assertEquals(plan.text, FIRST);
  } finally {
    await fixture.close();
  }
});

test("the plan route serves an organization reader, hides the run from an outsider and answers not found for a missing run", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    await publishPlan(fixture, run, 1, FIRST, "plan");
    const viewer = await fixture.call(
      await fixture.as(fixture.fx.viewer),
      "GET",
      `/v1/runs/${run.runId}/plan`,
    );
    assertEquals(viewer.status, 200);
    const outsider = await fixture.call(
      await fixture.as(fixture.fx.outsider),
      "GET",
      `/v1/runs/${run.runId}/plan`,
    );
    assertEquals(outsider.status, 404);
    const missing = await readPlan(fixture, crypto.randomUUID());
    assertEquals(missing.status, 404);
    const noPlan = await seedRun(fixture);
    assertEquals((await readPlan(fixture, noPlan.runId)).status, 404);
  } finally {
    await fixture.close();
  }
});

test("a run of another organization is not found", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    await publishPlan(fixture, run, 1, FIRST, "plan");
    let refusal: unknown;
    try {
      await readRunPlan(
        fixture.fx.ownerPg as unknown as PgTransactionClient,
        crypto.randomUUID(),
        run.runId,
      );
    } catch (error) {
      refusal = error;
    }
    assertEquals(refusal instanceof StandardError, true);
    assertEquals((refusal as StandardError).code, "RESOURCE_NOT_FOUND");
  } finally {
    await fixture.close();
  }
});

test("an approval asks about a plan only when the run has published one", async () => {
  const fixture = await openApprovalFixture();
  try {
    const run = await seedRun(fixture);
    const asked = await askApproval(fixture, run);
    const row = (
      await fixture.fx.owner<{ plan_version_id: string | null }[]>`
        select plan_version_id from bakery.questions
         where id = ${asked.approvalId}`
    )[0]!;
    assertEquals(row.plan_version_id, null);
    const decided = await fixture.decide(
      { id: asked.approvalId, version: 1 },
      "approve",
      { identity: await fixture.as(fixture.fx.admin) },
    );
    assertEquals((await decided.json()).plan, undefined);
  } finally {
    await fixture.close();
  }
});
