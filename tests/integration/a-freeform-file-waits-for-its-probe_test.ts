import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { answer, contentDraftStep } from "../helpers/claim-plan-step.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
} from "../helpers/fixed-coding-preset.ts";
import { tickWithProbeStub } from "../helpers/probe-tick.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const publishProbedDraftKind = async (fixture: WorkerFixture) =>
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/organizations/${fixture.organizationId}/artifact-kinds/draft/versions`,
      {
        body: {
          expectedRevision: 0,
          definition: {
            key: "draft",
            name: "Draft",
            description: "A draft whose bytes are probed before it counts.",
            text: true,
            facts: [],
            rules: [{
              type: "probedMediaType",
              severity: "require",
              options: { mediaTypes: ["text/markdown"] },
            }],
          },
        },
      },
    ),
    201,
  );

const probeAnswer = (mediaType: string) =>
  `printf '%s' '${
    JSON.stringify({
      result: {
        status: "described",
        kind: "text",
        mediaType,
        byteLength: 8,
        lineCount: 1,
        utf8: true,
      },
    })
  }'`;

async function heldDraft(fixture: WorkerFixture) {
  await publishProbedDraftKind(fixture);
  const draft = await contentDraftStep(fixture);
  const outcome = await answer(draft, "A draft.");
  assert(outcome.status === "completed", JSON.stringify(outcome));
  const key = await draft.engine.findNext(draft.runId, draft.owner);
  assert(key);
  await draft.complete(outcome);
  return { ...draft, key };
}

type Held = Awaited<ReturnType<typeof heldDraft>>;

async function stepState(fixture: WorkerFixture, held: Held) {
  const found = await fixture.pgDatabase.query<{
    step: string;
    job: string;
    run: string;
    file: string;
    fault: string | null;
    announced: number;
  }>(
    `select step.status as step, job.status as job, run.status as run,
            (select version.publication_status
               from bakery.artifact_versions version
              where version.run_step_id = step.id) as file,
            step.error->>'code' as fault,
            (select count(*)::int from bakery.outbox message
              where message.delivery_key like 'job:' || job.id || ':%') as announced
       from bakery.jobs job
       join bakery.run_steps step on step.id = job.run_step_id
       join bakery.workflow_runs run on run.id = step.run_id
      where job.id = $1`,
    [held.assignment.jobId],
  );
  return found.rows[0];
}

const engineSeesTerminal = async (held: Held) =>
  (await held.engine.read(held.key, held.owner))?.admission?.terminal;

const WAITING = {
  step: "waiting",
  job: "completed",
  run: "running",
  file: "staged",
  fault: null,
  announced: 0,
};

Deno.test("a freeform step waits while its probed file is unanswered, then completes (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const held = await heldDraft(fixture);
    assertEquals(await stepState(fixture, held), WAITING);
    assertEquals(await engineSeesTerminal(held), false);

    await tickWithProbeStub(fixture, probeAnswer("text/markdown"));

    const done = await stepState(fixture, held);
    assertEquals(
      [done.step, done.file, done.fault, done.announced],
      ["completed", "current", null, 1],
    );
    assertEquals(await engineSeesTerminal(held), true);
    const next = await held.engine.findNext(held.runId, held.owner);
    assertNotEquals(next?.stepKey, held.key.stepKey);
  }, { env: presetBudgetEnv }));

Deno.test("a run can be canceled while a step waits for its probe (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const held = await heldDraft(fixture);

    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/runs/${held.runId}/controls`,
        { body: { action: "cancel" } },
      ),
      201,
    );
    await tickWithProbeStub(fixture, probeAnswer("text/markdown"));

    const canceled = await stepState(fixture, held);
    assertEquals(
      [canceled.step, canceled.run, canceled.announced],
      ["canceled", "canceled", 0],
    );
  }, { env: presetBudgetEnv }));

Deno.test("a freeform step fails when the probe refuses its file (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const held = await heldDraft(fixture);

    await tickWithProbeStub(fixture, probeAnswer("text/plain"));
    await held.engine.findNext(held.runId, held.owner);

    const failed = await stepState(fixture, held);
    assertEquals(
      [failed.step, failed.run, failed.file, failed.fault, failed.announced],
      ["failed", "failed", "refused", "FREEFORM_FILE_PROBE_REFUSED", 1],
    );
  }, { env: presetBudgetEnv }));
