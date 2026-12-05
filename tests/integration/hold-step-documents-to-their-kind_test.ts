import { assert, assertEquals, assertRejects } from "@std/assert";
import { answer, claimAt, TWO_PHASE_PLAN } from "../helpers/claim-plan-step.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";
import { type WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type KindVersions = {
  items: { revision: number; createdBy: string | null }[];
};

async function deliverResearchStep(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "deliver");
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository, {
    title: "Retry uploads for operators",
  });
  const run = await expectJson<{ id: string }>(
    await startPresetRun(fixture, fixture, task, repository, {
      extra: { presetId: "deliver-prd" },
    }),
    201,
  );
  return await claimAt(fixture, run.id, "research");
}

async function contentDraftStep(fixture: WorkerFixture) {
  const { applicationId, ...repository } = await seedPresetRepository(
    fixture.pgDatabase,
    fixture,
    {
      profileExtra: {
        agentBindings: {
          "agent.freeform": await seedFundedCodingAgent(
            fixture,
            fixture,
            "content",
          ),
        },
      },
    },
  );
  const task = await createPresetTask(
    fixture,
    fixture,
    { applicationId, ...repository },
    { taskType: "maintenance" },
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: presetRunBody({ applicationId, ...repository }, {
        presetId: "content-factory",
      }),
    }),
    201,
  );
  return await claimAt(fixture, run.id, "draft");
}

const boundKinds = async (fixture: WorkerFixture) =>
  (await fixture.pgDatabase.query<{ key: string; revision: number }>(
    `select kind.key, version.revision
       from bakery.artifacts artifact
       join bakery.artifact_kind_versions version
         on version.id = artifact.kind_version_id
       join bakery.artifact_kinds kind on kind.id = version.kind_id
      where artifact.organization_id = $1
      order by kind.key`,
    [fixture.organizationId],
  )).rows;

const publishKind = (
  fixture: WorkerFixture,
  key: string,
  extra: Record<string, unknown> = {},
) =>
  apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/organizations/${fixture.organizationId}/artifact-kinds/${key}/versions`,
    {
      body: {
        expectedRevision: 0,
        definition: {
          key,
          name: "Short note",
          description: "A note of at most twenty characters.",
          text: true,
          facts: [],
          rules: [{
            type: "maxLength",
            severity: "require",
            options: { value: 20 },
          }],
          ...extra,
        },
      },
    },
  );

function refusedForGood(
  outcome: Awaited<ReturnType<typeof answer>>,
  refusal: string,
) {
  assert(outcome.status === "failed", JSON.stringify(outcome));
  const fault = outcome.fault as {
    code: string;
    detail: string;
    retryable: boolean;
  };
  assert(fault.detail.endsWith(` ${refusal}`), fault.detail);
  assertEquals(
    [fault.code, fault.retryable],
    ["FREEFORM_DOCUMENT_REFUSED", false],
    JSON.stringify(outcome),
  );
}

Deno.test("a Deliver step's document is held to Bakery's kind for it, and nobody else can publish under that key (#429)", () =>
  withWorkerFixture(async (fixture) => {
    const research = await deliverResearchStep(fixture);
    let refused: unknown;
    try {
      await research.publish({
        idempotencyKey: "wrong-media-type",
        artifactType: "other",
        mediaType: "text/plain",
        name: "wrong.txt",
        bytes: new TextEncoder().encode("Findings."),
        metadata: {},
      });
    } catch (error) {
      refused = error;
    }
    assertEquals((refused as { status?: number }).status, 422);
    assertEquals(await boundKinds(fixture), []);

    const outcome = await answer(research, "## Findings\n\nUploads retry.");
    assert(outcome.status === "completed", JSON.stringify(outcome));
    assertEquals(await boundKinds(fixture), [
      { key: "bakery-research", revision: 1 },
    ]);
    const versions = await expectJson<KindVersions>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/organizations/${fixture.organizationId}/artifact-kinds/bakery-research/versions`,
      ),
      200,
    );
    assertEquals(
      versions.items.map((item) => [item.revision, item.createdBy]),
      [[1, null]],
    );
    const reserved = await publishKind(fixture, "bakery-mine");
    assertEquals(reserved.status, 422);
    assert((await reserved.text()).includes("kind_key_reserved"));
  }, { env: presetBudgetEnv }));

