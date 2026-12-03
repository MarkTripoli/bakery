import { assert, assertEquals } from "@std/assert";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import type { WorkerResultRequest } from "../../apps/worker/src/types.ts";
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Choice = { agentId: string; name: string; state: string } | null;
type Defaults = { writer: Choice; reviewer: Choice; version: number };
type Preset = {
  id: string;
  availability: { status: string; reasons: string[] } | null;
};
type Agent = { agentId: string; versionId: string };

async function activeAgent(
  fixture: WorkerFixture,
  label: string,
): Promise<Agent> {
  const versionId = await seedFundedCodingAgent(fixture, fixture, label);
  const agentId = (await fixture.pgDatabase.query<{ agent_id: string }>(
    "select agent_id from bakery.agent_versions where id = $1",
    [versionId],
  )).rows[0]!.agent_id;
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/agents/${agentId}/activations`,
      { body: { versionId }, headers: { "if-match": '"1"' } },
    ),
    200,
  );
  return { agentId, versionId };
}

async function contentAvailability(fixture: WorkerFixture) {
  const page = await expectJson<{ items: Preset[] }>(
    await apiCall(fixture, fixture, "GET", "/v1/workflow-presets"),
    200,
  );
  assertEquals(
    page.items.filter((item) => item.availability !== null).map((item) =>
      item.id
    ),
    ["content-factory"],
  );
  return page.items.find((item) => item.id === "content-factory")!
    .availability!;
}

const defaults = async (fixture: WorkerFixture) =>
  await expectJson<Defaults>(
    await apiCall(fixture, fixture, "GET", "/v1/agent-defaults"),
    200,
  );

async function options(fixture: WorkerFixture, limit: number) {
  const items: NonNullable<Choice>[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: NonNullable<Choice>[]; nextCursor: string | null } =
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "GET",
          `/v1/agent-defaults/options?limit=${limit}${
            cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`
          }`,
        ),
        200,
      );
    assert(page.items.length <= limit);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

const agentName = async (fixture: WorkerFixture, agentId: string) =>
  (await fixture.pgDatabase.query<{ name: string }>(
    "select name from bakery.agent_definitions where id = $1",
    [agentId],
  )).rows[0]!.name;

const save = (
  fixture: WorkerFixture,
  writerAgentId: string | null,
  reviewerAgentId: string | null,
  version?: number,
) =>
  apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
    body: { writerAgentId, reviewerAgentId },
    headers: version === undefined ? {} : { "if-match": `"${version}"` },
  });

async function contentTask(
  fixture: WorkerFixture,
  applicationId: string,
  description = "Two paragraphs about upload retry for operators.",
) {
  return await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId,
        taskType: "maintenance",
        title: "Release note",
        description,
      },
    }),
    201,
  );
}

async function completeNextJob(fixture: WorkerFixture) {
  const worker = await registeredWorker(fixture, { slots: 1 });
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
  const proof = {
    leaseToken: assignment.leaseToken,
    fence: String(assignment.fence),
    workerSessionId: session.workerSessionId,
    workerSessionGeneration: String(session.workerSessionGeneration),
  };
  let versionId = "";
  const publish: Parameters<typeof executeTaskBrief>[2] = async (request) => {
    const reference = await client.publishArtifact(assignment.attemptId, {
      ...proof,
      ...request,
    });
    versionId = reference.versionId;
    return reference;
  };
  const outcome = assignment.action === "task.brief"
    ? await executeTaskBrief(assignment, new AbortController().signal, publish)
    : {
      status: "completed" as const,
      result: {
        sessionId: assignment.agentSessionId,
        status: "completed",
        artifacts: [
          await publish({
            idempotencyKey: `document:${assignment.jobId}`,
            artifactType: "other",
            mediaType: "text/markdown",
            name: `document-${assignment.jobId}.md`,
            bytes: new TextEncoder().encode("Upload retry is automatic."),
            metadata: { immutable: true },
          }),
        ],
      },
    };
  assert(outcome.status === "completed", JSON.stringify(outcome));
  await client.postResult(
    assignment.attemptId,
    { ...proof, localSeq: "1", ...outcome } as unknown as WorkerResultRequest,
    crypto.randomUUID(),
  );
  return { action: assignment.action, versionId };
}

async function completeBrief(fixture: WorkerFixture): Promise<string> {
  const done = await completeNextJob(fixture);
  assertEquals(done.action, "task.brief");
  return done.versionId;
}

const startContent = (fixture: WorkerFixture, taskId: string) =>
  apiCall(fixture, fixture, "POST", `/v1/tasks/${taskId}/runs`, {
    body: { presetId: "content-factory", executionMode: "cloud_only" },
  });

