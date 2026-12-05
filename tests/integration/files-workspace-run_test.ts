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

async function claimStep(fixture: WorkerFixture, worker: Worker) {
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
  if (!assignment) return null;
  const token = (assignment as { sessionCredential?: string })
    .sessionCredential;
  assert(token);
  const call = (
    tool: string,
    args: Record<string, unknown>,
    ifMatch?: number,
  ) =>
    workerRequest(
      fixture,
      worker.credential,
      "/v1/session/call",
      { tool, arguments: args },
      {
        headers: {
          "x-session-credential": token,
          ...(ifMatch === undefined ? {} : { "if-match": `"${ifMatch}"` }),
        },
      },
    );
  const complete = async (
    beforeResult: () => Promise<unknown> = () => Promise.resolve(),
  ) => {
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
  };
  return { attemptId: assignment.attemptId, call, complete };
}

type Agent = NonNullable<Awaited<ReturnType<typeof claimStep>>>;

const putCall = (agent: Agent, path: string) =>
  agent.call("storageFiles.put", {
    path,
    mediaType: "text/plain",
    content: btoa(path),
  });

async function allowed<T = { id: string; version: number }>(
  response: Promise<Response>,
) {
  const answer = await expectJson<{ outcome: string; result: T }>(
    await response,
    200,
  );
  assertEquals(answer.outcome, "allowed", JSON.stringify(answer));
  return answer.result;
}

async function refusedFor(response: Promise<Response>, reason: string) {
  const problem = await expectJson<{ reason?: string }>(await response, 403);
  assertEquals(problem.reason, reason, JSON.stringify(problem));
}

async function writeThenCompleteBrief(
  fixture: WorkerFixture,
  worker: Worker,
  path: string,
  beforeResult?: () => Promise<unknown>,
) {
  const agent = await claimStep(fixture, worker);
  assert(agent);
  await allowed(putCall(agent, path));
  await agent.complete(beforeResult);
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

async function publishingRun(fixture: WorkerFixture, approved = true) {
  const { folder, folderId, applicationId } = await studio(fixture);
  const approve = {
    id: "approve",
    needs: ["first"],
    uses: "human.approval",
    with: { prompt: "$workspace.raw_footage.revision" },
  };
  const publishing = {
    ...definition,
    name: "files-publish",
    steps: [
      briefStep("first", []),
      ...(approved ? [approve] : []),
      {
        id: "publish",
        needs: [approved ? "approve" : "first"],
        uses: "artifact.publish",
        workspace: { name: "raw_footage", access: "write" },
        with: { artifact: "$step.first.artifact" },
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
  if (approved) await approveAsPerson(fixture, task.id, run.id, engine, owner);
  return { folder, folderId, applicationId, run, engine, owner, worker };
}

async function approveAsPerson(
  fixture: WorkerFixture,
  taskId: string,
  runId: string,
  engine: Awaited<ReturnType<typeof engineFor>>["engine"],
  owner: Awaited<ReturnType<typeof engineFor>>["owner"],
) {
  const approval = await engine.findNext(runId, owner);
  assertEquals(approval?.stepKey, "approve");
  const listed = await expectJson<
    { items: { id: string; version: number; status: string }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/approvals?taskId=${taskId}&limit=100`,
    ),
    200,
  );
  const open = listed.items.find((item) => item.status === "open");
  assert(open, JSON.stringify(listed));
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/approvals/${open.id}/decision`,
      { body: { decision: "approve", expectedVersion: open.version } },
    ),
    200,
  );
  assertEquals(await engine.completeApprovalWait(approval!, owner), true);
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

Deno.test("a writing step the engine settles adds no revision while another run's step holds the folder (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, applicationId, run, engine, owner, worker } =
      await publishingRun(fixture);
    await putFile(fixture, `${folder}/added-before-publish.txt`, "late");
    await queuedRun(fixture, applicationId, "holding-through-publish");
    await claimedRun(fixture, worker);
    const publish = await engine.findNext(run.id, owner);
    assert(publish);
    await engine.admit(publish, owner);
    assertEquals(
      (await stepState(fixture, run.id, publish.stepKey)).status,
      "completed",
    );
    const described = await chainFiles(fixture, run.id);
    assert(
      described.at(-1)!.step !== publish.stepKey,
      JSON.stringify(described),
    );
  }, { env: presetBudgetEnv }));

Deno.test("no run can take the folder while an engine-settled capture is open (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, applicationId, run, engine, owner, worker } =
      await publishingRun(fixture);
    await putFile(fixture, `${folder}/added-before-publish.txt`, "late");
    await queuedRun(fixture, applicationId, "claiming-mid-capture");
    const publish = await engine.findNext(run.id, owner);
    assert(publish);
    await whileFileIsHeld(
      fixture,
      folderId,
      "a.txt",
      () => engine.admit(publish, owner),
      async () => assertEquals(await claimStep(fixture, worker), null),
    );
    const described = await chainFiles(fixture, run.id);
    assertEquals(described.at(-1)!.step, publish.stepKey);
    assert(await claimStep(fixture, worker) !== null);
  }, { env: presetBudgetEnv }));

