import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { PROBE_ABANDONED_REASON } from "../../apps/server/src/modules/execution/refused-file.ts";
import {
  refuseStagedVersions,
  settleStagedVersions,
} from "../../apps/server/src/modules/knowledge/staged-versions.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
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
    const { error } = await draftStep(fixture, held.assignment.jobId);
    assertEquals(error?.fileCheck, "refused");
    assert(
      String(error?.message).includes("text/markdown"),
      String(error?.message),
    );
  }, { env: presetBudgetEnv }));

async function postedDraft(fixture: WorkerFixture, files: 1 | 2) {
  await publishProbedDraftKind(fixture);
  const draft = await contentDraftStep(fixture);
  const outcome = await answer(draft, "A draft.");
  assert(outcome.status === "completed", JSON.stringify(outcome));
  if (files === 2) {
    const second = await draft.publish({
      idempotencyKey: `second:${draft.assignment.jobId}`,
      artifactType: "other",
      mediaType: "text/markdown",
      name: "second.md",
      bytes: new TextEncoder().encode("Another."),
      metadata: { source: "test", immutable: true },
    });
    (outcome.result as { artifacts: unknown[] }).artifacts.push(second);
  }
  await draft.engine.findNext(draft.runId, draft.owner);
  const staged = await fixture.pgDatabase.query<{ id: string }>(
    `select version.id from bakery.artifact_versions version
       join bakery.run_steps step on step.id = version.run_step_id
      where step.run_id = $1 and version.publication_status = 'staged'
      order by version.id`,
    [draft.runId],
  );
  assertEquals(staged.rows.length, files);
  return { ...draft, outcome, versionIds: staged.rows.map((row) => row.id) };
}

function probeSaveHeldAfterLocking(
  fixture: WorkerFixture,
  versionId: string,
  mediaType: string,
) {
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const saved = withPgTransaction(fixture.pgDatabase, async (transaction) => {
    const paused = {
      ...transaction,
      query: async (sql: string, values?: unknown[]) => {
        const result = await transaction.query(sql, values);
        if (sql.includes("for update of v, a")) {
          locked.resolve();
          await release.promise;
        }
        return result;
      },
    } as typeof transaction;
    return await settleStagedVersions(paused, {
      organizationId: fixture.organizationId,
      subject: { artifactVersionId: versionId },
      result: {
        status: "described",
        kind: "text",
        mediaType,
        byteLength: 8,
        lineCount: 1,
        utf8: true,
      },
    });
  });
  saved.catch(() => locked.resolve());
  return { locked: locked.promise, release: release.resolve, saved };
}

async function untilDoneOrBlocked(
  fixture: WorkerFixture,
  work: Promise<unknown>,
) {
  let done = false;
  work.then(() => done = true, () => done = true);
  for (let tries = 0; tries < 100 && !done; tries++) {
    const waiting = await fixture.pgDatabase.query<{ count: number }>(
      "select count(distinct pid)::int as count from pg_locks where not granted",
    );
    if (waiting.rows[0].count > 0) return "blocked";
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return done ? "done" : "neither";
}

const draftStep = async (fixture: WorkerFixture, jobId: string) =>
  (await fixture.pgDatabase.query<
    { status: string; error: Record<string, unknown> | null }
  >(
    `select step.status, step.error from bakery.jobs job
       join bakery.run_steps step on step.id = job.run_step_id
      where job.id = $1`,
    [jobId],
  )).rows[0];

Deno.test("a result posted while the probe answer is being saved completes the step (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await publishProbedDraftKind(fixture);
    const draft = await contentDraftStep(fixture);
    const outcome = await answer(draft, "A draft.");
    assert(outcome.status === "completed", JSON.stringify(outcome));
    await draft.engine.findNext(draft.runId, draft.owner);
    const staged = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.artifact_versions where organization_id = $1 and publication_status = 'staged'",
      [fixture.organizationId],
    );

    const probe = probeSaveHeldAfterLocking(
      fixture,
      staged.rows[0].id,
      "text/markdown",
    );
    await probe.locked;
    const posted = draft.complete(outcome);
    const meanwhile = await untilDoneOrBlocked(fixture, posted);
    probe.release();
    await Promise.all([probe.saved, posted]);

    assertEquals(meanwhile, "blocked");
    assertEquals(
      (await draftStep(fixture, draft.assignment.jobId)).status,
      "completed",
    );
  }, { env: presetBudgetEnv }));

for (
  const [mediaType, ends] of [
    ["text/markdown", "completed"],
    ["text/plain", "failed"],
  ]
) {
  Deno.test(`two probe answers saved at once for one step's two files leave it ${ends} (#446)`, () =>
    withWorkerFixture(async (fixture) => {
      const draft = await postedDraft(fixture, 2);
      await draft.complete(draft.outcome);
      const [one, two] = draft.versionIds;

      const first = probeSaveHeldAfterLocking(fixture, one, mediaType);
      await first.locked;
      const second = probeSaveHeldAfterLocking(fixture, two, mediaType);
      second.release();
      await untilDoneOrBlocked(fixture, second.saved);
      first.release();
      const saves = await Promise.allSettled([first.saved, second.saved]);

      assertEquals(
        saves.map((save) =>
          save.status === "fulfilled" ? "saved" : String(save.reason)
        ),
        ["saved", "saved"],
      );
      assertEquals(
        (await draftStep(fixture, draft.assignment.jobId)).status,
        ends,
      );
    }, { env: presetBudgetEnv }));
}

Deno.test("a step whose file check was given up says so in a sentence (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const draft = await postedDraft(fixture, 1);
    await draft.complete(draft.outcome);

    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        refuseStagedVersions(transaction, {
          organizationId: fixture.organizationId,
          subject: { artifactVersionId: draft.versionIds[0] },
          reason: PROBE_ABANDONED_REASON,
        }),
    );

    assertEquals((await draftStep(fixture, draft.assignment.jobId)).error, {
      code: "FREEFORM_FILE_PROBE_REFUSED",
      fileCheck: "probe-abandoned",
      message:
        "Bakery couldn't check the file this step saved, so the step failed. Send a message with Ask agent to start a new run.",
      retryable: false,
    });
    const read = await expectJson<
      { items: { stepKey: string; error: Record<string, unknown> | null }[] }
    >(
      await apiCall(fixture, fixture, "GET", `/v1/runs/${draft.runId}/steps`),
      200,
    );
    assertEquals(
      read.items.find((step) => step.stepKey === "draft")?.error?.fileCheck,
      "probe-abandoned",
    );
  }, { env: presetBudgetEnv }));
