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
import { documentRefusalPrompt } from "../../packages/persistence/src/attempts.ts";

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

test("a refused document's retry carries the server's refusal through real admission, and a second refusal replaces the first (#1992)", () =>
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
    assertEquals(occurrences(afterSecond.prompt, KIND_REFUSAL), 1);
    assertEquals((await rewrites(fixture, jobId)).length, 2);

    const third = await first.claim("agent.freeform");
    assertEquals(third.assignment.jobId, jobId);
    const done = await answer(third, "A short note.");
    assert(done.status === "completed", JSON.stringify(done));
  }, { env: presetBudgetEnv }));
