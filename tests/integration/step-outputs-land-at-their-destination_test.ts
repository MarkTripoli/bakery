import { assert, assertEquals } from "@std/assert";
import { contentDraftStep } from "../helpers/claim-plan-step.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
} from "../helpers/fixed-coding-preset.ts";
import { type WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Draft = Awaited<ReturnType<typeof contentDraftStep>>;

const publishDraft = (draft: Draft, idempotencyKey: string, text: string) =>
  draft.publish({
    idempotencyKey,
    artifactType: "other",
    mediaType: "text/markdown",
    name: `${idempotencyKey}.md`,
    bytes: new TextEncoder().encode(text),
    metadata: {},
  });

async function taskOf(fixture: WorkerFixture, runId: string) {
  const found = await fixture.pgDatabase.query<{ task_id: string }>(
    "select task_id from bakery.workflow_runs where id = $1",
    [runId],
  );
  return found.rows[0].task_id;
}

async function taskFiles(fixture: WorkerFixture, taskId: string) {
  const found = await fixture.pgDatabase.query<
    { path: string; versions: number }
  >(
    `with recursive tree as (
       select id, artifact_id, ''::text as path
         from bakery.storage_entries
        where organization_id = $1 and system_key = $2
       union all
       select child.id, child.artifact_id,
              ltrim(tree.path || '/' || child.name, '/')
         from bakery.storage_entries child
         join tree on tree.id = child.parent_id
        where child.organization_id = $1
     )
     select tree.path,
            (select count(*)::int from bakery.artifact_versions version
              where version.organization_id = $1
                and version.artifact_id = tree.artifact_id) as versions
       from tree
      where tree.artifact_id is not null
      order by tree.path`,
    [fixture.organizationId, `task:${taskId}`],
  );
  return found.rows.map((row) => [row.path, row.versions] as const);
}

const briefPath = (runId: string) =>
  new RegExp(`^runs/${runId}/brief/task-brief-[^/]+\\.json$`);

Deno.test("a declared document is one named file in the task folder, versioned, beside the run's other output (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const draft = await contentDraftStep(fixture);
    const taskId = await taskOf(fixture, draft.runId);

    const first = await publishDraft(draft, "first", "First draft.");
    const retried = await publishDraft(draft, "retried", "First draft.");
    assertEquals(retried.versionId, first.versionId);
    const second = await publishDraft(draft, "second", "Second draft.");
    assertEquals(second.artifactId, first.artifactId);
    assert(second.versionId !== first.versionId);

    const files = await taskFiles(fixture, taskId);
    assertEquals(files.length, 2, JSON.stringify(files));
    assertEquals(files[0], ["draft.md", 2]);
    assert(briefPath(draft.runId).test(files[1][0]), files[1][0]);
  }, { env: presetBudgetEnv }));

Deno.test("a step never writes into a file a person made under the document's name (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const draft = await contentDraftStep(fixture);
    const taskId = await taskOf(fixture, draft.runId);
    const mine = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/artifacts", {
        body: { taskId, artifactType: "other", name: "draft.md" },
      }),
      201,
    );

    const published = await publishDraft(draft, "first", "First draft.");

    assert(published.artifactId !== mine.id);
    const files = await taskFiles(fixture, taskId);
    assertEquals(files.filter(([path]) => !path.startsWith("runs/")), [
      ["draft (Draft).md", 1],
      ["draft.md", 0],
    ]);
  }, { env: presetBudgetEnv }));
