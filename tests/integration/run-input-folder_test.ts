import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { prepareHarnessContext } from "../../apps/worker/src/harness-context.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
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

const definition = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "folder-input",
  description: "One step reads a folder of reference files.",
  inputs: {
    brief: { type: "TaskBrief", required: true },
    docs: { type: "uuid", required: true },
  },
  steps: [{
    id: "flow",
    steps: [
      {
        id: "first",
        needs: [],
        uses: "task.brief",
        files: { read: ["inputs", "project"] },
        inputs: [{ name: "docs", from: "$input.docs" }],
        with: { brief: "$input.brief" },
      },
      {
        id: "approve",
        needs: ["first"],
        uses: "human.approval",
        with: { prompt: "Done?" },
      },
    ],
  }],
};

const slug = "reference-desk";
const folder = `/projects/${slug}/workspaces/reference`;

async function makeFolder(fixture: WorkerFixture, path: string) {
  return (await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
      body: { path },
    }),
    201,
  )).id;
}

async function putFile(
  fixture: WorkerFixture,
  path: string,
  content: string,
  ifMatch?: number,
) {
  return await expectJson<{ id: string; version: number }>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: { path, mediaType: "text/plain", content: btoa(content) },
      headers: ifMatch === undefined ? {} : { "if-match": `"${ifMatch}"` },
    }),
    200,
  );
}

async function desk(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const { id: applicationId } = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/applications", {
      body: { slug, name: "Reference desk", description: "Reference files." },
    }),
    201,
  );
  await makeFolder(fixture, folder);
  const { versionId } = await publishWorkflow(
    fixture,
    fixture,
    "folder-input",
    definition,
  );
  const startRun = async (path: string, cookie = fixture.adminCookie) => {
    const task = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        cookie,
        body: {
          applicationId,
          taskType: "maintenance",
          title: "Read the reference",
          description: "Read every file.",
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
              title: "Read the reference",
              description: "Read every file.",
              taskType: "maintenance",
            },
          },
          inputPaths: { docs: path },
        },
      },
    );
  };
  return { startRun };
}

async function admitFirstStep(fixture: WorkerFixture, runId: string) {
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    600_000,
  );
  assert(owner !== undefined);
  const key = await engine.findNext(runId, owner);
  assert(key);
  assert((await engine.admit(key, owner)).jobId !== undefined);
}

async function claimStep(fixture: WorkerFixture) {
  const worker = await registeredWorker(fixture, { name: "folder-reader" });
  const client = new WorkerApiClient({
    baseUrl: fixture.config.publicBaseUrl,
    credential: worker.credential,
    fetcher: async (input, init) =>
      await fixture.app.fetch(new Request(input, init)),
  });
  const assignment = (await client.claim({
    claimKey: crypto.randomUUID(),
    workerHostId: worker.registration.workerHostId,
    capabilities: [...workerFixtureCapabilities],
    workerSessionId: worker.registration.workerSessionId,
    workerSessionGeneration: worker.registration.workerSessionGeneration,
  })).value;
  assert(assignment);
  const token = (assignment as { sessionCredential?: string })
    .sessionCredential;
  assert(token);
  const readAsAgent = async (id: string) => {
    const response = await workerRequest(
      fixture,
      worker.credential,
      "/v1/session/call",
      { tool: "storageFiles.content", arguments: { id } },
      { headers: { "x-session-credential": token } },
    );
    const answer = await expectJson<{ outcome: string; result: string }>(
      response,
      200,
    );
    assertEquals(answer.outcome, "allowed", JSON.stringify(answer));
    return atob(answer.result);
  };
  return { assignment, client, readAsAgent };
}

Deno.test("a folder input is frozen at admission: later edits and new files reach neither the context nor the step's reads (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    await makeFolder(fixture, `${folder}/deep`);
    const notes = await putFile(fixture, `${folder}/notes.txt`, "first notes");
    await putFile(fixture, `${folder}/deep/more.txt`, "first more");
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);

    await putFile(
      fixture,
      `${folder}/notes.txt`,
      "second notes",
      notes.version,
    );
    await putFile(fixture, `${folder}/added.txt`, "added later");

    await admitFirstStep(fixture, run.id);
    const { assignment, client, readAsAgent } = await claimStep(fixture);
    const [pin] = assignment.contextInputs ?? [];
    assert(pin?.entryKind === "folder", JSON.stringify(pin));
    assertEquals(pin.slot, "docs");
    assertEquals(pin.files?.map((file) => file.path), [
      "docs/deep/more.txt",
      "docs/notes.txt",
    ]);

    const root = await Deno.makeTempDir();
    try {
      const context = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Read the reference files.",
        workDir: join(root, "work"),
        readAttemptContext: async (attemptId, proof) =>
          (await client.attemptContext(attemptId, proof)).value,
      });
      assert(context.ok, JSON.stringify(context));
      const read = (path: string) =>
        Deno.readTextFile(join(root, "context", path));
      assertEquals(await read("docs/notes.txt"), "first notes");
      assertEquals(await read("docs/deep/more.txt"), "first more");
      assertEquals(
        [...Deno.readDirSync(join(root, "context", "docs"))]
          .map((entry) => entry.name).sort(),
        ["deep", "notes.txt"],
      );
    } finally {
      await Deno.remove(root, { recursive: true });
    }

    assertEquals(await readAsAgent(notes.id), "first notes");
    const { rows } = await fixture.pgDatabase.query<
      { pinned: boolean; versions: string }
    >(
      `select read.pinned, count(*)::text as versions
         from bakery.step_read_set read
         join bakery.storage_snapshot_files held
           on held.organization_id = read.organization_id
          and held.file_version_id = read.version_id
        where read.organization_id = $1 and read.attempt_id = $2
        group by read.pinned`,
      [fixture.organizationId, assignment.attemptId],
    );
    assertEquals(rows.map((row) => ({ ...row })), [
      { pinned: true, versions: "1" },
    ]);
    const stored = await fixture.pgDatabase.query<{ n: string }>(
      `select count(*)::text as n from bakery.run_input_folders
        where organization_id = $1 and run_id = $2`,
      [fixture.organizationId, run.id],
    );
    assertEquals(stored.rows[0]!.n, "1");
  }, { env: presetBudgetEnv }));

Deno.test("a folder input is refused when it is empty or holds a file the starter cannot read (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const refusedAs = async (response: Response, reason: string) => {
      const text = await response.text();
      assertEquals(response.status, 422, text);
      assert(text.includes(reason), text);
    };
    await refusedAs(await startRun(folder), "input_storage_folder_empty");

    await putFile(fixture, `${folder}/open.txt`, "open");
    const closed = await makeFolder(fixture, `${folder}/closed`);
    await putFile(fixture, `${folder}/closed/inside.txt`, "inside");
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${closed}/restriction`,
        { body: { restricted: true } },
      ),
      200,
    );
    const member = await addMember(fixture, "bob", "developer");
    await refusedAs(
      await startRun(folder, member.cookie),
      "input_storage_path_unavailable",
    );
    const runs = await fixture.pgDatabase.query<{ n: string }>(
      `select count(*)::text as n from bakery.run_input_folders
        where organization_id = $1`,
      [fixture.organizationId],
    );
    assertEquals(runs.rows[0]!.n, "0");
    await expectJson(await startRun(folder), 201);
  }, { env: presetBudgetEnv }));
