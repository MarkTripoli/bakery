import { assert, assertEquals } from "@std/assert";
import { projectWorkspaceFoldersBackfill } from "../../apps/server/src/modules/knowledge/migrations/data/0411_project_workspace_folders.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type { WorkerResultRequest } from "../../apps/worker/src/types.ts";
import { readDatabaseConfig } from "../../packages/config/src/env.ts";
import { filesWorkspaceRevision } from "../../packages/contracts/src/workspace-contract.ts";
import {
  closeDatabase,
  openDatabase,
} from "../../packages/persistence/src/postgres.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import { addMember } from "../helpers/run-requests.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const briefStep = (id: string, needs: string[]) => ({
  id,
  needs,
  uses: "task.brief",
  workspace: { name: "raw_footage", access: "write" },
  files: { write: ["outputs", "workspaces"] },
  with: { brief: "$input.brief" },
});

const definition = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "files-workspace",
  description: "Two steps write one files workspace.",
  inputs: { brief: { type: "TaskBrief", required: true } },
  steps: [{
    id: "flow",
    steps: [
      briefStep("first", []),
      briefStep("second", ["first"]),
      {
        id: "approve",
        needs: ["second"],
        uses: "human.approval",
        with: { prompt: "$workspace.raw_footage.revision" },
      },
    ],
  }],
};

type Worker = Awaited<ReturnType<typeof registeredWorker>>;

const putFile = async (
  fixture: WorkerFixture,
  path: string,
  content: string,
  ifMatch?: number,
) =>
  await expectJson<{ version: number }>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: { path, mediaType: "text/plain", content: btoa(content) },
      headers: ifMatch === undefined ? {} : { "if-match": `"${ifMatch}"` },
    }),
    200,
  );

async function writeThenCompleteBrief(
  fixture: WorkerFixture,
  worker: Worker,
  path: string,
) {
  const client = new WorkerApiClient({
    baseUrl: fixture.config.publicBaseUrl,
    credential: worker.credential,
    fetcher: async (input, init) =>
      await fixture.app.fetch(new Request(input, init)),
  });
  const session = {
    workerSessionId: worker.registration.workerSessionId,
    workerSessionGeneration: worker.registration.workerSessionGeneration,
  };
  const assignment = (await client.claim({
    claimKey: crypto.randomUUID(),
    workerHostId: worker.registration.workerHostId,
    capabilities: [...workerFixtureCapabilities],
    ...session,
  })).value;
  assert(assignment);
  const token = (assignment as { sessionCredential?: string })
    .sessionCredential;
  assert(token);
  const written = await expectJson<{ outcome: string }>(
    await workerRequest(
      fixture,
      worker.credential,
      "/v1/session/call",
      {
        tool: "storageFiles.put",
        arguments: { path, mediaType: "text/plain", content: btoa(path) },
      },
      { headers: { "x-session-credential": token } },
    ),
    200,
  );
  assertEquals(written.outcome, "allowed");
  const proof = {
    leaseToken: assignment.leaseToken,
    fence: String(assignment.fence),
    workerSessionId: session.workerSessionId,
    workerSessionGeneration: String(session.workerSessionGeneration),
  };
  const outcome = await executeTaskBrief(
    assignment,
    new AbortController().signal,
    async (request) =>
      await client.publishArtifact(assignment.attemptId, {
        ...proof,
        ...request,
      }),
  );
  assert(outcome.status === "completed", JSON.stringify(outcome));
  await client.postResult(
    assignment.attemptId,
    { ...proof, localSeq: "1", ...outcome } as unknown as WorkerResultRequest,
    crypto.randomUUID(),
  );
}

async function chain(fixture: WorkerFixture, runId: string) {
  return (await fixture.pgDatabase.query<
    { id: string; baseId: string | null; revision: string; step: string | null }
  >(
    `with recursive chain as (
       select r.*, 0 as position from bakery.workspace_revisions r
        where r.run_id = $1 and r.base_id is null
       union all
       select r.*, chain.position + 1 from bakery.workspace_revisions r
         join chain on r.base_id = chain.id
     )
     select chain.id, chain.base_id as "baseId", chain.revision,
            step.step_key as step
       from chain
       left join bakery.run_steps step on step.id = chain.run_step_id
      order by chain.position`,
    [runId],
  )).rows;
}

async function snapshotFiles(fixture: WorkerFixture, revision: string) {
  const entries = (await fixture.pgDatabase.query<
    { path: string; fileVersionId: string; sha256: string }
  >(
    `select path, file_version_id as "fileVersionId", sha256
       from bakery.storage_snapshot_files
      where organization_id = $1 and revision = $2
      order by path`,
    [fixture.organizationId, revision],
  )).rows;
  assertEquals(await filesWorkspaceRevision({ entries }), revision);
  return entries;
}

