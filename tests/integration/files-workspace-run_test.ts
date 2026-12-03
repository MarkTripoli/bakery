import { assert, assertEquals } from "@std/assert";
import { projectWorkspaceFoldersBackfill } from "../../apps/server/src/modules/knowledge/migrations/data/0413_project_workspace_folders.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type { WorkerResultRequest } from "../../apps/worker/src/types.ts";
import { readDatabaseConfig } from "../../packages/config/src/env.ts";
import { filesWorkspaceRevision } from "../../packages/contracts/src/workspace-contract.ts";
import {
  closeDatabase,
  closePgDatabase,
  openDatabase,
  openPgDatabase,
  withPgTransaction,
} from "../../packages/persistence/src/postgres.ts";
import { snapshotFolder } from "../../apps/server/src/modules/knowledge/storage-snapshots.ts";
import { captureStepWorkspace } from "../../apps/server/src/modules/work/files-workspaces.ts";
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
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";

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
  beforeResult: () => Promise<unknown> = () => Promise.resolve(),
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
  await beforeResult();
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
  return { folder, folderId, startRun, applicationId, versionId };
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

async function engineFor(
  fixture: WorkerFixture,
  runId: string,
  engineSteps = false,
) {
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
    ...(engineSteps
      ? {
        engineSteps: createArtifactPublishStepRunner({
          database: fixture.pgDatabase,
        }),
      }
      : {}),
  });
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    600_000,
  );
  assert(owner !== undefined);
  return { engine, owner };
}