async function refusal(response: Response, status: number): Promise<string> {
  const body = await expectJson<{ error: { params?: { reason?: string } } }>(
    response,
    status,
  );
  return JSON.stringify(body);
}

Deno.test("a repository-free content run is admitted with the organization's default agents, and refused by name while one is missing or unusable", () =>
  withWorkerFixture(async (fixture) => {
    const { applicationId } = await seedPresetRepository(
      fixture.pgDatabase,
      fixture,
      {},
    );
    const writer = await activeAgent(fixture, "writer");
    const reviewer = await activeAgent(fixture, "reviewer");
    const task = await contentTask(fixture, applicationId);

    assertEquals(await defaults(fixture), {
      writer: null,
      reviewer: null,
      version: 0,
    });
    assertEquals((await contentAvailability(fixture)).reasons, [
      "default_writer_agent_unset",
      "default_reviewer_agent_unset",
    ]);
    assert(
      (await refusal(await startContent(fixture, task.id), 409)).includes(
        "default_writer_agent_unset",
      ),
    );

    await expectJson(await save(fixture, writer.agentId, null), 200);
    assert(
      (await refusal(await startContent(fixture, task.id), 409)).includes(
        "default_reviewer_agent_unset",
      ),
    );

    const empty = await contentTask(fixture, applicationId, "  ");
    await refusal(await save(fixture, writer.agentId, reviewer.agentId), 428);
    assert(
      (await refusal(
        await save(fixture, writer.agentId, crypto.randomUUID(), 1),
        422,
      )).includes("agent_unknown"),
    );
    const idle = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/agents", {
        body: { slug: "no-version", name: "No version", description: "Idle." },
      }),
      201,
    );
    assert(
      (await refusal(
        await save(fixture, writer.agentId, idle.id, 1),
        422,
      )).includes("agent_cannot_run_model"),
    );
    await refusal(
      await save(fixture, writer.agentId, reviewer.agentId, 7),
      412,
    );
    const saved = await expectJson<Defaults>(
      await save(fixture, writer.agentId, reviewer.agentId, 1),
      200,
    );
    assertEquals(
      [saved.writer?.state, saved.reviewer?.agentId, saved.version],
      ["ready", reviewer.agentId, 2],
    );
    assertEquals((await contentAvailability(fixture)).status, "ready");
    assert(
      (await refusal(await startContent(fixture, empty.id), 422)).includes(
        "brief_required",
      ),
    );

    const run = await expectJson<{ id: string }>(
      await startContent(fixture, task.id),
      201,
    );
    const snapshot = (await fixture.pgDatabase.query<{
      snapshot: {
        inputs: { brief: { description: string } };
        runtime: {
          document: { steps: { id: string; agentVersionId?: string }[] };
        };
      };
    }>(
      "select snapshot from bakery.workflow_runs where id = $1",
      [run.id],
    )).rows[0]!.snapshot;
    assert(
      snapshot.inputs.brief.description.includes("upload retry for operators"),
    );
    assertEquals(
      snapshot.runtime.document.steps.flatMap((step) =>
        step.agentVersionId === undefined
          ? []
          : [[step.id, step.agentVersionId]]
      ),
      [["draft", writer.versionId], ["review", reviewer.versionId]],
    );

    const loose = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          taskType: "content",
          title: "Newsletter",
          description: "One paragraph about the release for operators.",
        },
      }),
      201,
    );
    await expectJson(
      await apiCall(fixture, fixture, "POST", `/v1/tasks/${loose.id}/runs`, {
        body: {
          presetId: "content-factory",
          executionMode: "cloud_only",
          budgetLimitUsd: "5",
        },
      }),
      201,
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
    const briefKey = await engine.findNext(run.id, owner);
    assertEquals(briefKey?.stepKey, "brief");
    assert((await engine.admit(briefKey!, owner)).jobId !== undefined);
    const briefVersionId = await completeBrief(fixture);

    const draftKey = await engine.findNext(run.id, owner);
    assertEquals(draftKey?.stepKey, "draft");
    const draft = await engine.admit(draftKey!, owner);
    assert(draft.jobId !== undefined, JSON.stringify(draft));
    assertEquals(
      (await fixture.pgDatabase.query<
        { agent_version_id: string; artifact_version_id: string }
      >(
        `select job.agent_version_id, pin.artifact_version_id
           from bakery.jobs job
           join bakery.run_input_pins pin
             on pin.organization_id = job.organization_id and pin.run_id = $2
          where job.id = $1`,
        [draft.jobId, run.id],
      )).rows,
      [{
        agent_version_id: writer.versionId,
        artifact_version_id: briefVersionId,
      }],
    );

    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "PATCH",
        `/v1/agents/${reviewer.agentId}`,
        { body: { enabled: false }, headers: { "if-match": '"2"' } },
      ),
      200,
    );
    assertEquals((await defaults(fixture)).reviewer?.state, "turned_off");
    assertEquals(
      (await options(fixture, 1)).map((option) => [option.name, option.state])
        .sort(),
      [
        [await agentName(fixture, writer.agentId), "ready"],
        [await agentName(fixture, reviewer.agentId), "turned_off"],
        ["No version", "cannot_run_model"],
      ].sort(),
    );
    assertEquals((await contentAvailability(fixture)).reasons, [
      "default_reviewer_agent_unusable",
    ]);
    const next = await contentTask(fixture, applicationId);
    assert(
      (await refusal(await startContent(fixture, next.id), 409)).includes(
        "default_reviewer_agent_unusable",
      ),
    );
    await expectJson(await save(fixture, null, reviewer.agentId, 2), 200);
    await expectJson(await save(fixture, null, null, 3), 200);
    assert(
      (await refusal(
        await save(fixture, null, reviewer.agentId, 4),
        422,
      )).includes("agent_turned_off"),
    );
  }, { env: presetBudgetEnv }));

