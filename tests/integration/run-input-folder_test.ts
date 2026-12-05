import { assert, assertEquals } from "@std/assert";
import { open } from "node:fs/promises";
import {
  projectArtifactEntry,
  storageQueryOf,
} from "../../apps/server/src/modules/knowledge/storage-tree.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { join } from "node:path";
import { blobObjectKey } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { prepareHarnessContext } from "../../apps/worker/src/harness-context.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  attemptProofOf,
  WorkerApiClient,
} from "../../apps/worker/src/client.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { uploadBlob } from "../helpers/blob-upload.ts";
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
    more: { type: "uuid", required: false },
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

async function uploadFile(
  fixture: WorkerFixture,
  path: string,
  bytes: Uint8Array,
) {
  return await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: {
        path,
        mediaType: "text/plain",
        blobId: await uploadBlob(fixture, bytes),
      },
    }),
    200,
  );
}

async function withUploads(
  work: (fixture: WorkerFixture, storeRoot: string) => Promise<void>,
) {
  const root = await Deno.makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture((fixture) => work(fixture, root), {
      env: presetBudgetEnv,
      skillFileStore: store,
    });
  } finally {
    await Deno.remove(root, { recursive: true });
  }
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
  const { versionId, workflowId } = await publishWorkflow(
    fixture,
    fixture,
    "folder-input",
    definition,
  );
  const startRun = async (
    path: string,
    cookie = fixture.adminCookie,
    others: Record<string, string> = {},
  ) => {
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
          inputPaths: { docs: path, ...others },
        },
      },
    );
  };
  return { startRun, workflowId };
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
  const callWith = (
    tool: string,
    args: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    workerRequest(
      fixture,
      worker.credential,
      "/v1/session/call",
      { tool, arguments: args },
      { headers: { "x-session-credential": token, ...headers } },
    );
  const callAsAgent = (
    tool: string,
    id: string,
    others: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) => callWith(tool, { id, ...others }, headers);
  const answerTo = async <Result = string>(
    tool: string,
    id: string,
    others: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) =>
    await expectJson<{ outcome: string; result: Result }>(
      await callAsAgent(tool, id, others, headers),
      200,
    );
  const readAsAgent = async (id: string) => {
    const answer = await answerTo("storageFiles.content", id);
    assertEquals(answer.outcome, "allowed", JSON.stringify(answer));
    return atob(answer.result);
  };
  return { assignment, client, answerTo, callAsAgent, callWith, readAsAgent };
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
    const added = await putFile(fixture, `${folder}/added.txt`, "added later");
    await makeFolder(fixture, `${folder}/later`);
    const nested = await putFile(fixture, `${folder}/later/in.txt`, "later in");
    const own = await putFile(fixture, `${folder}/own.txt`, "written by run");
    await fixture.pgDatabase.query(
      "update bakery.storage_file_versions set run_id = $1 where entry_id = $2",
      [run.id, own.id],
    );

    await admitFirstStep(fixture, run.id);
    const { assignment, client, answerTo, callAsAgent, readAsAgent } =
      await claimStep(fixture);
    for (const id of [added.id, nested.id]) {
      const response = await callAsAgent("storageFiles.content", id);
      assertEquals(response.status, 404, await response.text());
    }
    assertEquals(await readAsAgent(own.id), "written by run");
    const reference = await fixture.pgDatabase.query<{ parent_id: string }>(
      "select parent_id from bakery.storage_entries where id = $1",
      [notes.id],
    );
    const listed = await answerTo(
      "storageFolderEntries.list",
      reference.rows[0]!.parent_id,
    );
    assertEquals(listed.outcome, "allowed", JSON.stringify(listed));
    const names = JSON.stringify(listed.result);
    assert(names.includes("notes.txt") && !names.includes("added.txt"), names);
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
    assertEquals(
      rows.map((row) => ({ ...row })).filter((row) => row.pinned),
      [{ pinned: true, versions: "1" }],
    );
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

Deno.test("folder names longer than a host allows still reach the step, each as its own file (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const deep = `${folder}/${"é".repeat(150)}`;
    await makeFolder(fixture, deep);
    const stem = "漢".repeat(100);
    await putFile(fixture, `${deep}/${stem}a.txt`, "first");
    await putFile(fixture, `${deep}/${stem}b.txt`, "second");
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await admitFirstStep(fixture, run.id);
    const { assignment, client } = await claimStep(fixture);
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
      const read: string[] = [];
      for (const file of assignment.contextInputs![0]!.files!) {
        read.push(await Deno.readTextFile(join(root, "context", file.path)));
      }
      assertEquals(read.sort(), ["first", "second"]);
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  }, { env: presetBudgetEnv }));