async function takeOver(
  fixture: WorkerFixture,
  runId: string,
  stepKey: string,
  expectedStatus = 201,
) {
  const { rows: [run] } = await fixture.pgDatabase.query<{ taskId: string }>(
    'select task_id as "taskId" from bakery.workflow_runs where id = $1',
    [runId],
  );
  const { rows: [artifact] } = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
     values ($1, $2, 'brief', $3) returning id`,
    [fixture.organizationId, run!.taskId, `brief-${crypto.randomUUID()}`],
  );
  const { rows: [version] } = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions (
       organization_id, artifact_id, task_id, author_id, revision, content,
       sha256, size_bytes, media_type
     ) values ($1, $2, $3, $4, 1, $5, $6, 3, 'application/json') returning id`,
    [
      fixture.organizationId,
      artifact!.id,
      run!.taskId,
      fixture.principalId,
      new Uint8Array([1, 2, 3]),
      "ab".repeat(32),
    ],
  );
  const response = await apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/runs/${runId}/steps/${stepKey}/takeover`,
    {
      body: {
        mode: "complete",
        artifactId: artifact!.id,
        versionId: version!.id,
        reason: "Finished by hand.",
      },
    },
  );
  assertEquals(response.status, expectedStatus, await response.clone().text());
  return await response.json() as {
    code?: string;
    reason?: string;
  };
}

async function stepState(
  fixture: WorkerFixture,
  runId: string,
  stepKey: string,
) {
  const { rows: [step] } = await fixture.pgDatabase.query<
    { status: string; code: string | null; runStatus: string }
  >(
    `select step.status, step.error->>'code' as code, run.status as "runStatus"
       from bakery.run_steps step
       join bakery.workflow_runs run on run.id = step.run_id
      where step.run_id = $1 and step.step_key = $2`,
    [runId, stepKey],
  );
  assert(step);
  return step;
}

const trashFolder = (fixture: WorkerFixture, folderId: string) =>
  fixture.pgDatabase.query(
    "update bakery.storage_entries set trashed_at = now() where id = $1",
    [folderId],
  );

async function chainFiles(fixture: WorkerFixture, runId: string) {
  const described = [];
  for (const row of await chain(fixture, runId)) {
    described.push({
      step: row.step,
      files: (await snapshotFiles(fixture, row.revision)).map((file) =>
        file.path
      ),
    });
  }
  return described;
}

Deno.test("a step finished by hand captures the files workspace (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, startRun } = await studio(fixture);
    const run = await expectJson<{ id: string }>(await startRun(), 201);
    const { engine, owner } = await engineFor(fixture, run.id);
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await putFile(fixture, `${folder}/by-hand.txt`, "hand");
    await takeOver(fixture, run.id, key.stepKey);
    const described = await chainFiles(fixture, run.id);
    assertEquals(described.length, 2, JSON.stringify(described));
    assertEquals(described[1], { step: key.stepKey, files: ["by-hand.txt"] });
  }, { env: presetBudgetEnv }));

async function publishingRun(fixture: WorkerFixture) {
  const { folder, folderId, applicationId } = await studio(fixture);
  const publishing = {
    ...definition,
    name: "files-publish",
    steps: [
      briefStep("first", []),
      {
        id: "publish",
        needs: ["first"],
        uses: "artifact.publish",
        workspace: { name: "raw_footage", access: "write" },
        with: { artifact: "$step.first.artifact" },
      },
      {
        id: "approve",
        needs: ["publish"],
        uses: "human.approval",
        with: { prompt: "$workspace.raw_footage.revision" },
      },
    ],
  };
  const { versionId } = await publishWorkflow(
    fixture,
    fixture,
    "files-publish",
    publishing,
  );
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId,
        taskType: "maintenance",
        title: "Publish",
        description: "Publish.",
      },
    }),
    201,
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "5.00",
        inputs: {
          brief: {
            title: "Publish",
            description: "Publish.",
            taskType: "maintenance",
          },
        },
      },
    }),
    201,
  );
  const { engine, owner } = await engineFor(fixture, run.id, true);
  const worker = await registeredWorker(fixture, { slots: 1 });
  const first = await engine.findNext(run.id, owner);
  assert(first);
  assert((await engine.admit(first, owner)).jobId !== undefined);
  await writeThenCompleteBrief(fixture, worker, `${folder}/a.txt`);
  return { folder, folderId, run, engine, owner };
}

Deno.test("a writing step the engine settles captures the files workspace (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, run, engine, owner } = await publishingRun(fixture);
    await putFile(fixture, `${folder}/added-before-publish.txt`, "late");
    const publish = await engine.findNext(run.id, owner);
    assert(publish);
    await engine.admit(publish, owner);
    const described = await chainFiles(fixture, run.id);
    const last = described.at(-1)!;
    assertEquals(last.step, publish.stepKey, JSON.stringify(described));
    assert(
      last.files.includes("added-before-publish.txt"),
      JSON.stringify(described),
    );
  }, { env: presetBudgetEnv }));

Deno.test("a writing step the engine settles fails once its workspace folder was trashed (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId, run, engine, owner } = await publishingRun(fixture);
    const before = await chainFiles(fixture, run.id);
    await trashFolder(fixture, folderId);
    const publish = await engine.findNext(run.id, owner);
    assert(publish);
    await engine.admit(publish, owner);
    const step = await stepState(fixture, run.id, publish.stepKey);
    assertEquals(
      { status: step.status, code: step.code, runStatus: step.runStatus },
      {
        status: "failed",
        code: "WORKSPACE_FOLDER_TRASHED",
        runStatus: "failed",
      },
    );
    assertEquals(await chainFiles(fixture, run.id), before);
  }, { env: presetBudgetEnv }));

Deno.test("finishing a step by hand is refused once its workspace folder was trashed (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/notes.txt`, "first cut");
    const run = await expectJson<{ id: string }>(await startRun(), 201);
    const { engine, owner } = await engineFor(fixture, run.id);
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await trashFolder(fixture, folderId);
    const problem = await takeOver(fixture, run.id, key.stepKey, 409);
    assertEquals(problem.code, "STATE_CONFLICT", JSON.stringify(problem));
    assertEquals(problem.reason, "workspace_folder_trashed");
    assert(
      (await stepState(fixture, run.id, key.stepKey)).status !== "completed",
    );
    assertEquals(await chainFiles(fixture, run.id), [
      { step: null, files: ["notes.txt"] },
    ]);
  }, { env: presetBudgetEnv }));

