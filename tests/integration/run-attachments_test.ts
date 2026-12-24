import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";
import { readFile, rm } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { Buffer } from "node:buffer";
import { join } from "node:path";
import { prepareHarnessContext } from "../../apps/worker/src/harness-context.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { withRunAttachmentSlots } from "../../apps/server/src/modules/workflow-adapter/step-context-inputs.ts";
import { readRunInputPins } from "../../apps/server/src/modules/work/run-input-pins.ts";
import { readRunReferences } from "../../apps/server/src/modules/work/task-references.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { uploadBlob } from "../helpers/blob-upload.ts";
import {
  admitPresetRun,
  createCodingAgent,
  presetBilling,
  seedFundedCodingAgent,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { makeUpload } from "../helpers/local-skill-publication.ts";
import { seedProviderPricingSnapshot } from "../helpers/funded-model-job.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";

const definition = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "attached-files",
  description: "One step reads the files a person attached.",
  inputs: { brief: { type: "TaskBrief", required: true } },
  steps: [{
    id: "flow",
    steps: [
      {
        id: "first",
        needs: [],
        uses: "task.brief",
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

const brief = {
  title: "Read the notes",
  description: "Read what I attached.",
  taskType: "maintenance",
};

async function withBlobDesk(work: (fixture: WorkerFixture) => Promise<void>) {
  const root = await makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture(work, {
      env: presetBudgetEnv,
      skillFileStore: store,
    });
  } finally {
    await rm(root, { recursive: true });
  }
}

async function desk(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const { id: applicationId } = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/applications", {
      body: { slug: "notes-desk", name: "Notes desk", description: "Notes." },
    }),
    201,
  );
  const { versionId } = await publishWorkflow(
    fixture,
    fixture,
    "attached-files",
    definition,
  );
  const newTask = async () =>
    (await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId,
          taskType: brief.taskType,
          title: brief.title,
          description: brief.description,
        },
      }),
      201,
    )).id;
  const startRun = (taskId: string, attachmentVersionIds?: string[]) =>
    apiCall(fixture, fixture, "POST", `/v1/tasks/${taskId}/runs`, {
      body: {
        workflowVersionId: versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "5.00",
        inputs: { brief },
        attachmentVersionIds,
      },
    });
  return { newTask, startRun };
}

async function createArtifact(
  fixture: WorkerFixture,
  taskId: string,
  name: string,
  artifactType = "attachment",
) {
  return await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/artifacts", {
      body: { taskId, artifactType, name },
    }),
    201,
  );
}