async function studio(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const slug = "video-studio";
  const { id: applicationId } = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/applications", {
      body: { slug, name: "Video studio", description: "Footage work." },
    }),
    201,
  );
  const folder = `/projects/${slug}/workspaces/raw_footage`;
  const { id: folderId } = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
      body: { path: folder },
    }),
    201,
  );
  const { versionId } = await publishWorkflow(
    fixture,
    fixture,
    "files-workspace",
    definition,
  );
  const startRun = async (cookie = fixture.adminCookie) => {
    const task = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        cookie,
        body: {
          applicationId,
          taskType: "maintenance",
          title: "Cut the footage",
          description: "Two passes over the raw footage.",
        },
      }),
      201,
    );
    return await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/tasks/${task.id}/runs`,
      {
        cookie,
        body: {
          workflowVersionId: versionId,
          executionMode: "cloud_only",
          budgetLimitUsd: "5.00",
          inputs: {
            brief: {
              title: "Cut the footage",
              description: "Two passes over the raw footage.",
              taskType: "maintenance",
            },
          },
        },
      },
    );
  };
  return { folder, folderId, startRun };
}

Deno.test("a project made before folders were created with it can hold a workspace after the backfill (#450)", () =>
  withWorkerFixture(async (fixture) => {
    await seedPresetRepository(fixture.pgDatabase, fixture, {});
    const { rows: [project] } = await fixture.pgDatabase.query<
      { slug: string }
    >(
      `select slug from bakery.applications application
        where organization_id = $1 and not exists (
          select 1 from bakery.storage_entries entry
           where entry.system_key =
             'project:' || application.id || ':workspaces')`,
      [fixture.organizationId],
    );
    assert(project);
    const createFolder = () =>
      apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
        body: { path: `/projects/${project.slug}/workspaces/raw_footage` },
      });
    await expectJson(await createFolder(), 404);

    const database = openDatabase(
      readDatabaseConfig(Deno.env.toObject(), "owner").url,
      1,
    );
    const connection = await database.reserve();
    try {
      assertEquals(
        await projectWorkspaceFoldersBackfill.run(connection, {
          maxBatches: 50,
        }),
        true,
      );
    } finally {
      connection.release();
      await closeDatabase(database);
    }

    await expectJson(await createFolder(), 201);
  }, { env: presetBudgetEnv }));

Deno.test("starting a run that writes a files workspace needs edit access to its folder (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId, startRun } = await studio(fixture);
    const member = await addMember(fixture, "bob", "developer");
    const folders = `/v1/storage/folders/${folderId}`;
    await expectJson(
      await apiCall(fixture, fixture, "POST", `${folders}/restriction`, {
        body: { restricted: true },
      }),
      200,
    );
    const grant = async (level: string) =>
      await expectJson(
        await apiCall(fixture, fixture, "POST", `${folders}/grants`, {
          body: { principalId: member.principalId, level },
        }),
        201,
      );
    const refused = async () => {
      const problem = await expectJson<{ code: string }>(
        await startRun(member.cookie),
        409,
      );
      assertEquals(problem.code, "STATE_CONFLICT", JSON.stringify(problem));
    };
    await refused();
    await grant("view");
    await refused();
    await grant("edit");
    await expectJson(await startRun(member.cookie), 201);
  }, { env: presetBudgetEnv }));

Deno.test("a run grows its files workspace chain by one folder snapshot per writing step, and keeps the pinned versions (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, startRun } = await studio(fixture);
    const notes = await putFile(fixture, `${folder}/notes.txt`, "first cut");
    const run = await expectJson<{ id: string }>(await startRun(), 201);
    const started = await chain(fixture, run.id);
    assertEquals(started.map((row) => row.step), [null]);
    assertEquals(
      (await snapshotFiles(fixture, started[0]!.revision)).map((f) => f.path),
      ["notes.txt"],
    );

    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
    });
    const owner = await engine.acquireEngineOwner(
      run.id,
      crypto.randomUUID(),
      60_000,
    );
    assert(owner !== undefined);
    const worker = await registeredWorker(fixture, { slots: 1 });
    for (const [step, name] of [["first", "a.txt"], ["second", "b.txt"]]) {
      const key = await engine.findNext(run.id, owner);
      assert(key);
      assert(key.stepKey.endsWith(step!), JSON.stringify(key));
      assert((await engine.admit(key, owner)).jobId !== undefined);
      await writeThenCompleteBrief(fixture, worker, `${folder}/${name}`);
    }

    const grown = await chain(fixture, run.id);
    assertEquals(
      grown.map((row) => row.step?.split("/").at(-1)?.split("#")[0] ?? null),
      [null, "flow.first", "flow.second"],
    );
    assertEquals(grown[1]!.baseId, grown[0]!.id);
    assertEquals(grown[2]!.baseId, grown[1]!.id);
    assertEquals(
      (await snapshotFiles(fixture, grown[2]!.revision)).map((f) => f.path),
      ["a.txt", "b.txt", "notes.txt"],
    );

    const approval = await engine.findNext(run.id, owner);
    assert(approval);
    const asked = (await fixture.pgDatabase.query<{ prompt: string }>(
      "select prompt from bakery.questions where organization_id = $1",
      [fixture.organizationId],
    )).rows;
    assertEquals(asked.map((row) => row.prompt), [grown[2]!.revision]);

    const {
      version: _version,
      customized: _customized,
      organizationUsedBytes: _used,
      organizationQuotaState: _state,
      ...settings
    } = await expectJson<Record<string, unknown>>(
      await apiCall(fixture, fixture, "GET", "/v1/storage/settings"),
      200,
    );
    await expectJson(
      await apiCall(fixture, fixture, "PUT", "/v1/storage/settings", {
        body: { ...settings, workingVersionsKept: 1 },
      }),
      200,
    );
    const pinned = (await snapshotFiles(fixture, grown[0]!.revision))[0]!;
    const second = await putFile(
      fixture,
      `${folder}/notes.txt`,
      "second cut",
      notes.version,
    );
    await putFile(fixture, `${folder}/notes.txt`, "third cut", second.version);
    const kept = (await fixture.pgDatabase.query<{ id: string }>(
      `select v.id from bakery.storage_file_versions v
         join bakery.storage_entries e on e.id = v.entry_id
        where v.organization_id = $1 and e.name = 'notes.txt'
        order by v.revision`,
      [fixture.organizationId],
    )).rows.map((row) => row.id);
    assertEquals(kept.length, 2);
    assertEquals(kept[0], pinned.fileVersionId);
  }, { env: presetBudgetEnv }));