Deno.test("an organization's own kind holds a step whose output slot names it (#429)", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(await publishKind(fixture, "draft"), 201);
    const draft = await contentDraftStep(fixture);
    refusedForGood(
      await answer(draft, "A note far longer than twenty characters."),
      'The document kind "draft" refused it under its maxLength rule.',
    );
    const outcome = await answer(draft, "A short note.");
    assert(outcome.status === "completed", JSON.stringify(outcome));
    assertEquals(await boundKinds(fixture), [{ key: "draft", revision: 1 }]);
  }, { env: presetBudgetEnv }));

const servedText = (input: { contentBase64?: string }) =>
  atob(input.contentBase64 ?? "");

const freeform = (
  id: string,
  role: "writer" | "reviewer",
  needs: string,
  slots: Record<string, unknown>,
) => ({
  id,
  needs: [needs],
  uses: "agent.freeform",
  role,
  ...slots,
  with: {
    prompt: "Do the step.",
    maxTurns: 5,
    timeout: "10m",
    maxCostUsd: 1,
    allowedTools: ["read"],
  },
});

async function notesThenReviewStep(
  fixture: WorkerFixture,
  later: readonly ReturnType<typeof freeform>[] = [
    freeform("look", "reviewer", "notes", {
      inputs: [{ name: "notes", from: "$step.notes.outputs.notes" }],
    }),
  ],
) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "notes");
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository);
  const published = await publishWorkflow(fixture, fixture, "closed-notes", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "closed-notes",
    agents: { "agent.freeform": agent },
    inputs: {
      repositoryId: { type: "uuid", required: true },
      brief: { type: "TaskBrief", required: true },
    },
    steps: [
      {
        id: "brief",
        uses: "task.brief",
        with: { brief: "$input.brief", repositoryId: "$input.repositoryId" },
      },
      freeform("notes", "writer", "brief", {
        outputs: [{ name: "notes", kind: "closed-note" }],
      }),
      ...later,
    ],
  });
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: published.versionId,
        executionMode: "repository",
        repositoryProfileId: repository.profileId,
        budgetLimitUsd: "12.00",
        inputs: {
          repositoryId: repository.repositoryId,
          brief: {
            title: "Add upload retry",
            description: "Retry failed uploads twice.",
            taskType: "feature",
          },
        },
      },
    }),
    201,
  );
  return { ...await claimAt(fixture, run.id, "notes"), agent, repository };
}

async function taskFolderOf(fixture: WorkerFixture, runId: string) {
  const found = await fixture.pgDatabase.query<{ path: string }>(
    `with recursive up as (
       select entry.id, entry.parent_id, entry.name, 0 as depth
         from bakery.workflow_runs run
         join bakery.storage_entries entry
           on entry.organization_id = run.organization_id
          and entry.system_key = 'task:' || run.task_id::text
        where run.organization_id = $1 and run.id = $2
       union all
       select above.id, above.parent_id, above.name, up.depth + 1
         from bakery.storage_entries above
         join up on above.id = up.parent_id
     )
     select '/' || string_agg(name, '/' order by depth desc) as path from up`,
    [fixture.organizationId, runId],
  );
  return found.rows[0].path;
}

async function reviewOverFolder(
  fixture: WorkerFixture,
  notes: Awaited<ReturnType<typeof notesThenReviewStep>>,
  folder: string,
) {
  const published = await publishWorkflow(fixture, fixture, "folder-look", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "folder-look",
    agents: { "agent.freeform": notes.agent },
    inputs: {
      repositoryId: { type: "uuid", required: true },
      brief: { type: "TaskBrief", required: true },
      docs: { type: "uuid", required: true },
    },
    steps: [
      {
        id: "brief",
        uses: "task.brief",
        with: { brief: "$input.brief", repositoryId: "$input.repositoryId" },
      },
      freeform("pass", "writer", "brief", {}),
      freeform("look", "reviewer", "pass", {
        inputs: [{ name: "docs", from: "$input.docs" }],
      }),
    ],
  });
  const task = await createPresetTask(fixture, fixture, notes.repository);
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: published.versionId,
        executionMode: "repository",
        repositoryProfileId: notes.repository.profileId,
        budgetLimitUsd: "12.00",
        inputs: {
          repositoryId: notes.repository.repositoryId,
          brief: {
            title: "Add upload retry",
            description: "Retry failed uploads twice.",
            taskType: "feature",
          },
        },
        inputPaths: { docs: folder },
      },
    }),
    201,
  );
  return await claimAt(fixture, run.id, "pass");
}