Deno.test("a folder larger than one response is delivered to the step through the worker client (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const body = (index: number) => String(index % 10).repeat(48_000);
    for (let index = 0; index < 17; index++) {
      await putFile(fixture, `${folder}/part-${index}.txt`, body(index));
    }
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await admitFirstStep(fixture, run.id);
    const { assignment, client } = await claimStep(fixture);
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
      assertEquals(
        await Deno.readTextFile(join(root, "context", "docs", "part-16.txt")),
        body(16),
      );
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  }, { env: presetBudgetEnv }));

Deno.test("uploaded files in a folder start a run, and a large one is read by range, on demand or whole (#446)", () =>
  withUploads(async (fixture) => {
    const { startRun } = await desk(fixture);
    await putFile(fixture, `${folder}/notes.txt`, "notes");
    const letters = (length: number) =>
      new Uint8Array(length).map((_, i) => 97 + i % 26);
    const middle = letters(2 * 1024 * 1024 + 7);
    await uploadFile(fixture, `${folder}/middle.txt`, middle);
    const bytes = letters(9 * 1024 * 1024 + 11);
    const big = await uploadFile(fixture, `${folder}/big.txt`, bytes);
    const sha256 = await sha256Bytes(bytes);
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await admitFirstStep(fixture, run.id);
    const { assignment, client } = await claimStep(fixture);
    const seed = async (onDemand: boolean) => {
      const root = await Deno.makeTempDir();
      try {
        const context = await prepareHarnessContext({
          assignment,
          attemptRoot: root,
          goal: "Read the reference files.",
          workDir: join(root, "work"),
          readAttemptContext: async (attemptId, proof) =>
            (await client.attemptContext(attemptId, proof)).value,
          readsLargeInputsOnDemand: onDemand,
        });
        assert(context.ok, JSON.stringify(context));
        const written = await Deno.readFile(
          join(root, "context", "docs", "big.txt"),
        ).catch(() => null);
        assertEquals(
          await sha256Bytes(
            await Deno.readFile(join(root, "context", "docs", "middle.txt")),
          ),
          await sha256Bytes(middle),
        );
        return { document: context.document!, written };
      } finally {
        await Deno.remove(root, { recursive: true });
      }
    };
    const recorded = async () =>
      (await fixture.pgDatabase.query<
        { entry_id: string; version_id: string; sha256: string }
      >(
        `select entry_id, version_id, sha256 from bakery.step_read_set
          where organization_id = $1 and attempt_id = $2 and pinned`,
        [fixture.organizationId, assignment.attemptId],
      )).rows;

    const onDemand = await seed(true);
    assertEquals(onDemand.written, null);
    const listed = onDemand.document.lazyInputs!;
    assertEquals(listed.map((input) => input.path), ["docs/big.txt"]);
    assertEquals(await recorded(), []);

    const proof = attemptProofOf(assignment)!;
    const slice = (await client.attemptContextRange(
      assignment.attemptId,
      proof,
      { versionId: listed[0].versionId, offset: 26, length: 5 },
    )).value;
    assertEquals(atob(slice.contentBase64), "abcde");
    assertEquals(slice.digest, sha256);
    assertEquals(await recorded(), [{
      entry_id: big.id,
      version_id: listed[0].versionId,
      sha256,
    }]);

    const whole = await seed(false);
    assertEquals(whole.document.lazyInputs, undefined);
    assertEquals(await sha256Bytes(whole.written!), sha256);
    assertEquals((await recorded()).length, 3);
  }));

