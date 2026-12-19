import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { answer, contentDraftStep } from "../helpers/claim-plan-step.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
} from "../helpers/fixed-coding-preset.ts";
import { type WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  DOCUMENT_REPAIR_LIMIT,
  documentRefusalPrompt,
} from "../../packages/persistence/src/attempts.ts";

const KIND_REFUSAL =
  'The document kind "draft" refused it under its maxLength rule.';

const publishShortNoteKind = (fixture: WorkerFixture) =>
  apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/organizations/${fixture.organizationId}/artifact-kinds/draft/versions`,
    {
      body: {
        expectedRevision: 0,
        definition: {
          key: "draft",
          name: "Short note",
          description: "A note of at most twenty characters.",
          text: true,
          facts: [],
          rules: [{
            type: "maxLength",
            severity: "require",
            options: { value: 20 },
          }],
        },
      },
    },
  );

async function queuedJob(fixture: WorkerFixture, jobId: string) {
  return (await fixture.pgDatabase.query<{
    status: string;
    prompt: string;
    documentRefusal: string | null;
  }>(
    `select job.status, job.input->>'prompt' as prompt,
            step.dispatch->>'documentRefusal' as "documentRefusal"
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where job.id = $1`,
    [jobId],
  )).rows[0];
}

async function rewrites(fixture: WorkerFixture, jobId: string) {
  return (await fixture.pgDatabase.query<{ refusal: string }>(
    `select details->>'refusal' as refusal
       from bakery.audit_events
      where operation = 'workers.retry_prompt_rewritten'
        and resource_type = 'job' and resource_id = $1
      order by created_at`,
    [jobId],
  )).rows.map((row) => row.refusal);
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

test("a refused document's retry carries the server's refusal through real admission, and a second refusal is listed beside the first (#1992)", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(await publishShortNoteKind(fixture), 201);
    const first = await contentDraftStep(fixture);
    const jobId = first.assignment.jobId;
    await fixture.pgDatabase.query(
      "update bakery.jobs set max_attempts = 3 where id = $1",
      [jobId],
    );
    const frozenPrompt = (first.assignment.input as { prompt: string }).prompt;

    const refused = await answer(
      first,
      "A note far longer than twenty characters.",
    );
    assert(refused.status === "failed", JSON.stringify(refused));
    await first.complete(refused);

    const afterFirst = await queuedJob(fixture, jobId);
    assertEquals(afterFirst.status, "queued");
    const firstNote = afterFirst.documentRefusal ?? "";
    assert(
      firstNote.startsWith(documentRefusalPrompt(KIND_REFUSAL)),
      firstNote,
    );
    assert(!firstNote.includes("does not fit the document kind"), firstNote);
    assertEquals(
      afterFirst.prompt,
      `${frozenPrompt}\n\n${afterFirst.documentRefusal}`,
    );
    assertEquals(await rewrites(fixture, jobId), [
      firstNote.slice(
        documentRefusalPrompt("").length,
      ),
    ]);

    const retry = await first.claim("agent.freeform");
    assertEquals(retry.assignment.jobId, jobId);
    assertEquals(
      (retry.assignment.input as { prompt: string }).prompt,
      afterFirst.prompt,
    );

    const refusedAgain = await answer(
      retry,
      "Another note that runs well past twenty characters.",
    );
    assert(refusedAgain.status === "failed", JSON.stringify(refusedAgain));
    await retry.complete(refusedAgain);

    const afterSecond = await queuedJob(fixture, jobId);
    assertEquals(afterSecond.status, "queued");
    assertEquals(
      afterSecond.prompt,
      `${frozenPrompt}\n\n${afterSecond.documentRefusal}`,
    );
    assertEquals(occurrences(afterSecond.prompt, KIND_REFUSAL), 2);
    assertEquals((await rewrites(fixture, jobId)).length, 2);

    const third = await first.claim("agent.freeform");
    assertEquals(third.assignment.jobId, jobId);
    const done = await answer(third, "A short note.");
    assert(done.status === "completed", JSON.stringify(done));
  }, { env: presetBudgetEnv }));

async function stepAfterJob(fixture: WorkerFixture, jobId: string) {
  return (await fixture.pgDatabase.query<{
    jobStatus: string;
    stepStatus: string;
    error: unknown;
  }>(
    `select job.status as "jobStatus", step.status as "stepStatus", step.error
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where job.id = $1`,
    [jobId],
  )).rows[0];
}

test("a refused description with its one attempt spent is repaired, and the run goes on when the repair is accepted", () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(await publishShortNoteKind(fixture), 201);
    const first = await contentDraftStep(fixture);
    const jobId = first.assignment.jobId;
    await fixture.pgDatabase.query(
      "update bakery.jobs set max_attempts = 1 where id = $1",
      [jobId],
    );
    const frozenPrompt = (first.assignment.input as { prompt: string }).prompt;

    const refused = await answer(
      first,
      "A note far longer than twenty characters.",
    );
    assert(refused.status === "failed", JSON.stringify(refused));
    await first.complete(refused);

    const queued = await queuedJob(fixture, jobId);
    assertEquals(queued.status, "queued");
    assert(queued.prompt.startsWith(frozenPrompt), queued.prompt);
    assert(queued.prompt.includes(KIND_REFUSAL), queued.prompt);

    const repair = await first.claim("agent.freeform");
    assertEquals(repair.assignment.jobId, jobId);
    const done = await answer(repair, "A short note.");
    assert(done.status === "completed", JSON.stringify(done));
    await repair.complete(done);
    assertEquals((await stepAfterJob(fixture, jobId)).jobStatus, "completed");
  }, { env: presetBudgetEnv }));

test(`after ${DOCUMENT_REPAIR_LIMIT} refused repairs the step fails with the last refusal as its error`, () =>
  withWorkerFixture(async (fixture) => {
    await expectJson(await publishShortNoteKind(fixture), 201);
    const first = await contentDraftStep(fixture);
    const jobId = first.assignment.jobId;
    await fixture.pgDatabase.query(
      "update bakery.jobs set max_attempts = 1 where id = $1",
      [jobId],
    );

    const lastAnswer =
      `Refused note number ${DOCUMENT_REPAIR_LIMIT} runs long.`;
    let step = first;
    for (let attempt = 0; attempt <= DOCUMENT_REPAIR_LIMIT; attempt++) {
      const refused = await answer(
        step,
        `Refused note number ${attempt} runs long.`,
      );
      assert(refused.status === "failed", JSON.stringify(refused));
      await step.complete(refused);
      if (attempt < DOCUMENT_REPAIR_LIMIT) {
        assertEquals((await queuedJob(fixture, jobId)).status, "queued");
        step = { ...first, ...await first.claim("agent.freeform") };
        assertEquals(step.assignment.jobId, jobId);
      }
    }

    await first.engine.findNext(first.runId, first.owner);
    const failed = await stepAfterJob(fixture, jobId);
    assertEquals(failed.jobStatus, "failed", JSON.stringify(failed));
    assertEquals(failed.stepStatus, "failed", JSON.stringify(failed));
    const error = failed.error as { code: string; detail: string };
    assertEquals(error.code, "FREEFORM_DOCUMENT_REFUSED");
    assert(error.detail.includes(KIND_REFUSAL), error.detail);
    assert(
      error.detail.endsWith(`the document has ${lastAnswer.length}.`),
      error.detail,
    );
  }, { env: presetBudgetEnv }));