async function publish(
  fixture: WorkerFixture,
  artifactId: string,
  blobId: string,
  ifMatch = 1,
) {
  return (await expectJson<{ id: string }>(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/artifacts/${artifactId}/versions`,
      {
        body: { contentType: "text/plain", blobId, metadata: {} },
        headers: { "if-match": `"${ifMatch}"` },
      },
    ),
    201,
  )).id;
}

async function admitAndClaim(fixture: WorkerFixture, runId: string) {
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
  const worker = await registeredWorker(fixture, { name: "note-reader" });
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
  return { assignment, client };
}

test("a run's first step is given the attached file versions it started with (#446)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const notes = new TextEncoder().encode("Ship the retry on Friday.");
    const artifact = await createArtifact(fixture, taskId, "meeting notes.txt");
    const versionId = await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, notes),
    );
    const run = await expectJson<{ id: string }>(
      await startRun(taskId, [versionId]),
      201,
    );
    await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, new TextEncoder().encode("Rewritten later.")),
      2,
    );

    const { assignment, client } = await admitAndClaim(fixture, run.id);
    assertEquals(
      assignment.contextInputs?.map((pin) => [pin.slot, pin.path, pin.digest]),
      [[
        "attachment-1",
        "attachment-1/meeting notes.txt",
        await sha256Bytes(notes),
      ]],
    );
    const root = await makeTempDir();
    try {
      const context = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Read what was attached.",
        workDir: join(root, "work"),
        readAttemptContext: async (attemptId, proof) =>
          (await client.attemptContext(attemptId, proof)).value,
      });
      assert(context.ok, JSON.stringify(context));
      assertEquals(
        await readFile(
          join(root, "context", "attachment-1", "meeting notes.txt"),
          "utf8",
        ),
        "Ship the retry on Friday.",
      );
    } finally {
      await rm(root, { recursive: true });
    }

    const job = (await fixture.pgDatabase.query<{ stepId: string }>(
      `select job.run_step_id as "stepId"
         from bakery.jobs job
        where job.id = $1`,
      [assignment.jobId],
    )).rows[0]!;
    const slotsFor = (runStepId: string, modelStep = false) =>
      withPgTransaction(
        fixture.pgDatabase,
        async (transaction) =>
          (await withRunAttachmentSlots(transaction, {
            organizationId: fixture.organizationId,
            runId: run.id,
            runStepId,
            modelStep,
            versionIds: [versionId],
            declared: [{ slot: "attachment-1", value: "declared" }],
          })).map((item) => item.slot),
      );
    assertEquals(await slotsFor(job.stepId), ["attachment-1", "attachment-2"]);
    assertEquals(await slotsFor(crypto.randomUUID()), ["attachment-1"]);
    assertEquals(await slotsFor(crypto.randomUUID(), true), [
      "attachment-1",
      "attachment-2",
    ]);
    const nearlyFull = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        withRunAttachmentSlots(transaction, {
          organizationId: fixture.organizationId,
          runId: run.id,
          runStepId: crypto.randomUUID(),
          modelStep: true,
          versionIds: [versionId, versionId, versionId],
          declared: Array.from(
            { length: 31 },
            (_, index) => ({ slot: `declared-${index}`, value: "declared" }),
          ),
        }),
    );
    assertEquals(nearlyFull.length, 32);
  }));

async function pinnedVersionIds(fixture: WorkerFixture, response: Response) {
  const run = await expectJson<{ id: string }>(response, 201);
  const pins = await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      readRunInputPins(transaction, fixture.organizationId, run.id),
  );
  return pins.map((pin) => pin.artifactVersionId);
}

test("a run started without attachment ids gives its first step the task's current attachment (#2352)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const notes = new TextEncoder().encode("Ship the retry on Friday.");
    const artifact = await createArtifact(fixture, taskId, "meeting notes.txt");
    await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, new TextEncoder().encode("First draft.")),
    );
    const versionId = await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, notes),
      2,
    );
    const other = await createArtifact(fixture, taskId, "plan.md", "other");
    await publish(
      fixture,
      other.id,
      await uploadBlob(fixture, new TextEncoder().encode("Not an attachment.")),
    );
    const run = await expectJson<{ id: string }>(
      await startRun(taskId),
      201,
    );

    const { assignment } = await admitAndClaim(fixture, run.id);
    assertEquals(
      assignment.contextInputs?.map((pin) => [pin.slot, pin.path, pin.digest]),
      [[
        "attachment-1",
        "attachment-1/meeting notes.txt",
        await sha256Bytes(notes),
      ]],
    );
    const pins = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        readRunInputPins(transaction, fixture.organizationId, run.id),
    );
    assertEquals(
      pins.map((pin) => [pin.artifactId, pin.artifactVersionId]),
      [[artifact.id, versionId]],
    );
  }));

test("a run started with an empty attachment list pins no task attachment (#2352)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const artifact = await createArtifact(fixture, taskId, "notes.txt");
    await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, new TextEncoder().encode("note")),
    );

    assertEquals(
      await pinnedVersionIds(fixture, await startRun(taskId, [])),
      [],
    );
  }));

test("a run started without attachment ids skips a task attachment over the file size limit (#2352)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const large = await uploadBlob(
      fixture,
      new Uint8Array(2 * 1_048_576).fill(99),
    );
    const big = await createArtifact(fixture, taskId, "big.txt");
    await publish(fixture, big.id, large);
    const small = await createArtifact(fixture, taskId, "small.txt");
    const smallVersion = await publish(
      fixture,
      small.id,
      await uploadBlob(fixture, new TextEncoder().encode("note")),
    );
    await expectJson(
      await apiCall(fixture, fixture, "PUT", "/v1/storage/settings", {
        body: {
          workingVersionsKept: 20,
          trashRetentionDays: 30,
          scratchRetentionDays: 30,
          maxFileBytes: 1_048_576,
          organizationQuotaBytes: 1_073_741_824,
          projectQuotaBytes: 1_073_741_824,
          personalQuotaBytes: 1_073_741_824,
        },
      }),
      200,
    );

    assertEquals(
      await pinnedVersionIds(fixture, await startRun(taskId)),
      [smallVersion],
    );
  }));

test("a run started without attachment ids leaves out what would pass the run's input limit (#2352)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const sevenMegabytes = await uploadBlob(
      fixture,
      new Uint8Array(7 * 1_048_576).fill(98),
    );
    const heavy: string[] = [];
    for (let index = 0; index < 5; index++) {
      const part = await createArtifact(fixture, taskId, `part-${index}.txt`);
      heavy.push(await publish(fixture, part.id, sevenMegabytes));
    }

    assertEquals(
      (await pinnedVersionIds(fixture, await startRun(taskId))).toSorted(),
      heavy.slice(0, 4).toSorted(),
    );
  }));

test("a run started without attachment ids lists a stored reference once (#2352)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const { applicationId } = (await fixture.pgDatabase.query<
      { applicationId: string }
    >(
      `select application_id as "applicationId" from bakery.tasks where id = $1`,
      [await newTask()],
    )).rows[0];
    const task = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId,
          taskType: brief.taskType,
          title: brief.title,
          description: "Read [ref:1].",
          references: referred,
        },
      }),
      201,
    );
    const run = await expectJson<{ id: string }>(
      await startRun(task.id),
      201,
    );
    const { assignment } = await admitAndClaim(fixture, run.id);

    assertEquals(assignment.contextInputs?.map((pin) => pin.path), [
      "attachment-1/ref-1 issue acme-storefront 88 (not read).md",
    ]);
  }));

test("a run start refuses attachments it cannot hand to a step and records nothing (#446)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const refusedAs = async (versionIds: string[], reason: string) => {
      const response = await startRun(taskId, versionIds);
      const text = await response.text();
      assertEquals(response.status, 422, text);
      assert(text.includes(reason), text);
    };
    const small = await uploadBlob(fixture, new TextEncoder().encode("note"));

    const elsewhere = await createArtifact(fixture, await newTask(), "a.txt");
    await refusedAs(
      [await publish(fixture, elsewhere.id, small)],
      "attachment_unavailable",
    );
    const document = await createArtifact(fixture, taskId, "b.txt", "other");
    await refusedAs(
      [await publish(fixture, document.id, small)],
      "attachment_unavailable",
    );
    await refusedAs([crypto.randomUUID()], "attachment_unavailable");
    const eleven = await startRun(
      taskId,
      Array.from({ length: 11 }, () => crypto.randomUUID()),
    );
    assertEquals(eleven.status, 400, await eleven.text());

    const sevenMegabytes = await uploadBlob(
      fixture,
      new Uint8Array(7 * 1_048_576).fill(98),
    );
    const heavy: string[] = [];
    for (let index = 0; index < 5; index++) {
      const part = await createArtifact(fixture, taskId, `part-${index}.txt`);
      heavy.push(await publish(fixture, part.id, sevenMegabytes));
    }
    await refusedAs(heavy, "attachments_too_large");

    const stored = await fixture.pgDatabase.query<{ n: string }>(
      `select count(*) as n from bakery.workflow_runs
        where organization_id = $1`,
      [fixture.organizationId],
    );
    assertEquals(String(stored.rows[0]!.n), "0");
    assertEquals((await startRun(taskId, heavy.slice(0, 4))).status, 201);
  }));

test("an attached file larger than one context response is read by range into the step (#446)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const bytes = new Uint8Array(9 * 1_048_576 + 5).fill(97);
    const artifact = await createArtifact(fixture, taskId, "big.txt");
    const versionId = await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, bytes),
    );
    const run = await expectJson<{ id: string }>(
      await startRun(taskId, [versionId]),
      201,
    );
    const { assignment, client } = await admitAndClaim(fixture, run.id);
    const root = await makeTempDir();
    try {
      const context = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Read what was attached.",
        workDir: join(root, "work"),
        readAttemptContext: async (attemptId, proof) =>
          (await client.attemptContext(attemptId, proof)).value,
      });
      assert(context.ok, JSON.stringify(context));
      const written = await readFile(
        join(root, "context", assignment.contextInputs![0]!.path),
      );
      assertEquals(await sha256Bytes(written), await sha256Bytes(bytes));
    } finally {
      await rm(root, { recursive: true });
    }
  }));

test("an attached file whose name is longer than a host allows still reaches the step (#446)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const long = "漢".repeat(100) + ".txt";
    const artifact = await createArtifact(fixture, taskId, long);
    const versionId = await publish(
      fixture,
      artifact.id,
      await uploadBlob(fixture, new TextEncoder().encode("note")),
    );
    const run = await expectJson<{ id: string }>(
      await startRun(taskId, [versionId]),
      201,
    );
    const { assignment, client } = await admitAndClaim(fixture, run.id);
    const path = assignment.contextInputs![0]!.path;
    const name = path.slice("attachment-1/".length);
    assert(Buffer.byteLength(name) <= 255, path);
    assert(name.startsWith("漢漢") && name.endsWith(".txt"), path);
    const root = await makeTempDir();
    try {
      const context = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Read what was attached.",
        workDir: join(root, "work"),
        readAttemptContext: async (attemptId, proof) =>
          (await client.attemptContext(attemptId, proof)).value,
      });
      assert(context.ok, JSON.stringify(context));
      assertEquals(
        await readFile(join(root, "context", path), "utf8"),
        "note",
      );
    } finally {
      await rm(root, { recursive: true });
    }
  }));

test("attachments follow the organization's file size limit (#446)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const taskId = await newTask();
    const large = await uploadBlob(
      fixture,
      new Uint8Array(2 * 1_048_576).fill(99),
    );
    const earlier = await createArtifact(fixture, taskId, "earlier.txt");
    const earlierVersion = await publish(fixture, earlier.id, large);
    await expectJson(
      await apiCall(fixture, fixture, "PUT", "/v1/storage/settings", {
        body: {
          workingVersionsKept: 20,
          trashRetentionDays: 30,
          scratchRetentionDays: 30,
          maxFileBytes: 1_048_576,
          organizationQuotaBytes: 1_073_741_824,
          projectQuotaBytes: 1_073_741_824,
          personalQuotaBytes: 1_073_741_824,
        },
      }),
      200,
    );
    const later = await createArtifact(fixture, taskId, "later.txt");
    const refused = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/artifacts/${later.id}/versions`,
      {
        body: { contentType: "text/plain", blobId: large, metadata: {} },
        headers: { "if-match": '"1"' },
      },
    );
    const refusal = await refused.text();
    assertEquals(refused.status, 422, refusal);
    assert(refusal.includes("storage-file-too-large"), refusal);
    const started = await startRun(taskId, [earlierVersion]);
    const text = await started.text();
    assertEquals(started.status, 422, text);
    assert(text.includes("attachment_too_large"), text);
  }));

