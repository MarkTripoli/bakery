import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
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

test("a declared document is one named file in the task folder, versioned, beside the run's other output (#446)", () =>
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

for (const artifactType of ["other", "plan"]) {
  test(`a step never writes into a file a person made under the document's name as ${artifactType} (#446)`, () =>
    withWorkerFixture(async (fixture) => {
      const draft = await contentDraftStep(fixture);
      const taskId = await taskOf(fixture, draft.runId);
      const mine = await expectJson<{ id: string }>(
        await apiCall(fixture, fixture, "POST", "/v1/artifacts", {
          body: { taskId, artifactType, name: "draft.md" },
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
}

test("a search hit in a run's output carries the run and step its folders stand for (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const draft = await contentDraftStep(fixture);
    await publishDraft(draft, "first", "First draft.");

    const found = await expectJson<{
      items: {
        folderNames: string[];
        folderRuns: {
          index: number;
          runFolder: string;
          runNumber: number | null;
          runStepKey: string | null;
        }[];
      }[];
    }>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        "/v1/files/search?query=task-brief",
      ),
      200,
    );

    const [hit] = found.items;
    assertEquals(
      hit.folderRuns.map((folder) => [
        hit.folderNames[folder.index],
        folder.runFolder,
        folder.runNumber,
        folder.runStepKey,
      ]),
      [
        ["runs", "runs", null, null],
        [draft.runId, "run", 1, null],
        ["brief", "step", null, "brief"],
      ],
    );
  }, { env: presetBudgetEnv }));

type Listed = Readonly<{
  items: readonly Readonly<{
    id: string;
    name: string;
    runFolder: string | null;
    runNumber: number | null;
    runStepKey: string | null;
  }>[];
  nextCursor: string | null;
}>;

async function entriesOf(
  fixture: WorkerFixture,
  folderId: string,
  limit: number,
) {
  const items: Listed["items"][number][] = [];
  let cursor: string | null = null;
  do {
    const page: Listed = await expectJson<Listed>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/folders/${folderId}/entries?limit=${limit}` +
          (cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`),
      ),
      200,
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

async function addEarlierRun(
  fixture: WorkerFixture,
  runId: string,
  runFolderId: string,
) {
  const earlier = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.workflow_runs
       select (jsonb_populate_record(
         null::bakery.workflow_runs,
         to_jsonb(run) || jsonb_build_object(
           'id', $2::uuid,
           'created_at', run.created_at - interval '1 hour',
           'status', 'canceled')
       )).*
       from bakery.workflow_runs run where run.id = $1`,
    [runId, earlier],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.storage_entries
       select (jsonb_populate_record(
         null::bakery.storage_entries,
         to_jsonb(folder) || jsonb_build_object(
           'id', gen_random_uuid(), 'name', $2::text, 'name_key', $2::text)
       )).*
       from bakery.storage_entries folder where folder.id = $1`,
    [runFolderId, earlier],
  );
  return earlier;
}

test("a task folder lists its documents above its runs, newest run first, named by run and step (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const draft = await contentDraftStep(fixture);
    const taskId = await taskOf(fixture, draft.runId);
    await publishDraft(draft, "first", "First draft.");
    const root = await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.storage_entries
        where organization_id = $1 and system_key = $2`,
      [fixture.organizationId, `task:${taskId}`],
    );

    const top = await entriesOf(fixture, root.rows[0].id, 1);
    assertEquals(top.map((entry) => [entry.name, entry.runFolder]), [
      ["attachments", null],
      ["draft.md", null],
      ["runs", "runs"],
    ]);

    const [current] = await entriesOf(fixture, top[2].id, 1);
    const earlier = await addEarlierRun(fixture, draft.runId, current.id);
    const runs = await entriesOf(fixture, top[2].id, 1);
    assertEquals(
      runs.map((entry) => [entry.name, entry.runFolder, entry.runNumber]),
      [[draft.runId, "run", 2], [earlier, "run", 1]],
    );

    const steps = await entriesOf(fixture, runs[0].id, 10);
    assertEquals(
      steps.map((entry) => [entry.runFolder, entry.runStepKey]),
      [["step", "brief"]],
    );
  }, { env: presetBudgetEnv }));