async function assertReviewRefused(
  fixture: WorkerFixture,
  run: Awaited<ReturnType<typeof claimAt>>,
) {
  const look = await run.engine.findNext(run.runId, run.owner);
  assertEquals(look?.stepKey, "look");
  const admitted = await run.engine.admit(look!, run.owner);
  assertEquals(admitted.jobId, undefined, JSON.stringify(admitted));
  const step = (await fixture.pgDatabase.query<
    { status: string; error: unknown }
  >(
    `select status, error from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key = 'look'`,
    [fixture.organizationId, run.runId],
  )).rows[0];
  assertEquals(step.status, "failed", JSON.stringify(step));
  assert(
    JSON.stringify(step.error).includes("REVIEW_INPUT_FORBIDDEN"),
    JSON.stringify(step),
  );
}

Deno.test("a reviewer step is refused an organization's writers-only document when it is admitted (#429)", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(
      await publishKind(fixture, "closed-note", { readableBy: "writers" }),
      201,
    );
    const notes = await notesThenReviewStep(fixture);
    const written = await answer(notes, "Private note.");
    assert(written.status === "completed", JSON.stringify(written));
    await notes.complete(written);

    await assertReviewRefused(fixture, notes);

    const over = await reviewOverFolder(
      fixture,
      notes,
      await taskFolderOf(fixture, notes.runId),
    );
    const passed = await answer(over, "Done.");
    assert(passed.status === "completed", JSON.stringify(passed));
    await over.complete(passed);
    await assertReviewRefused(fixture, over);
  }, { env: presetBudgetEnv }));

Deno.test("a later step is served the same documents its admission would allow (#429)", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(
      await publishKind(fixture, "closed-note", { readableBy: "writers" }),
      201,
    );
    await expectJson(await publishKind(fixture, "open-note"), 201);
    const notes = await notesThenReviewStep(fixture, [
      freeform("pass", "writer", "notes", {
        inputs: [{ name: "notes", from: "$step.notes.outputs.notes" }],
        outputs: [{ name: "summary", kind: "open-note" }],
      }),
      freeform("look", "reviewer", "pass", {
        inputs: [{ name: "summary", from: "$step.pass.outputs.summary" }],
      }),
    ]);
    await notes.complete(await answer(notes, "Private note."));

    const pass = await notes.claimNext("pass");
    const [held] = (await pass.readContext()).inputs;
    assertEquals(servedText(held), "Private note.");
    const length = "Private note.".length;
    assertEquals(
      (await pass.readRange(held.artifactVersionId, length)).length,
      length,
    );
    await pass.complete(await answer(pass, "Open summary."));

    const look = await notes.claimNext("look");
    assertEquals((await look.readContext()).inputs.map(servedText), [
      "Open summary.",
    ]);
    const refusal = await assertRejects(() =>
      look.readRange(held.artifactVersionId, length)
    );
    assertEquals((refusal as { status?: number }).status, 404);
  }, { env: presetBudgetEnv }));

async function deliverPlanStep(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "phases");
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository, {
    title: "Retry uploads in two phases",
  });
  const run = await expectJson<{ id: string }>(
    await startPresetRun(fixture, fixture, task, repository, {
      extra: { presetId: "deliver-lean", gates: "none" },
    }),
    201,
  );
  const questions = await claimAt(fixture, run.id, "questions");
  const publish = async (
    step: Parameters<typeof answer>[0] & {
      complete: (outcome: object) => Promise<unknown>;
    },
    text: string,
  ) => {
    const outcome = await answer(step, text);
    assert(outcome.status === "completed", JSON.stringify(outcome));
    await step.complete(outcome);
  };
  await publish(questions, "# Questions\n\n1. How are uploads retried?\n");
  await publish(
    await questions.claimNext("research"),
    "# Research\n\nUploads are not retried.\n",
  );
  return { ...questions, ...await questions.claimNext("outline") };
}