async function growPinnedUploadSparsely(
  fixture: WorkerFixture,
  storeRoot: string,
  uploaded: Readonly<{ entryId: string; runId: string; sha256: string }>,
  tail: Readonly<{ offset: number; text: string }>,
) {
  const bytes = new TextEncoder().encode(tail.text);
  const sizeBytes = tail.offset + bytes.length;
  const object = await open(
    join(storeRoot, blobObjectKey(fixture.organizationId, uploaded.sha256)),
    "r+",
  );
  try {
    await object.write(bytes, 0, bytes.length, tail.offset);
  } finally {
    await object.close();
  }
  for (
    const statement of [
      "update bakery.blobs set size_bytes = $2 where organization_id = $1 and sha256 = $3",
      "update bakery.storage_file_versions set size_bytes = $2 where organization_id = $1 and sha256 = $3",
    ]
  ) {
    await fixture.pgDatabase.query(statement, [
      fixture.organizationId,
      sizeBytes,
      uploaded.sha256,
    ]);
  }
  await fixture.pgDatabase.query(
    `update bakery.run_input_folders
        set files = (
          select jsonb_agg(
            case when file->>'entryId' = $3
              then jsonb_set(file, '{sizeBytes}', to_jsonb($4::bigint))
              else file end)
            from jsonb_array_elements(files) file)
      where organization_id = $1 and run_id = $2`,
    [fixture.organizationId, uploaded.runId, uploaded.entryId, sizeBytes],
  );
  return sizeBytes;
}

Deno.test("a read past the first 2 GiB of a large uploaded file returns its bytes (#446)", () =>
  withUploads(async (fixture, storeRoot) => {
    const { startRun } = await desk(fixture);
    const bytes = new Uint8Array(9 * 1024 * 1024).fill(97);
    const big = await uploadFile(fixture, `${folder}/big.txt`, bytes);
    const sha256 = await sha256Bytes(bytes);
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await admitFirstStep(fixture, run.id);
    const { assignment, client } = await claimStep(fixture);
    const tail = { offset: 2 ** 31 + 26, text: "tail!" };
    const sizeBytes = await growPinnedUploadSparsely(fixture, storeRoot, {
      entryId: big.id,
      runId: run.id,
      sha256,
    }, tail);
    const proof = attemptProofOf(assignment)!;
    const context = (await client.attemptContext(assignment.attemptId, proof))
      .value;
    const listed = context.files!.find((file) => file.lazy)!;
    assertEquals(listed.sizeBytes, sizeBytes);
    const slice = (await client.attemptContextRange(
      assignment.attemptId,
      proof,
      { versionId: listed.fileVersionId, offset: tail.offset, length: 5 },
    )).value;
    assertEquals(atob(slice.contentBase64), tail.text);
    assertEquals(slice.sizeBytes, sizeBytes);
  }));

Deno.test("a folder past the file, size, depth or readiness bounds is refused with its reason and records nothing (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const refusedAs = async (path: string, reason: string) => {
      const response = await startRun(path);
      const text = await response.text();
      assertEquals(response.status, 422, text);
      assert(text.includes(reason), text);
    };
    const resize = (entryId: string, bytes: number) =>
      fixture.pgDatabase.query(
        "update bakery.storage_file_versions set size_bytes = $1 where entry_id = $2",
        [bytes, entryId],
      );

    const many = `${folder}/many`;
    await makeFolder(fixture, many);
    for (let index = 0; index < 201; index++) {
      await putFile(fixture, `${many}/${index}.txt`, "x");
    }
    await refusedAs(many, "input_storage_folder_too_large");

    const heavy = `${folder}/heavy`;
    await makeFolder(fixture, heavy);
    const one = await putFile(fixture, `${heavy}/one.txt`, "x");
    for (const name of ["two", "three", "four", "five"]) {
      const file = await putFile(fixture, `${heavy}/${name}.txt`, "x");
      await resize(file.id, 8 * 1024 * 1024);
    }
    await resize(one.id, 8 * 1024 * 1024);
    await refusedAs(heavy, "input_storage_folder_too_large");

    const halves = [`${folder}/left`, `${folder}/right`] as const;
    for (const half of halves) {
      await makeFolder(fixture, half);
      for (const name of ["one", "two", "three"]) {
        const file = await putFile(fixture, `${half}/${name}.txt`, "x");
        await resize(file.id, 6 * 1024 * 1024);
      }
    }
    const together = await startRun(halves[0], fixture.adminCookie, {
      more: halves[1],
    });
    const answer = await together.text();
    assertEquals(together.status, 422, answer);
    assert(answer.includes("input_storage_folder_too_large"), answer);

    const unready = `${folder}/unready`;
    await makeFolder(fixture, unready);
    const empty = await putFile(fixture, `${unready}/empty.txt`, "x");
    await fixture.pgDatabase.query(
      "update bakery.storage_entries set current_version_id = null where id = $1",
      [empty.id],
    );
    await refusedAs(unready, "input_storage_folder_file_not_ready");

    let deep = `${folder}/deep`;
    await makeFolder(fixture, deep);
    await putFile(fixture, `${deep}/top.txt`, "top");
    const top = deep;
    for (let level = 0; level < 65; level++) {
      deep = `${deep}/d`;
      await makeFolder(fixture, deep);
    }
    await putFile(fixture, `${deep}/bottom.txt`, "bottom");
    await refusedAs(top, "input_storage_folder_too_large");

    const stored = await fixture.pgDatabase.query<{ n: string }>(
      `select (select count(*) from bakery.run_input_folders
                where organization_id = $1)
            + (select count(*) from bakery.workflow_runs
                where organization_id = $1) as n`,
      [fixture.organizationId],
    );
    assertEquals(String(stored.rows[0]!.n), "0");
  }, { env: presetBudgetEnv }));