Deno.test("a publish with no person's approval fails and captures no files", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, run, engine, owner } = await publishingRun(fixture, false);
    const before = await chainFiles(fixture, run.id);
    await putFile(fixture, `${folder}/added-before-publish.txt`, "late");
    const publish = await engine.findNext(run.id, owner);
    assertEquals(publish?.stepKey, "publish");
    await engine.admit(publish!, owner);
    const step = await stepState(fixture, run.id, publish!.stepKey);
    assertEquals(
      { status: step.status, code: step.code, runStatus: step.runStatus },
      {
        status: "failed",
        code: "PUBLISH_NOT_APPROVED_BY_PERSON",
        runStatus: "failed",
      },
    );
    assertEquals(await chainFiles(fixture, run.id), before);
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

const editStep = (
  overrides: Record<string, unknown> = {},
) => ({
  id: "edit",
  needs: [],
  uses: "task.brief",
  workspace: { name: "raw_footage", access: "write" },
  with: { brief: "$input.brief" },
  ...overrides,
});

async function queuedRun(
  fixture: WorkerFixture,
  applicationId: string,
  name: string,
  step: Record<string, unknown> = editStep(),
) {
  const { versionId } = await publishWorkflow(fixture, fixture, name, {
    ...definition,
    name,
    steps: [step],
  });
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId,
        taskType: "maintenance",
        title: name,
        description: name,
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
          brief: { title: name, description: name, taskType: "maintenance" },
        },
      },
    }),
    201,
  );
  const { engine, owner } = await engineFor(fixture, run.id);
  const key = await engine.findNext(run.id, owner);
  assert(key);
  assert((await engine.admit(key, owner)).jobId !== undefined);
  return { runId: run.id, stepKey: key.stepKey };
}

async function runOfAttempt(fixture: WorkerFixture, attemptId: string) {
  const { rows: [found] } = await fixture.pgDatabase.query<{ runId: string }>(
    `select step.run_id as "runId"
       from bakery.job_attempts attempt
       join bakery.jobs job on job.id = attempt.job_id
       join bakery.run_steps step on step.id = job.run_step_id
      where attempt.id = $1`,
    [attemptId],
  );
  assert(found);
  return found.runId;
}

async function claimedRun(fixture: WorkerFixture, worker: Worker) {
  const agent = await claimStep(fixture, worker);
  assert(agent);
  return { agent, runId: await runOfAttempt(fixture, agent.attemptId) };
}