const referred = [{ type: "github.issue", key: "acme/storefront#88" }];

test("a task's references reach the coding step as files and are named in its instructions (#1531)", () =>
  withBlobDesk(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "refs");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await expectJson<{ id: string; conversationId: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId: repository.applicationId,
          repositoryId: repository.repositoryId,
          repositoryProfileId: repository.profileId,
          taskType: "bug",
          title: "Fix the coupon",
          description: "Fix [ref:1].",
          references: referred,
        },
      }),
      201,
    );
    const [reference] = (await expectJson<{ items: { versionId: string }[] }>(
      await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/references`),
      200,
    )).items;
    const run = await expectJson<{ id: string; workflowVersionId: string }>(
      await startPresetRun(fixture, fixture, task, repository, {}),
      201,
    );
    const admitted = await admitPresetRun(fixture.pgDatabase, fixture, run);
    const job = (await fixture.pgDatabase.query<{
      pins: { path: string }[];
      input: string;
    }>(
      `select context_inputs as pins, to_jsonb(job)::text as input
         from bakery.jobs job where id = $1`,
      [admitted.implementJobId],
    )).rows[0];
    assertEquals(job.pins.map((pin) => pin.path), [
      "attachment-1/ref-1 issue acme-storefront 88 (not read).md",
    ]);
    assert(
      job.input.includes(
        "[ref:1] GitHub issue acme/storefront#88 https://github.com/acme/storefront/issues/88 (not read: only the address is known)",
      ),
      job.input,
    );

    const { principalId } = (await fixture.pgDatabase.query<
      { principalId: string }
    >(
      `update bakery.storage_entries entry set trashed_at = now()
         from bakery.artifact_versions version
        where version.id = $1 and entry.artifact_id = version.artifact_id
       returning version.author_id as "principalId"`,
      [reference.versionId],
    )).rows[0];
    const later = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        readRunReferences(transaction, {
          organizationId: fixture.organizationId,
          principalId,
          context: {} as ActionContext,
        }, task.id),
    );
    assertEquals(later.files, []);
    assert(later.notes?.includes("its file is not available"), later.notes!);
  }));

test("the worker can read the file a reference was stored as (#1531)", () =>
  withBlobDesk(async (fixture) => {
    const { newTask, startRun } = await desk(fixture);
    const donor = await newTask();
    const { applicationId } = (await fixture.pgDatabase.query<
      { applicationId: string }
    >(
      `select application_id as "applicationId" from bakery.tasks where id = $1`,
      [donor],
    )).rows[0];
    const task = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId,
          taskType: "maintenance",
          title: brief.title,
          description: "Read [ref:1].",
          references: referred,
        },
      }),
      201,
    );
    const run = await expectJson<{ id: string }>(
      await startRun(task.id, []),
      201,
    );
    const { assignment, client } = await admitAndClaim(fixture, run.id);
    const root = await makeTempDir();
    try {
      const context = await prepareHarnessContext({
        assignment,
        attemptRoot: root,
        goal: "Read what was referred to.",
        workDir: join(root, "work"),
        readAttemptContext: async (attemptId, proof) =>
          (await client.attemptContext(attemptId, proof)).value,
      });
      assert(context.ok, JSON.stringify(context));
      const [pin] = assignment.contextInputs ?? [];
      const text = await readFile(join(root, "context", pin.path), "utf8");
      assert(
        text.includes("https://github.com/acme/storefront/issues/88"),
        text,
      );
    } finally {
      await rm(root, { recursive: true });
    }
  }));

async function publishedSkill(
  fixture: WorkerFixture,
  name: string,
  revisions = 1,
) {
  const skill = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/skills", {
      body: { slug: name, name },
    }),
    201,
  );
  const versions: { id: string; digest: string; key: string }[] = [];
  for (let revision = 1; revision <= revisions; revision++) {
    const upload = await makeUpload([{
      path: "SKILL.md",
      content: new TextEncoder().encode(`# ${name} ${revision}`),
    }], { revision });
    const version = await expectJson<{ id: string }>(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/skills/${skill.id}/versions`,
        { body: upload },
      ),
      201,
    );
    versions.push({
      id: version.id,
      digest: upload.digest,
      key: `${skill.id}@${version.id}`,
    });
  }
  return { id: skill.id, name, versions };
}

test("a skill chosen for a task is pinned to the coding step for a person who may use it (#1531)", () =>
  withBlobDesk(async (fixture) => {
    const chosen = await publishedSkill(fixture, "release-notes", 2);
    const withdrawn = await publishedSkill(fixture, "house-style");
    const [older, newer] = chosen.versions;
    const billing = presetBilling("skills");
    await seedProviderPricingSnapshot(fixture.pgDatabase, { billing });
    const agent = await createCodingAgent(fixture, fixture, "skills", {
      harness: "codex",
      billing,
      skillBindings: { notes: older.id },
    });
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const newTask = (references: unknown[]) =>
      apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId: repository.applicationId,
          repositoryId: repository.repositoryId,
          repositoryProfileId: repository.profileId,
          taskType: "bug",
          title: "Write the notes",
          description: "Use [ref:1] and [ref:2].",
          references,
        },
      });
    const both = await newTask([
      { type: "skill", key: newer.key },
      { type: "skill", key: older.key },
    ]);
    assertEquals(both.status, 422, await both.text());

    const mine = await publishedSkill(fixture, "my-checklist");
    await fixture.pgDatabase.query(
      `update bakery.skills set scope = 'personal', owner_principal_id = $2
        where id = $1`,
      [mine.id, fixture.principalId],
    );
    const task = await expectJson<{ id: string; conversationId: string }>(
      await newTask([
        { type: "skill", key: newer.key },
        { type: "skill", key: withdrawn.versions[0].key },
        { type: "skill", key: mine.versions[0].key },
      ]),
      201,
    );
    const listed = (await expectJson<{ items: Record<string, unknown>[] }>(
      await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/references`),
      200,
    )).items;
    assertEquals(
      listed.map((item) => [
        item.status,
        item.label,
        item.state,
        item.href,
        item.versionId,
      ]),
      [chosen, withdrawn, mine].map((skill, index) => [
        "read",
        skill.name,
        index === 0 ? "v2" : "v1",
        `/library/skills/${skill.id}`,
        null,
      ]),
    );

    const { id: someoneElse } = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/principals", {
        body: { displayName: "Another keeper", role: "developer" },
      }),
      201,
    );
    await fixture.pgDatabase.query(
      `update bakery.skills set scope = 'personal', owner_principal_id = $2
        where id = $1`,
      [withdrawn.id, someoneElse],
    );
    const hidden = (await expectJson<{ items: Record<string, unknown>[] }>(
      await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/references`),
      200,
    )).items[1];
    assertEquals([hidden.label, hidden.title, hidden.state], [
      "Skill",
      null,
      null,
    ]);

    const unseen = await expectJson<{ id: string }>(
      await newTask([{ type: "skill", key: withdrawn.versions[0].key }]),
      201,
    );
    const mixed = await expectJson<{ id: string }>(
      await newTask([{ type: "skill", key: `${chosen.id}@${withdrawn.id}` }]),
      201,
    );
    for (const other of [unseen, mixed]) {
      const [item] = (await expectJson<{ items: Record<string, unknown>[] }>(
        await apiCall(
          fixture,
          fixture,
          "GET",
          `/v1/tasks/${other.id}/references`,
        ),
        200,
      )).items;
      assertEquals([item.status, item.title], ["not_found", null]);
    }

    const run = await expectJson<{ id: string; workflowVersionId: string }>(
      await startPresetRun(fixture, fixture, task, repository, {}),
      201,
    );
    const admitted = await admitPresetRun(fixture.pgDatabase, fixture, run);
    const [stored] = (await fixture.pgDatabase.query<{ pins: unknown }>(
      `select snapshot->'taskSkills' as pins from bakery.workflow_runs
        where id = $1`,
      [run.id],
    )).rows;
    assertEquals(
      (stored.pins as { replaces: string[] }[]).map((pin) => pin.replaces),
      [[older.id], []],
    );
    const jobs = (await fixture.pgDatabase.query<{
      id: string;
      action: string;
      pins: unknown;
      input: string;
    }>(
      `select job.id, job.action, job.skill_refs as pins,
              to_jsonb(job)::text as input
         from bakery.jobs job
         join bakery.run_steps step
           on step.organization_id = job.organization_id
          and step.id = job.run_step_id
        where step.run_id = $1`,
      [run.id],
    )).rows;
    const implement = jobs.find((job) => job.id === admitted.implementJobId)!;
    assertEquals(implement.pins, [
      { versionId: newer.id, digest: newer.digest },
      { versionId: mine.versions[0].id, digest: mine.versions[0].digest },
    ]);
    assert(implement.input.includes("A private skill"), implement.input);
    assert(!implement.input.includes("my-checklist"), implement.input);
    assert(
      implement.input.includes('Skill \\"release-notes\\", version 2'),
      implement.input,
    );
    assert(
      implement.input.includes("A skill that is not available to this run"),
      implement.input,
    );
    assert(!implement.input.includes("house-style"), implement.input);
    assertEquals(
      jobs.find((job) => job.action === "task.brief")!.pins,
      [],
    );
  }));