Deno.test("a worker result fails the step once its workspace folder was trashed (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/notes.txt`, "first cut");
    const run = await expectJson<{ id: string }>(await startRun(), 201);
    const { engine, owner } = await engineFor(fixture, run.id);
    const worker = await registeredWorker(fixture, { slots: 1 });
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await writeThenCompleteBrief(
      fixture,
      worker,
      `${folder}/a.txt`,
      () => trashFolder(fixture, folderId),
    );
    const step = await stepState(fixture, run.id, key.stepKey);
    assertEquals(
      { status: step.status, code: step.code },
      { status: "failed", code: "WORKSPACE_FOLDER_TRASHED" },
    );
    assertEquals(await engine.findNext(run.id, owner), undefined);
    assertEquals(
      (await stepState(fixture, run.id, key.stepKey)).runStatus,
      "failed",
    );
    assertEquals(await chainFiles(fixture, run.id), [
      { step: null, files: ["notes.txt"] },
    ]);
  }, { env: presetBudgetEnv }));

Deno.test("starting a writing run needs access to every folder under the workspace (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, startRun } = await studio(fixture);
    const { id: innerId } = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
        body: { path: `${folder}/inner` },
      }),
      201,
    );
    await putFile(fixture, `${folder}/inner/inner.txt`, "inner");
    const member = await addMember(fixture, "dave", "developer");
    await expectJson(await startRun(member.cookie), 201);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${innerId}/restriction`,
        { body: { restricted: true } },
      ),
      200,
    );
    const problem = await expectJson<{ code: string }>(
      await startRun(member.cookie),
      409,
    );
    assertEquals(problem.code, "STATE_CONFLICT", JSON.stringify(problem));
  }, { env: presetBudgetEnv }));

Deno.test("purging a file removes it from every workspace snapshot (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/notes.txt`, "first cut");
    await putFile(fixture, `${folder}/keep.txt`, "keep");
    await expectJson(await startRun(), 201);
    const { rows: [entry] } = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.storage_entries where parent_id = $1 and name = 'notes.txt'",
      [folderId],
    );
    const purged = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/storage/entries/${entry!.id}/purge`,
      {},
    );
    assert(purged.status < 300, await purged.clone().text());
    await purged.body?.cancel();
    const pinned = await fixture.pgDatabase.query<{ path: string }>(
      "select path from bakery.storage_snapshot_files where organization_id = $1 order by path",
      [fixture.organizationId],
    );
    assertEquals(pinned.rows.map((row) => row.path), ["keep.txt"]);
  }, { env: presetBudgetEnv }));

const makeFolder = async (fixture: WorkerFixture, path: string) =>
  (await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
      body: { path },
    }),
    201,
  )).id;

const restrictFolder = async (fixture: WorkerFixture, id: string) => {
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/storage/folders/${id}/restriction`,
      { body: { restricted: true } },
    ),
    200,
  );
};