Deno.test("a step's file calls follow its read rules (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun, workflowId } = await desk(fixture);
    const notes = await putFile(fixture, `${folder}/notes.txt`, "first notes");
    await makeFolder(fixture, "/shared/apart");
    const outside = await putFile(
      fixture,
      "/shared/apart/outside.txt",
      "apart",
    );
    const out = "/shared/step-out";
    const outId = await makeFolder(fixture, out);
    const reference = await fixture.pgDatabase.query<{ parent_id: string }>(
      "select parent_id from bakery.storage_entries where id = $1",
      [notes.id],
    );
    for (const folderId of [outId, reference.rows[0]!.parent_id]) {
      const granted = await apiCall(
        fixture,
        fixture,
        "POST",
        "/v1/storage/agent-file-grants",
        {
          body: {
            workflowId,
            folderId,
            access: "write",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        },
      );
      assert(granted.ok, await granted.text());
    }
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await putFile(fixture, `${folder}/notes.txt`, "second", notes.version);
    const added = await putFile(fixture, `${folder}/added.txt`, "added later");
    const later = await makeFolder(fixture, `${folder}/later`);
    await putFile(fixture, `${folder}/later/in.txt`, "later in");
    await admitFirstStep(fixture, run.id);
    const { answerTo, callAsAgent, callWith, readAsAgent } = await claimStep(
      fixture,
    );

    const copies: [string, number][] = [[outside.id, 403], [added.id, 404]];
    for (const [id, status] of copies) {
      const response = await callAsAgent("storageEntries.copy", id, {
        destinationPath: `${out}/refused.txt`,
      });
      assertEquals(response.status, status, await response.text());
    }
    const versions = await fixture.pgDatabase.query<
      { id: string; version: string }
    >(
      "select id, version::text from bakery.storage_entries where id = any($1::uuid[])",
      [[added.id, later]],
    );
    for (const entry of versions.rows) {
      const response = await callAsAgent(
        "storageEntries.move",
        entry.id,
        { destinationPath: `${out}/moved-${entry.id}` },
        {
          "if-match": `"${entry.version}"`,
          "idempotency-key": crypto.randomUUID(),
        },
      );
      assertEquals(response.status, 404, await response.text());
    }

    const copied = await answerTo<{ id: string }>(
      "storageEntries.copy",
      notes.id,
      { destinationPath: `${out}/notes.txt` },
    );
    assertEquals(copied.outcome, "allowed", JSON.stringify(copied));
    assertEquals(await readAsAgent(copied.result.id), "first notes");
    const landed = await fixture.pgDatabase.query<{ name: string }>(
      "select name from bakery.storage_entries where parent_id = $1 order by name",
      [outId],
    );
    assertEquals(landed.rows.map((row) => row.name), ["notes.txt"]);

    const rewritten = await callWith(
      "storageFiles.put",
      {
        path: `${folder}/added.txt`,
        mediaType: "text/plain",
        content: btoa("rewritten by the step"),
      },
      {
        "if-match": `"${added.version}"`,
        "idempotency-key": crypto.randomUUID(),
      },
    );
    assertEquals(rewritten.status, 200, await rewritten.text());
    const revisions: Record<string, number>[] = [{ revision: 1 }, {}];
    for (const asked of revisions) {
      const response = await callAsAgent(
        "storageFiles.content",
        added.id,
        asked,
      );
      assertEquals(response.status, 404, await response.text());
    }
  }, { env: presetBudgetEnv }));

type Given = {
  documents: { name: string }[];
  folders: {
    path: string;
    files: {
      entryId: string;
      path: string;
      version: number;
      sizeBytes: number;
      state: string;
    }[];
  }[];
  documentsHidden: number;
  documentsGone: number;
};

type Uses = {
  items: {
    runId: string;
    inputName: string | null;
    folderPath: string | null;
    revision: number;
  }[];
  nextCursor: string | null;
};