async function looseContentRun(fixture: WorkerFixture) {
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        taskType: "content",
        title: "Newsletter",
        description: "One paragraph about the release for operators.",
      },
    }),
    201,
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        presetId: "content-factory",
        executionMode: "cloud_only",
        budgetLimitUsd: "5",
      },
    }),
    201,
  );
  return { taskId: task.id, runId: run.id };
}

async function approveWait(fixture: WorkerFixture, taskId: string) {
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
}

async function storagePathOf(fixture: WorkerFixture, versionId: string) {
  const found = await expectJson<{ file: { path: string } }>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/file-versions/${versionId}`,
    ),
    200,
  );
  return found.file.path;
}

Deno.test("a content run of a task with no project files its documents under the No project folder and runs to publish", () =>
  withWorkerFixture(async (fixture) => {
    await seedPresetRepository(fixture.pgDatabase, fixture, {});
    const writer = await activeAgent(fixture, "writer");
    const reviewer = await activeAgent(fixture, "reviewer");
    await expectJson(
      await save(fixture, writer.agentId, reviewer.agentId),
      200,
    );
    const { taskId, runId } = await looseContentRun(fixture);
    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
      engineSteps: createArtifactPublishStepRunner({
        database: fixture.pgDatabase,
      }),
    });
    const owner = await engine.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      600_000,
    );
    assert(owner !== undefined);
    const admitNext = async (stepKey: string) => {
      const key = await engine.findNext(runId, owner);
      assertEquals(key?.stepKey, stepKey);
      await engine.admit(key!, owner);
    };
    for (const stepKey of ["brief", "draft", "review"]) {
      await admitNext(stepKey);
      const { versionId } = await completeNextJob(fixture);
      const path = await storagePathOf(fixture, versionId);
      assert(
        /^\/projects\/No project\/artifacts\/newsletter[^/]*\/[^/]+$/i.test(
          path,
        ),
        path,
      );
    }
    const approval = await engine.findNext(runId, owner);
    assertEquals(approval?.stepKey, "approve");
    await approveWait(fixture, taskId);
    assertEquals(await engine.completeApprovalWait(approval!, owner), true);
    await admitNext("publish");
    assertEquals(await engine.findNext(runId, owner), undefined);
    assertEquals(
      (await fixture.pgDatabase.query<{ step_key: string; status: string }>(
        "select step_key, status from bakery.run_steps where run_id = $1 order by position",
        [runId],
      )).rows.map((row) => [row.step_key, row.status]),
      ["brief", "draft", "review", "approve", "publish"].map((
        key,
      ) => [key, "completed"]),
    );
  }, { env: presetBudgetEnv }));

Deno.test("a repository's own agents win over the organization's default agents", () =>
  withWorkerFixture(async (fixture) => {
    const own = await activeAgent(fixture, "repository-writer");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      profileExtra: { agentBindings: { "agent.freeform": own.versionId } },
    });
    const writer = await activeAgent(fixture, "writer");
    const reviewer = await activeAgent(fixture, "reviewer");
    await expectJson(
      await save(fixture, writer.agentId, reviewer.agentId),
      200,
    );
    const task = await createPresetTask(fixture, fixture, repository, {
      taskType: "maintenance",
    });
    const run = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
        body: presetRunBody(repository, { presetId: "content-factory" }),
      }),
      201,
    );
    const frozen = JSON.stringify(
      (await fixture.pgDatabase.query<{ snapshot: unknown }>(
        "select snapshot from bakery.workflow_runs where id = $1",
        [run.id],
      )).rows[0]!.snapshot,
    );
    assertEquals(
      [own, writer, reviewer].map((agent) => frozen.includes(agent.versionId)),
      [true, false, false],
    );
  }, { env: presetBudgetEnv }));