async function untilALockWaits(fixture: WorkerFixture) {
  for (let tries = 0; tries < 300; tries++) {
    const waiting = await fixture.pgDatabase.query<{ count: number }>(
      "select count(*)::integer as count from pg_locks where not granted",
    );
    if ((waiting.rows[0]?.count ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("no lock wait appeared");
}

async function whileFileIsHeld<T>(
  fixture: WorkerFixture,
  folderId: string,
  name: string,
  operation: () => Promise<T>,
  meanwhile: () => Promise<void>,
): Promise<T> {
  const database = openPgDatabase(
    readDatabaseConfig(Deno.env.toObject(), "owner").url,
    1,
  );
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    const holder = withPgTransaction(database, async (tx) => {
      await tx.query(
        "select id from bakery.storage_entries where parent_id = $1 and name = $2 for update",
        [folderId, name],
      );
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const running = operation();
    await untilALockWaits(fixture);
    await meanwhile();
    release.resolve();
    await holder;
    return await running;
  } finally {
    release.resolve();
    await closePgDatabase(database);
  }
}

const restrictedLateFolder = async (fixture: WorkerFixture, folder: string) => {
  const lateId = await makeFolder(fixture, `${folder}/late`);
  await restrictFolder(fixture, lateId);
  await putFile(fixture, `${folder}/late/secret.txt`, "late");
};

const pinnedPaths = async (fixture: WorkerFixture) =>
  (await fixture.pgDatabase.query<{ path: string }>(
    "select path from bakery.storage_snapshot_files where organization_id = $1 order by path",
    [fixture.organizationId],
  )).rows.map((row) => row.path);

Deno.test("finishing a step by hand is refused once the starter cannot open a folder in the workspace (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, startRun } = await studio(fixture);
    const privateId = await makeFolder(fixture, `${folder}/private`);
    await putFile(fixture, `${folder}/private/before.txt`, "before");
    const member = await addMember(fixture, "dave", "developer");
    const run = await expectJson<{ id: string }>(
      await startRun(member.cookie),
      201,
    );
    const { engine, owner } = await engineFor(fixture, run.id);
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await restrictFolder(fixture, privateId);
    await putFile(fixture, `${folder}/private/after.txt`, "after");
    const lateId = await makeFolder(fixture, `${folder}/late`);
    await restrictFolder(fixture, lateId);
    await putFile(fixture, `${folder}/late/secret.txt`, "late");
    const problem = await takeOver(fixture, run.id, key.stepKey, 409);
    assertEquals(problem.reason, "workspace_folder_not_permitted");
    assert(
      (await stepState(fixture, run.id, key.stepKey)).status !== "completed",
    );
    const described = await chainFiles(fixture, run.id);
    assertEquals(described, [{ step: null, files: ["private/before.txt"] }]);
    assertEquals(await pinnedPaths(fixture), ["private/before.txt"]);
  }, { env: presetBudgetEnv }));

Deno.test("purging a folder while a capture is open leaves no snapshot rows for its files (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId } = await studio(fixture);
    const sub = await makeFolder(fixture, `${folder}/sub`);
    await putFile(fixture, `${folder}/sub/inner.txt`, "one");
    await putFile(fixture, `${folder}/keep.txt`, "keep");
    const database = openPgDatabase(
      readDatabaseConfig(Deno.env.toObject(), "owner").url,
      1,
    );
    const taken = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const capture = withPgTransaction(database, async (tx) => {
        await snapshotFolder(tx, {
          organizationId: fixture.organizationId,
          folderId,
        });
        taken.resolve();
        await release.promise;
      });
      await taken.promise;
      const purge = apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/entries/${sub}/purge`,
        {},
      );
      await untilALockWaits(fixture);
      release.resolve();
      await capture;
      const response = await purge;
      assertEquals(response.status, 200, await response.clone().text());
      await response.body?.cancel();
      assertEquals(await pinnedPaths(fixture), ["keep.txt"]);
    } finally {
      release.resolve();
      await closePgDatabase(database);
    }
  }, { env: presetBudgetEnv }));

Deno.test("a capture waiting on a busy file checks the starter's access after it reads (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/keep.txt`, "keep");
    const member = await addMember(fixture, "jo", "developer");
    const run = await expectJson<{ id: string }>(
      await startRun(member.cookie),
      201,
    );
    const { engine, owner } = await engineFor(fixture, run.id);
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await whileFileIsHeld(
      fixture,
      folderId,
      "keep.txt",
      () => takeOver(fixture, run.id, key.stepKey, 409),
      () => restrictedLateFolder(fixture, folder),
    );
    assertEquals(await chainFiles(fixture, run.id), [
      { step: null, files: ["keep.txt"] },
    ]);
    assertEquals(await pinnedPaths(fixture), ["keep.txt"]);
  }, { env: presetBudgetEnv }));