async function givenTo(
  fixture: WorkerFixture,
  runId: string,
  cookie = fixture.adminCookie,
) {
  const step = await fixture.pgDatabase.query<{ step_key: string }>(
    `select step_key from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key like '%first'`,
    [fixture.organizationId, runId],
  );
  const given = await expectJson<Given>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/runs/${runId}/steps/${
        encodeURIComponent(step.rows[0]!.step_key)
      }/given`,
      { cookie },
    ),
    200,
  );
  return {
    folders: given.folders.map((held) => ({
      path: held.path,
      files: held.files.map((file) =>
        `${file.path} v${file.version} ${file.sizeBytes}b ${file.state}`
      ),
    })),
    documents: given.documents.map((document) => document.name),
    hidden: given.documentsHidden,
    gone: given.documentsGone,
  };
}

async function usesOf(
  fixture: WorkerFixture,
  entryId: string,
  options: { cookie?: string; query?: string } = {},
) {
  return await expectJson<Uses>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/files/${entryId}/uses${options.query ?? ""}`,
      { cookie: options.cookie ?? fixture.adminCookie },
    ),
    200,
  );
}

const through = (uses: Uses) =>
  uses.items.map((use) => [
    use.runId,
    use.revision,
    use.inputName,
    use.folderPath,
  ]);

async function restrict(fixture: WorkerFixture, folderId: string) {
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/storage/folders/${folderId}/restriction`,
      { body: { restricted: true } },
    ),
    200,
  );
}

Deno.test("what a step was given and a file's uses show a pinned folder's working files at the pinned versions, as far as the reader may see them (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const deep = await makeFolder(fixture, `${folder}/deep`);
    const notes = await putFile(fixture, `${folder}/notes.txt`, "first notes");
    const more = await putFile(fixture, `${folder}/deep/more.txt`, "more");
    const spare = await putFile(fixture, `${folder}/spare.txt`, "spare");
    const gone = await putFile(fixture, `${folder}/gone.txt`, "gone");
    const run = await expectJson<{ id: string }>(await startRun(folder), 201);
    await admitFirstStep(fixture, run.id);

    assertEquals(await givenTo(fixture, run.id), {
      folders: [{
        path: folder,
        files: [
          "deep/more.txt v1 4b as_given",
          "gone.txt v1 4b as_given",
          "notes.txt v1 11b as_given",
          "spare.txt v1 5b as_given",
        ],
      }],
      documents: [],
      hidden: 0,
      gone: 0,
    });

    await putFile(fixture, `${folder}/notes.txt`, "second", notes.version);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "DELETE",
        `/v1/storage/entries/${spare.id}`,
        { headers: { "if-match": `"${spare.version}"` } },
      ),
      200,
    );
    const purged = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/storage/entries/${gone.id}/purge`,
      { headers: { "if-match": `"${gone.version}"` } },
    );
    assertEquals(purged.status, 200, await purged.text());
    const second = await expectJson<{ id: string }>(
      await startRun(folder),
      201,
    );

    assertEquals(await givenTo(fixture, run.id), {
      folders: [{
        path: folder,
        files: [
          "deep/more.txt v1 4b as_given",
          "notes.txt v1 11b changed_since",
          "spare.txt v1 5b deleted_since",
        ],
      }],
      documents: [],
      hidden: 0,
      gone: 1,
    });
    assertEquals(through(await usesOf(fixture, notes.id)), [
      [second.id, 2, "docs", folder],
      [run.id, 1, "docs", folder],
    ]);
    const first = await usesOf(fixture, notes.id, { query: "?limit=1" });
    assert(first.nextCursor);
    const rest = await usesOf(fixture, notes.id, {
      query: `?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
    });
    assertEquals(
      [...through(first), ...through(rest)].map((use) => use[0]),
      [second.id, run.id],
    );
    assertEquals(rest.nextCursor, null);
    assertEquals(through(await usesOf(fixture, spare.id)), [
      [run.id, 1, "docs", folder],
    ]);

    const member = await addMember(fixture, "bob", "developer");
    await restrict(fixture, deep);
    const partly = await givenTo(fixture, run.id, member.cookie);
    assertEquals(partly.folders[0]!.files, [
      "notes.txt v1 11b changed_since",
      "spare.txt v1 5b deleted_since",
    ]);
    assertEquals([partly.hidden, partly.gone], [1, 1]);

    const reference = await fixture.pgDatabase.query<{ parent_id: string }>(
      "select parent_id from bakery.storage_entries where id = $1",
      [notes.id],
    );
    await restrict(fixture, reference.rows[0]!.parent_id);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${deep}/grants`,
        { body: { principalId: member.principalId, level: "view" } },
      ),
      201,
    );
    const closed = await givenTo(fixture, run.id, member.cookie);
    assertEquals([closed.folders, closed.hidden + closed.gone], [[], 4]);
    assertEquals(
      through(await usesOf(fixture, more.id, { cookie: member.cookie })),
      [
        [second.id, 1, "docs", null],
        [run.id, 1, "docs", null],
      ],
    );
  }, { env: presetBudgetEnv }));