Deno.test("a writing step's session mounts its own files workspace and no other (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, applicationId } = await studio(fixture);
    const other = "/projects/video-studio/workspaces/proxies";
    await makeFolder(fixture, other);
    await queuedRun(fixture, applicationId, "mount-write");
    const worker = await registeredWorker(fixture, { slots: 1 });
    const { agent } = await claimedRun(fixture, worker);
    const draft = await allowed(putCall(agent, `${folder}/draft.txt`));
    await allowed(agent.call(
      "storageEntries.move",
      { id: draft.id, destinationPath: `${folder}/final.txt` },
      draft.version,
    ));
    await refusedFor(
      putCall(agent, `${other}/draft.txt`),
      "agent_file_grant_missing",
    );
  }, { env: presetBudgetEnv }));

Deno.test("a step's mount follows its declared access and files section (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, applicationId } = await studio(fixture);
    const other = "/projects/video-studio/workspaces/proxies";
    await makeFolder(fixture, other);
    const entry = async (path: string) => {
      await putFile(fixture, path, "kept");
      const { rows: [found] } = await fixture.pgDatabase.query<{ id: string }>(
        "select id from bakery.storage_entries where name = $1",
        [path.split("/").at(-1)],
      );
      return found!.id;
    };
    const mounted = await entry(`${folder}/mounted.txt`);
    const outside = await entry(`${other}/outside.txt`);
    const worker = await registeredWorker(fixture, { slots: 3 });
    const claimFor = async (name: string, step: Record<string, unknown>) => {
      await queuedRun(fixture, applicationId, name, step);
      return (await claimedRun(fixture, worker)).agent;
    };

    const reader = await claimFor(
      "mount-read",
      editStep({
        workspace: { name: "raw_footage", access: "read" },
        files: { read: ["inputs", "workspace"] },
      }),
    );
    await allowed(reader.call("storageFiles.content", { id: mounted }));
    await refusedFor(
      reader.call("storageFiles.content", { id: outside }),
      "agent_file_area_not_declared",
    );
    assert((await putCall(reader, `${folder}/no.txt`)).status !== 200);

    const outputsOnly = await claimFor(
      "mount-outputs-only",
      editStep({
        files: { read: ["inputs", "workspace"], write: ["outputs"] },
      }),
    );
    assert((await putCall(outputsOnly, `${folder}/no.txt`)).status !== 200);
    await outputsOnly.complete();

    const sealed = await claimFor(
      "mount-sealed",
      editStep({
        workspace: { name: "raw_footage", access: "read" },
        sealed: true,
      }),
    );
    assert(
      (await sealed.call("storageFiles.content", { id: mounted })).status !==
        200,
    );
  }, { env: presetBudgetEnv }));

Deno.test("one step at a time writes a project folder, across runs (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId } = await studio(fixture);
    await makeFolder(fixture, "/projects/video-studio/workspaces/proxies");
    const first = await queuedRun(fixture, applicationId, "writer-first");
    const second = await queuedRun(fixture, applicationId, "writer-second");
    const elsewhere = await queuedRun(
      fixture,
      applicationId,
      "writer-elsewhere",
      editStep({ workspace: { name: "proxies", access: "write" } }),
    );
    const reading = await queuedRun(
      fixture,
      applicationId,
      "reader",
      editStep({ workspace: { name: "raw_footage", access: "read" } }),
    );
    const worker = await registeredWorker(fixture, { slots: 4 });
    const holder = await claimedRun(fixture, worker);
    assertEquals(holder.runId, first.runId);
    assertEquals((await claimedRun(fixture, worker)).runId, elsewhere.runId);
    assertEquals((await claimedRun(fixture, worker)).runId, reading.runId);
    assertEquals(await claimStep(fixture, worker), null);
    await holder.agent.complete();
    assertEquals((await claimedRun(fixture, worker)).runId, second.runId);
  }, { env: presetBudgetEnv }));