Deno.test("a start waiting on a busy file checks the starter's access after it reads (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/keep.txt`, "keep");
    const member = await addMember(fixture, "kim", "developer");
    const response = await whileFileIsHeld(
      fixture,
      folderId,
      "keep.txt",
      () => startRun(member.cookie),
      () => restrictedLateFolder(fixture, folder),
    );
    const problem = await expectJson<{ code: string }>(response, 409);
    assertEquals(problem.code, "STATE_CONFLICT", JSON.stringify(problem));
    assertEquals(await pinnedPaths(fixture), []);
  }, { env: presetBudgetEnv }));

Deno.test("a file that arrives during a capture and is purged once the pins are written leaves no snapshot row (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, startRun } = await studio(fixture);
    await putFile(fixture, `${folder}/keep.txt`, "keep");
    const run = await expectJson<{ id: string }>(await startRun(), 201);
    const { engine, owner } = await engineFor(fixture, run.id);
    const key = await engine.findNext(run.id, owner);
    assert(key);
    assert((await engine.admit(key, owner)).jobId !== undefined);
    await putFile(fixture, `${folder}/changed.txt`, "changed");
    const { rows: [step] } = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.run_steps where run_id = $1 and step_key = $2",
      [run.id, key.stepKey],
    );
    const database = openPgDatabase(
      readDatabaseConfig(Deno.env.toObject(), "owner").url,
      1,
    );
    const purges: number[] = [];
    try {
      await withPgTransaction(database, async (tx) => {
        const hooked = {
          query: async (sql: string, args?: unknown[]) => {
            const result = await tx.query(sql, args as never);
            if (sql.includes("for share")) {
              await putFile(fixture, `${folder}/arrived.txt`, "arrived");
            }
            if (sql.includes("insert into bakery.storage_snapshot_files")) {
              const { rows: [entry] } = await fixture.pgDatabase.query<
                { id: string }
              >(
                "select id from bakery.storage_entries where parent_id = $1 and name = 'arrived.txt'",
                [folderId],
              );
              const purged = await apiCall(
                fixture,
                fixture,
                "POST",
                `/v1/storage/entries/${entry!.id}/purge`,
                {},
              );
              purges.push(purged.status);
              await purged.body?.cancel();
            }
            return result;
          },
        };
        await captureStepWorkspace(hooked as never, {
          organizationId: fixture.organizationId,
          runStepId: step!.id,
        });
      });
    } finally {
      await closePgDatabase(database);
    }
    assertEquals(purges, [200]);
    const pinned = await pinnedPaths(fixture);
    assert(pinned.includes("changed.txt"), JSON.stringify(pinned));
    assert(!pinned.includes("arrived.txt"), JSON.stringify(pinned));
  }, { env: presetBudgetEnv }));

Deno.test("an automation of a workflow that writes a project folder needs no repository (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId, versionId } = await studio(fixture);
    const elsewhere = {
      ...definition,
      name: "files-elsewhere",
      steps: [{
        id: "flow",
        steps: [{
          ...briefStep("first", []),
          workspace: { name: "no_such_folder", access: "write" },
        }],
      }],
    };
    const { versionId: elsewhereId } = await publishWorkflow(
      fixture,
      fixture,
      "files-elsewhere",
      elsewhere,
    );
    const automation = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/automations", {
        body: { slug: "footage", name: "Footage", description: "Footage." },
      }),
      201,
    );
    const create = (workflowVersionId: string) =>
      apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/automations/${automation.id}/versions`,
        {
          body: {
            trigger: { type: "schedule", cron: "0 3 * * *", timezone: "UTC" },
            workflowVersionId,
            inputs: {
              brief: {
                title: "Cut",
                description: "Cut.",
                taskType: "maintenance",
              },
            },
            applicationId,
            budgetLimitUsd: "5",
            brief: "Cut.",
            misfirePolicy: "coalesce",
            overlapPolicy: "skip",
          },
        },
      );
    await expectJson(await create(elsewhereId), 422);
    await expectJson(await create(versionId), 201);
  }, { env: presetBudgetEnv }));