Deno.test("a record file that came through a folder is listed in the folder, and on its own only when the run also named it (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { startRun } = await desk(fixture);
    const source = await putFile(fixture, `${folder}/seed.txt`, "seed");
    assert(source.id);
    const seeded = await expectJson<{ id: string }>(
      await startRun(folder),
      201,
    );
    const task = await fixture.pgDatabase.query<{ task_id: string }>(
      "select task_id from bakery.workflow_runs where id = $1",
      [seeded.id],
    );
    const artifactId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const bytes = new TextEncoder().encode("recorded");
    const sha = await sha256Bytes(bytes);
    await fixture.pgDatabase.query(
      `insert into bakery.artifacts
         (id, organization_id, task_id, artifact_type, name)
       values ($1, $2, $3, 'document', 'brief.txt')`,
      [artifactId, fixture.organizationId, task.rows[0]!.task_id],
    );
    await fixture.pgDatabase.query(
      `insert into bakery.artifact_versions
         (id, organization_id, artifact_id, task_id, author_id, revision,
          content, sha256, size_bytes, media_type, retention_class)
       values ($1, $2, $3, $4, $5, 1, $6, $7, $8, 'text/plain', 'evidence')`,
      [
        versionId,
        fixture.organizationId,
        artifactId,
        task.rows[0]!.task_id,
        fixture.principalId,
        bytes,
        sha,
        bytes.length,
      ],
    );
    await fixture.pgDatabase.query(
      "update bakery.artifacts set current_version_id = $1 where id = $2",
      [versionId, artifactId],
    );
    const entryId = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        projectArtifactEntry(storageQueryOf(transaction), {
          organizationId: fixture.organizationId,
          artifactId,
        }),
    );
    assert(entryId);
    const holder = await fixture.pgDatabase.query<{ path: string }>(
      `with recursive up as (
         select parent.id, parent.parent_id, parent.name, 0 as depth
           from bakery.storage_entries child
           join bakery.storage_entries parent on parent.id = child.parent_id
          where child.id = $1
         union all
         select above.id, above.parent_id, above.name, up.depth + 1
           from bakery.storage_entries above
           join up on above.id = up.parent_id
       )
       select '/' || string_agg(name, '/' order by depth desc) as path from up`,
      [entryId],
    );
    const path = holder.rows[0]!.path;
    const run = await expectJson<{ id: string }>(await startRun(path), 201);
    await admitFirstStep(fixture, run.id);

    assertEquals(await givenTo(fixture, run.id), {
      folders: [{ path, files: ["brief.txt v1 8b as_given"] }],
      documents: [],
      hidden: 0,
      gone: 0,
    });
    assertEquals(through(await usesOf(fixture, entryId)), [
      [run.id, 1, "docs", path],
    ]);

    await fixture.pgDatabase.query(
      `insert into bakery.run_input_paths
         (organization_id, run_id, input_name, storage_path, entry_id,
          artifact_id, artifact_version_id, sha256)
       values ($1, $2, 'brief', $3, $4, $5, $6, $7)`,
      [
        fixture.organizationId,
        run.id,
        `${path}/brief.txt`,
        entryId,
        artifactId,
        versionId,
        sha,
      ],
    );
    const both = await givenTo(fixture, run.id);
    assertEquals([both.documents, both.folders.length], [["brief.txt"], 1]);
    assertEquals(through(await usesOf(fixture, entryId)), [
      [run.id, 1, "brief", null],
    ]);
    const [pin] = (await claimStep(fixture)).assignment.contextInputs ?? [];
    assert(pin?.entryKind === "folder", JSON.stringify(pin));
    assertEquals(pin.files?.map((file) => [file.path, file.kind]), [
      ["docs/brief.txt", "document"],
    ]);
  }, { env: presetBudgetEnv }));