Deno.test("a writer whose lease lapsed no longer holds the folder (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId } = await studio(fixture);
    await queuedRun(fixture, applicationId, "lapsing");
    const waiting = await queuedRun(fixture, applicationId, "waiting");
    const worker = await registeredWorker(fixture, { slots: 2 });
    const { agent } = await claimedRun(fixture, worker);
    assertEquals(await claimStep(fixture, worker), null);
    await fixture.pgDatabase.query(
      `update bakery.job_attempts
          set lease_expires_at = clock_timestamp() - interval '1 second'
        where id = $1`,
      [agent.attemptId],
    );
    assertEquals((await claimedRun(fixture, worker)).runId, waiting.runId);
  }, { env: presetBudgetEnv }));

async function within<T>(milliseconds: number, work: Promise<T>) {
  const timeout = Promise.withResolvers<"still waiting">();
  const timer = setTimeout(
    () => timeout.resolve("still waiting"),
    milliseconds,
  );
  try {
    return await Promise.race([work, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

Deno.test("two workers claiming at once cannot both take a folder (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId } = await studio(fixture);
    await queuedRun(fixture, applicationId, "racing-first");
    await queuedRun(fixture, applicationId, "racing-second");
    const one = await registeredWorker(fixture, { name: "one", slots: 1 });
    const two = await registeredWorker(fixture, { name: "two", slots: 1 });
    const database = openPgDatabase(
      readDatabaseConfig(Deno.env.toObject(), "owner").url,
      1,
    );
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const holder = withPgTransaction(database, async (tx) => {
        await tx.query("lock table bakery.domain_events in share mode");
        held.resolve();
        await release.promise;
      });
      await held.promise;
      const first = claimStep(fixture, one);
      await untilALockWaits(fixture);
      const second = claimStep(fixture, two);
      const answered = await within(30_000, second);
      release.resolve();
      await holder;
      await second;
      assert(await first);
      assertEquals(answered, null);
    } finally {
      release.resolve();
      await closePgDatabase(database);
    }
  }, { env: presetBudgetEnv }));

Deno.test("no other agent writes a folder while a run's step holds it (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { folder, folderId, applicationId } = await studio(fixture);
    const other = "/projects/video-studio/workspaces/proxies";
    await makeFolder(fixture, other);
    await queuedRun(fixture, applicationId, "holding");
    await queuedRun(
      fixture,
      applicationId,
      "sweeping",
      editStep({ workspace: undefined, files: { write: ["workspaces"] } }),
    );
    const worker = await registeredWorker(fixture, { slots: 2 });
    const holder = await claimedRun(fixture, worker);
    const sweeper = await claimedRun(fixture, worker);
    await refusedFor(
      putCall(sweeper.agent, `${folder}/sweep.txt`),
      "agent_file_workspace_held",
    );
    const { rows: [entry] } = await fixture.pgDatabase.query<
      { version: number }
    >(
      "select version::integer as version from bakery.storage_entries where id = $1",
      [folderId],
    );
    await refusedFor(
      sweeper.agent.call(
        "storageEntries.trash",
        { id: folderId },
        entry!.version,
      ),
      "agent_file_workspace_held",
    );
    await allowed(putCall(sweeper.agent, `${other}/sweep.txt`));
    await holder.agent.complete();
    await allowed(putCall(sweeper.agent, `${folder}/sweep.txt`));
  }, { env: presetBudgetEnv }));

Deno.test("a writing step cannot be finished by hand while another run's step holds its folder (#450)", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId } = await studio(fixture);
    await queuedRun(fixture, applicationId, "busy");
    const queued = await queuedRun(fixture, applicationId, "by-hand");
    const worker = await registeredWorker(fixture, { slots: 1 });
    const holder = await claimedRun(fixture, worker);
    const problem = await takeOver(fixture, queued.runId, queued.stepKey, 409);
    assertEquals(
      problem.reason,
      "workspace_folder_busy",
      JSON.stringify(problem),
    );
    await holder.agent.complete();
    await takeOver(fixture, queued.runId, queued.stepKey);
  }, { env: presetBudgetEnv }));