Deno.test("a Deliver build takes one phase of the published plan at a time (#429)", () =>
  withWorkerFixture(async (fixture) => {
    const plan = await deliverPlanStep(fixture);
    const { engine, owner, runId } = plan;
    refusedForGood(
      await answer(plan, "# Plan\n\nDo it all at once."),
      'The document kind "bakery-structure-outline" refused it under its numberedPhases rule.',
    );
    const published = await answer(
      plan,
      TWO_PHASE_PLAN,
    );
    assert(published.status === "completed", JSON.stringify(published));
    await plan.complete(published);

    const complete = (stepKey: string, output: unknown) =>
      fixture.pgDatabase.query(
        `update bakery.run_steps
            set status = 'completed', output = $3::jsonb, finished_at = now()
          where organization_id = $1 and run_id = $2 and step_key = $4`,
        [fixture.organizationId, runId, JSON.stringify(output), stepKey],
      );
    const outlineReview = await engine.findNext(runId, owner);
    assertEquals(outlineReview?.stepKey, "outline_review");
    await complete("outline_review", {});
    const buildNext = async () => {
      const build = await engine.findNext(runId, owner);
      assert(build, "a build step is next");
      const admitted = await engine.admit(build, owner);
      assert(admitted.jobId !== undefined, JSON.stringify(admitted));
      const job = await fixture.pgDatabase.query<
        { input: { phase?: unknown } }
      >("select input from bakery.jobs where id = $1", [admitted.jobId]);
      return { stepKey: build.stepKey, phase: job.rows[0].input.phase };
    };

    const currentPhase = async () =>
      (await expectJson<{ currentPhase?: unknown }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
        200,
      )).currentPhase;
    assertEquals(await currentPhase(), undefined);

    const first = await buildNext();
    assertEquals(await currentPhase(), first.phase);
    assertEquals(first.phase, { number: 1, total: 2, title: "Retry uploads" });
    const head = "a".repeat(40);
    await complete(first.stepKey, {
      sessionId: crypto.randomUUID(),
      baseSha: "b".repeat(40),
      headSha: head,
      artifacts: [],
    });
    const check = await engine.findNext(runId, owner);
    assert(check, "the phase check is next");
    await complete(check.stepKey, {
      baseSha: "b".repeat(40),
      headSha: head,
      policyDigest: "c".repeat(64),
      allRequired: true,
      checkRunIds: [],
      failedCheckIds: [],
    });
    const review = await engine.findNext(runId, owner);
    assert(review, "the phase review is next");
    await complete(review.stepKey, {
      reviewId: crypto.randomUUID(),
      blockingFindings: 0,
      findings: [],
    });

    const second = await buildNext();
    assertEquals(await currentPhase(), second.phase);
    assertEquals(second.phase, { number: 2, total: 2, title: "Show retries" });
    assertEquals(
      [first.stepKey, check.stepKey, review.stepKey, second.stepKey],
      [
        "phases@1.build_the_phase",
        "phases@1.check_the_phase",
        "phases@1.review_the_phase",
        "phases@2.build_the_phase",
      ],
    );
    const listed = await expectJson<
      { items: { stepKey: string; passes?: unknown }[] }
    >(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/runs/${runId}/steps?limit=100`,
      ),
      200,
    );
    assertEquals(
      listed.items.filter((step) => step.stepKey.startsWith("phases@"))
        .map((step) => [step.stepKey, step.passes]),
      [first, check, review, second].map((step, index) => [
        step.stepKey,
        [{
          loop: "forEach",
          pass: index < 3 ? 1 : 2,
          max: 12,
          phase: index < 3 ? first.phase : second.phase,
        }],
      ]),
    );
  }, { env: presetBudgetEnv }));
