import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import { resolveMemorySources } from "../../apps/server/src/modules/knowledge/memory-source-state.ts";
import type { WorkerResultRequest } from "../../apps/worker/src/types.ts";
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import { addMember } from "../helpers/run-requests.ts";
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
import { rolePermissions } from "../../apps/server/src/modules/auth/application/permissions.ts";

type Choice = {
  agentId: string;
  name: string;
  state: string;
  model: string | null;
  answersChat: boolean;
} | null;
type Defaults = {
  writer: Choice;
  reviewer: Choice;
  answering: Choice;
  answerer: Choice;
  version: number;
};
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
    ["content-factory", "video-factory"],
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
  answeringAgentId?: string | null,
) =>
  apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
    body: answeringAgentId === undefined
      ? { writerAgentId, reviewerAgentId }
      : { writerAgentId, reviewerAgentId, answeringAgentId },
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

async function completeNextJob(
  fixture: WorkerFixture,
  text = "Upload retry is automatic.",
) {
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
            bytes: new TextEncoder().encode(text),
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
  return {
    action: assignment.action,
    versionId,
    contextInputs: assignment.contextInputs ?? [],
  };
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

test("a repository-free content run is admitted with the organization's default agents, and refused by name while one is missing or unusable", () =>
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
      answering: null,
      answerer: null,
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
      [
        ["draft", writer.versionId],
        ["review", reviewer.versionId],
        ["revise", writer.versionId],
      ],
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
    const writerModel = (await fixture.pgDatabase.query<{ model: string }>(
      "select config->'billing'->>'model' as model from bakery.agent_versions where id = $1",
      [writer.versionId],
    )).rows[0]!.model;
    assertEquals(
      (await options(fixture, 1)).map((option) => [
        option.name,
        option.state,
        option.model,
      ])
        .sort(),
      [
        [await agentName(fixture, writer.agentId), "ready", writerModel],
        [await agentName(fixture, reviewer.agentId), "turned_off", null],
        ["No version", "cannot_run_model", null],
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

async function openApproval(
  fixture: WorkerFixture,
  taskId: string,
  cookie?: string,
) {
  const listed = await expectJson<
    { items: { id: string; version: number; status: string }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/approvals?taskId=${taskId}&limit=100`,
      { cookie },
    ),
    200,
  );
  const open = listed.items.find((item) => item.status === "open");
  assert(open, JSON.stringify(listed));
  return open;
}

const decide = (
  fixture: WorkerFixture,
  approval: { id: string; version: number },
  decision: "approve" | "request_changes" | "reject",
  cookie?: string,
) =>
  apiCall(fixture, fixture, "POST", `/v1/approvals/${approval.id}/decision`, {
    body: { decision, comment: "Seen.", expectedVersion: approval.version },
    cookie,
  });

async function approveWait(
  fixture: WorkerFixture,
  taskId: string,
  cookie?: string,
) {
  const open = await openApproval(fixture, taskId, cookie);
  await expectJson(await decide(fixture, open, "approve", cookie), 200);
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

test("the answering agent is chosen apart from the writer and reviewer, kept when a save leaves it out, and refused when unusable", () =>
  withWorkerFixture(async (fixture) => {
    const answerer = await activeAgent(fixture, "answerer");
    const writer = await activeAgent(fixture, "answer-writer");
    const first = await expectJson<Defaults>(
      await save(fixture, writer.agentId, null, undefined, answerer.agentId),
      200,
    );
    assertEquals(
      [first.writer?.agentId, first.answering?.agentId, first.answering?.state],
      [writer.agentId, answerer.agentId, "ready"],
    );
    const kept = await expectJson<Defaults>(
      await save(fixture, writer.agentId, null, first.version),
      200,
    );
    assertEquals(kept.answering?.agentId, answerer.agentId);
    assertEquals(kept.answerer?.agentId, answerer.agentId);
    assert(
      (await refusal(
        await save(
          fixture,
          writer.agentId,
          null,
          kept.version,
          crypto.randomUUID(),
        ),
        422,
      )).includes("agent_unknown"),
    );
    const codex = await activeAgent(fixture, "answer-codex");
    await fixture.pgDatabase.query(
      `update bakery.agent_versions
          set config = jsonb_set(config, '{harness}', '"codex"')
        where id = $1`,
      [codex.versionId],
    );
    assert(
      (await refusal(
        await save(fixture, writer.agentId, null, kept.version, codex.agentId),
        422,
      )).includes("agent_cannot_answer_chat"),
    );
    const listed = await options(fixture, 10);
    const listedCodex = listed.find((option) =>
      option.agentId === codex.agentId
    );
    assertEquals([listedCodex?.state, listedCodex?.answersChat], [
      "ready",
      false,
    ]);
    assertEquals(
      listed.find((option) => option.agentId === answerer.agentId)
        ?.answersChat,
      true,
    );
    assertEquals(
      (await defaults(fixture)).answering?.agentId,
      answerer.agentId,
    );
    const cleared = await expectJson<Defaults>(
      await save(fixture, writer.agentId, null, kept.version, null),
      200,
    );
    assertEquals(cleared.answering, null);
    assertEquals(cleared.answerer?.agentId, writer.agentId);
    assertEquals((await defaults(fixture)).answering, null);
    const codexWriter = await expectJson<Defaults>(
      await save(fixture, codex.agentId, null, cleared.version, null),
      200,
    );
    assertEquals(codexWriter.writer?.agentId, codex.agentId);
    assertEquals(codexWriter.answerer, null);
  }));

test("a content run of a task with no project files its documents under the No project folder and runs to publish", () =>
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
    for (
      const [stepKey, filed] of [
        ["brief", `runs/${runId}/brief/[^/]+`],
        ["draft", "draft\\.md"],
        ["review", "review\\.md"],
        ["revise", "revise\\.md"],
      ]
    ) {
      await admitNext(stepKey);
      const { versionId } = await completeNextJob(fixture);
      const path = await storagePathOf(fixture, versionId);
      assert(
        new RegExp(
          `^/projects/No project/artifacts/newsletter[^/]*/${filed}$`,
          "i",
        ).test(path),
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
      ["brief", "draft", "review", "revise", "approve", "publish"].map((
        key,
      ) => [key, "completed"]),
    );
  }, { env: presetBudgetEnv }));

test("a content run publishes the revised, approved draft as a document anyone who can read the task can open (#442)", () =>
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
    const words = {
      draft: "Upload retry is autmatic.",
      review: "Blocking: 'autmatic' is misspelt.",
      revise: "Upload retry is automatic.",
    };
    await admitNext("brief");
    await completeNextJob(fixture);
    const made: Record<string, Awaited<ReturnType<typeof completeNextJob>>> =
      {};
    for (const stepKey of ["draft", "review", "revise"] as const) {
      await admitNext(stepKey);
      made[stepKey] = await completeNextJob(fixture, words[stepKey]);
    }
    const digestOf = async (text: string) =>
      Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(text),
          ),
        ),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
    const handed = made.revise!.contextInputs as readonly {
      slot: string;
      digest: string;
    }[];
    assertEquals(
      handed.filter((input) => input.slot !== "brief").map((input) => [
        input.slot,
        input.digest,
      ]),
      [
        ["draft", await digestOf(words.draft)],
        ["review", await digestOf(words.review)],
      ],
    );

    const approval = await engine.findNext(runId, owner);
    assertEquals(approval?.stepKey, "approve");
    await approveWait(fixture, taskId);
    assertEquals(await engine.completeApprovalWait(approval!, owner), true);
    await admitNext("publish");
    assertEquals(await engine.findNext(runId, owner), undefined);

    const output = (await fixture.pgDatabase.query<
      { output: { artifact: { versionId: string } } }
    >(
      "select output from bakery.run_steps where run_id = $1 and step_key = 'publish'",
      [runId],
    )).rows[0]!.output;
    const published = output.artifact.versionId;
    assert(published !== made.revise!.versionId);
    const path = await storagePathOf(fixture, published);
    assert(
      /^\/projects\/No project\/artifacts\/newsletter-[^/]+\/Newsletter\.md$/
        .test(path),
      path,
    );
    const content = await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/artifact-versions/${published}/content`,
      { headers: { accept: "application/octet-stream" } },
    );
    assertEquals(content.status, 200);
    assertEquals(await content.text(), words.revise);
    const artifacts = await expectJson<{ items: { name: string }[] }>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/artifacts?taskId=${taskId}&limit=100`,
      ),
      200,
    );
    assertEquals(
      artifacts.items.filter((item) => item.name === "Newsletter.md").length,
      1,
    );

    const replay = await createArtifactPublishStepRunner({
      database: fixture.pgDatabase,
    }).run({
      organizationId: fixture.organizationId,
      runId,
      taskId,
      repositoryId: null,
      requestedBy: fixture.principalId,
      traceId: "trace-442-replay",
      stepKey: "publish",
      iteration: 0,
      action: "artifact.publish",
      input: {
        artifact: {
          artifactId: (await fixture.pgDatabase.query<{ artifact_id: string }>(
            "select artifact_id from bakery.artifact_versions where id = $1",
            [made.revise!.versionId],
          )).rows[0]!.artifact_id,
          versionId: made.revise!.versionId,
          sha256: (await fixture.pgDatabase.query<{ sha256: string }>(
            "select sha256 from bakery.artifact_versions where id = $1",
            [made.revise!.versionId],
          )).rows[0]!.sha256,
        },
      },
    });
    assertEquals(replay, { kind: "completed", output });
  }, { env: presetBudgetEnv }));

async function publishApprovedBy(
  fixture: WorkerFixture,
  approver: { cookie: string },
  beforePublish: (runId: string) => Promise<unknown> = () => Promise.resolve(),
) {
  const as = { cookie: approver.cookie };
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      ...as,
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
      ...as,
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
    engineSteps: createArtifactPublishStepRunner({
      database: fixture.pgDatabase,
    }),
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    600_000,
  );
  assert(owner !== undefined);
  for (const stepKey of ["brief", "draft", "review", "revise"]) {
    const key = await engine.findNext(run.id, owner);
    assertEquals(key?.stepKey, stepKey);
    await engine.admit(key!, owner);
    await completeNextJob(fixture, "Upload retry is automatic.");
  }
  const approval = await engine.findNext(run.id, owner);
  assertEquals(approval?.stepKey, "approve");
  const listed = await expectJson<
    { items: { id: string; version: number; status: string }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/approvals?taskId=${task.id}&limit=100`,
      as,
    ),
    200,
  );
  const open = listed.items.find((item) => item.status === "open")!;
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/approvals/${open.id}/decision`,
      {
        ...as,
        body: { decision: "approve", expectedVersion: open.version },
      },
    ),
    200,
  );
  assertEquals(await engine.completeApprovalWait(approval!, owner), true);
  const publish = await engine.findNext(run.id, owner);
  assertEquals(publish?.stepKey, "publish");
  await beforePublish(run.id);
  await engine.admit(publish!, owner);
  const step = (await fixture.pgDatabase.query<
    { status: string; error: { code: string; message: string } }
  >(
    "select status, error from bakery.run_steps where run_id = $1 and step_key = 'publish'",
    [run.id],
  )).rows[0]!;
  const runStatus = (await fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.workflow_runs where id = $1",
    [run.id],
  )).rows[0]!.status;
  const documents = (await fixture.pgDatabase.query(
    "select 1 from bakery.artifacts where task_id = $1 and name = 'Newsletter.md'",
    [task.id],
  )).rows.length;
  return { step, runStatus, documents, taskId: task.id, runId: run.id };
}

async function failedContentTask(fixture: WorkerFixture) {
  const approver = await contentDesk(fixture);
  const roleId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.organization_roles
       (id, organization_id, key, name, permissions, created_by_principal_id)
     values ($1, $2, 'no-saves', 'Developer without saves', $3::text[], $4)`,
    [
      roleId,
      fixture.organizationId,
      rolePermissions.developer.filter((permission) =>
        permission !== "artifactVersion:write"
      ),
      fixture.principalId,
    ],
  );
  await fixture.pgDatabase.query(
    `update bakery.organization_memberships
        set role = 'guest', custom_role_id = $3
      where organization_id = $1 and principal_id = $2`,
    [fixture.organizationId, approver.principalId, roleId],
  );
  const outcome = await publishApprovedBy(fixture, approver);
  assertEquals(outcome.runStatus, "failed");
  return outcome;
}

const taskRow = async (fixture: WorkerFixture, taskId: string) =>
  (await fixture.pgDatabase.query<
    { status: string; current_run_id: string | null }
  >(
    "select status, current_run_id from bakery.tasks where id = $1",
    [taskId],
  )).rows[0]!;

test("a task whose current run failed starts a new run, and only once (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const failed = await failedContentTask(fixture);
    assertEquals(
      (await taskRow(fixture, failed.taskId)).current_run_id,
      failed.runId,
    );
    const next = await expectJson<{ id: string; taskId: string }>(
      await startContentRun(fixture, failed.taskId),
      201,
    );
    assert(next.id !== failed.runId);
    assertEquals(
      (await taskRow(fixture, failed.taskId)).current_run_id,
      next.id,
    );
    const again = await expectJson<{ reason: string }>(
      await startContentRun(fixture, failed.taskId),
      409,
    );
    assertEquals(again.reason, "task_not_startable");
  }, { env: presetBudgetEnv }));

test("a task whose current run was canceled starts a new run, and only once (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const failed = await failedContentTask(fixture);
    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'canceled' where id = $1",
      [failed.runId],
    );
    await fixture.pgDatabase.query(
      "update bakery.tasks set status = 'canceled' where id = $1",
      [failed.taskId],
    );
    const next = await expectJson<{ id: string }>(
      await startContentRun(fixture, failed.taskId),
      201,
    );
    assertEquals(
      (await taskRow(fixture, failed.taskId)).current_run_id,
      next.id,
    );
    const again = await expectJson<{ reason: string }>(
      await startContentRun(fixture, failed.taskId),
      409,
    );
    assertEquals(again.reason, "task_not_startable");
  }, { env: presetBudgetEnv }));

test("only a member who may start runs starts a failed task again (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const failed = await failedContentTask(fixture);
    const viewer = await addMember(fixture, "Vic Viewer", "viewer");
    const refused = await startContentRun(
      fixture,
      failed.taskId,
      viewer.cookie,
    );
    assert([403, 404].includes(refused.status), String(refused.status));
    await refused.body?.cancel();
    assertEquals(
      (await taskRow(fixture, failed.taskId)).current_run_id,
      failed.runId,
    );
    const outsider = await fixture.pgDatabase.query<{ count: string }>(
      "select count(*) from bakery.workflow_runs where task_id = $1",
      [failed.taskId],
    );
    assertEquals(outsider.rows[0]!.count, "1");
  }, { env: presetBudgetEnv }));

async function contentDesk(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const writer = await activeAgent(fixture, "writer");
  const reviewer = await activeAgent(fixture, "reviewer");
  await expectJson(
    await save(fixture, writer.agentId, reviewer.agentId),
    200,
  );
  return await addMember(fixture, "Dana Reed", "developer");
}

test("a publish whose approver's role can't save documents fails and says why (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const approver = await contentDesk(fixture);
    const roleId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.organization_roles
         (id, organization_id, key, name, permissions, created_by_principal_id)
       values ($1, $2, 'no-saves', 'Developer without saves', $3::text[], $4)`,
      [
        roleId,
        fixture.organizationId,
        rolePermissions.developer.filter((permission) =>
          permission !== "artifactVersion:write"
        ),
        fixture.principalId,
      ],
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships
          set role = 'guest', custom_role_id = $3
        where organization_id = $1 and principal_id = $2`,
      [fixture.organizationId, approver.principalId, roleId],
    );
    const outcome = await publishApprovedBy(fixture, approver);
    assertEquals(outcome.step.status, "failed");
    assertEquals(
      outcome.step.error.code,
      "ARTIFACT_PUBLISH_APPROVER_CANNOT_SAVE",
    );
    assertEquals(
      outcome.step.error.message,
      "Nothing was published: Dana Reed's role can't save documents. Ask an administrator to let that role save documents, then start a new run.",
    );
    assertEquals([outcome.runStatus, outcome.documents], ["failed", 0]);
  }, { env: presetBudgetEnv }));

test("a publish whose approver was deactivated after approving fails and says they no longer have access (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const approver = await contentDesk(fixture);
    const outcome = await publishApprovedBy(
      fixture,
      approver,
      () =>
        fixture.pgDatabase.query(
          `update bakery.organization_memberships set status = 'inactive'
          where organization_id = $1 and principal_id = $2`,
          [fixture.organizationId, approver.principalId],
        ),
    );
    assertEquals(outcome.step.status, "failed");
    assertEquals(outcome.step.error.code, "PUBLISH_APPROVER_INACTIVE");
    assertEquals(
      outcome.step.error.message,
      "Nothing was published: Dana Reed no longer has access. Start a new run, and have someone who can save documents approve it.",
    );
    assertEquals([outcome.runStatus, outcome.documents], ["failed", 0]);
  }, { env: presetBudgetEnv }));

test("a publish whose last approval was not a person's fails and says so (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const approver = await contentDesk(fixture);
    const outcome = await publishApprovedBy(
      fixture,
      approver,
      (runId) =>
        fixture.pgDatabase.query(
          `update bakery.decisions_ledger
            set detail = jsonb_set(detail, '{actorKind}', '"agent"')
          where organization_id = $1 and run_id = $2
            and subject_kind = 'approval'`,
          [fixture.organizationId, runId],
        ),
    );
    assertEquals(outcome.step.status, "failed");
    assertEquals(outcome.step.error.code, "PUBLISH_NOT_APPROVED_BY_PERSON");
    assertEquals(
      outcome.step.error.message,
      "Nothing was published: this run wasn't approved by a person. Start a new run, and have someone who can save documents approve it.",
    );
    assertEquals([outcome.runStatus, outcome.documents], ["failed", 0]);
  }, { env: presetBudgetEnv }));

test("a repository's own agents win over the organization's default agents", () =>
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

type Entry = { id: string; currentVersionId: string; version: number };
type Target = {
  fileId: string;
  baseVersionId: string;
  currentVersionId: string;
  currentRevision: number;
  state: string;
  savedFileId: string | null;
  savedFileName: string | null;
  savedVersionId: string | null;
  savedRevision: number | null;
  fileName: string | null;
  fileState: "present" | "trashed" | "removed" | "hidden";
  resultVersionId: string | null;
  maySave: boolean;
};
const publishedText = "Upload retry is automatic.";
const planFolder = "/projects/notes-desk/workspaces/reference";

async function targetDesk(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const writer = await activeAgent(fixture, "writer");
  const reviewer = await activeAgent(fixture, "reviewer");
  await expectJson(
    await save(fixture, writer.agentId, reviewer.agentId),
    200,
  );
  await expectJson(
    await apiCall(fixture, fixture, "POST", "/v1/applications", {
      body: { slug: "notes-desk", name: "Notes desk", description: "Notes." },
    }),
    201,
  );
  const folder = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/storage/folders", {
      body: { path: planFolder },
    }),
    201,
  );
  return { folderId: folder.id };
}

async function putPlan(
  fixture: WorkerFixture,
  text: string,
  ifMatch?: number,
) {
  return await expectJson<Entry>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: {
        path: `${planFolder}/plan.md`,
        mediaType: "text/markdown",
        content: btoa(text),
      },
      headers: ifMatch === undefined ? {} : { "if-match": `"${ifMatch}"` },
    }),
    200,
  );
}

const targetTask = (
  fixture: WorkerFixture,
  target: { fileId: string; baseVersionId: string },
  cookie?: string,
  title = "Update the plan",
) =>
  apiCall(fixture, fixture, "POST", "/v1/tasks", {
    cookie,
    body: {
      taskType: "content",
      title,
      description: "Rewrite the plan for operators.",
      target,
    },
  });

const startContentRun = (
  fixture: WorkerFixture,
  taskId: string,
  cookie?: string,
) =>
  apiCall(fixture, fixture, "POST", `/v1/tasks/${taskId}/runs`, {
    cookie,
    body: {
      presetId: "content-factory",
      executionMode: "cloud_only",
      budgetLimitUsd: "5",
    },
  });

async function runToPublish(
  fixture: WorkerFixture,
  taskId: string,
  beforeApproval: () => Promise<unknown> = () => Promise.resolve(),
  cookie?: string,
  beforePublish: () => Promise<unknown> = () => Promise.resolve(),
  approver: { cookie?: string } = { cookie },
) {
  const run = await expectJson<{ id: string }>(
    await startContentRun(fixture, taskId, cookie),
    201,
  );
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
    engineSteps: createArtifactPublishStepRunner({
      database: fixture.pgDatabase,
    }),
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    600_000,
  );
  assert(owner !== undefined);
  const admitNext = async () => {
    const key = await engine.findNext(run.id, owner);
    assert(key);
    await engine.admit(key, owner);
  };
  const jobs = [];
  for (let step = 0; step < 4; step += 1) {
    await admitNext();
    jobs.push(await completeNextJob(fixture));
  }
  const approval = await engine.findNext(run.id, owner);
  assertEquals(approval?.stepKey, "approve");
  await beforeApproval();
  await approveWait(fixture, taskId, approver.cookie);
  await beforePublish();
  assertEquals(await engine.completeApprovalWait(approval!, owner), true);
  await admitNext();
  assertEquals(await engine.findNext(run.id, owner), undefined);
  return { jobs, runId: run.id };
}

const readTarget = async (fixture: WorkerFixture, taskId: string) =>
  await expectJson<Target>(
    await apiCall(fixture, fixture, "GET", `/v1/tasks/${taskId}/target`),
    200,
  );

const saveTarget = (
  fixture: WorkerFixture,
  taskId: string,
  saveAs: "new_file" | "next_version_anyway",
  currentVersionId: string,
) =>
  apiCall(fixture, fixture, "POST", `/v1/tasks/${taskId}/target/save`, {
    body: { saveAs, currentVersionId },
  });

async function textOf(fixture: WorkerFixture, fileId: string) {
  const response = await apiCall(
    fixture,
    fixture,
    "GET",
    `/v1/storage/files/${fileId}/content`,
  );
  const text = await response.text();
  assertEquals(response.status, 200, text);
  return text;
}

const sourcesOf = async (fixture: WorkerFixture, fileId: string) =>
  (await expectJson<
    { items: { revision: number; sourceTaskId: string | null }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/files/${fileId}/versions`,
    ),
    200,
  )).items.map((item) => [item.revision, item.sourceTaskId]);

test("an approved result is saved as the target file's next version when the file has not moved (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const task = await expectJson<{ id: string }>(
      await targetTask(fixture, {
        fileId: plan.id,
        baseVersionId: plan.currentVersionId,
      }),
      201,
    );
    assertEquals((await readTarget(fixture, task.id)).state, "awaiting_result");
    const { jobs } = await runToPublish(fixture, task.id);
    assertEquals(
      jobs[0]!.contextInputs.map((pin) => pin.path.endsWith("plan.md")),
      [true],
    );
    const saved = await readTarget(fixture, task.id);
    assertEquals(
      [saved.state, saved.savedFileId, saved.savedRevision],
      ["saved", plan.id, 2],
    );
    assertEquals(await textOf(fixture, plan.id), publishedText);
    assertEquals(await sourcesOf(fixture, plan.id), [[2, task.id], [1, null]]);

    const again = await expectJson<{ reason: string }>(
      await startContentRun(fixture, task.id),
      409,
    );
    assertEquals(again.reason, "task_not_startable");
    assertEquals(await readTarget(fixture, task.id), saved);

    const record = await expectJson<{ file: { id: string } }>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/file-versions/${jobs[2]!.versionId}`,
      ),
      200,
    );
    const listed = await expectJson<{ items: { id: string }[] }>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/files/${record.file.id}/versions`,
      ),
      200,
    );
    const next = await expectJson<{ id: string }>(
      await targetTask(fixture, {
        fileId: record.file.id,
        baseVersionId: listed.items[0]!.id,
      }),
      201,
    );
    await runToPublish(fixture, next.id);
    const onRecord = await readTarget(fixture, next.id);
    assertEquals(
      [onRecord.state, onRecord.savedFileId, onRecord.savedRevision],
      ["saved", record.file.id, listed.items.length + 1],
    );
    assertEquals(
      (await sourcesOf(fixture, record.file.id))[0],
      [listed.items.length + 1, next.id],
    );
  }, { env: presetBudgetEnv }));

test("a target file that moved waits for a person to choose where the result goes (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const target = { fileId: plan.id, baseVersionId: plan.currentVersionId };
    const beside = await expectJson<{ id: string }>(
      await targetTask(fixture, target),
      201,
    );
    const anyway = await expectJson<{ id: string }>(
      await targetTask(fixture, target),
      201,
    );
    let moved = plan;
    await runToPublish(fixture, beside.id, async () => {
      moved = await putPlan(fixture, "Edited meanwhile.", plan.version);
    });
    const waiting = await readTarget(fixture, beside.id);
    assertEquals(
      [waiting.state, waiting.currentVersionId, waiting.savedFileId],
      ["needs_choice", moved.currentVersionId, null],
    );
    assertEquals(await textOf(fixture, plan.id), "Edited meanwhile.");

    const stale = await saveTarget(
      fixture,
      beside.id,
      "next_version_anyway",
      plan.currentVersionId,
    );
    const problem = await expectJson<
      { reason: string; currentVersion: string }
    >(stale, 409);
    assertEquals(
      [problem.reason, problem.currentVersion],
      ["target_version_moved", moved.currentVersionId],
    );

    const copied = await expectJson<Target>(
      await saveTarget(fixture, beside.id, "new_file", moved.currentVersionId),
      200,
    );
    assertEquals(copied.state, "saved");
    assert(copied.savedFileId !== null && copied.savedFileId !== plan.id);
    assertEquals(await textOf(fixture, copied.savedFileId), publishedText);
    assertEquals(await textOf(fixture, plan.id), "Edited meanwhile.");
    await refusal(
      await saveTarget(fixture, beside.id, "new_file", moved.currentVersionId),
      409,
    );

    await runToPublish(fixture, anyway.id);
    assertEquals((await readTarget(fixture, anyway.id)).state, "needs_choice");
    const forced = await expectJson<Target>(
      await saveTarget(
        fixture,
        anyway.id,
        "next_version_anyway",
        moved.currentVersionId,
      ),
      200,
    );
    assertEquals(
      [forced.state, forced.savedFileId, forced.savedRevision],
      ["saved", plan.id, 3],
    );
    assertEquals(await textOf(fixture, plan.id), publishedText);
  }, { env: presetBudgetEnv }));

test("a target is refused unless the person can edit the file and the workflow publishes after an approval (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const target = { fileId: plan.id, baseVersionId: plan.currentVersionId };
    const refusedAs = async (response: Response, reason: string) => {
      const body = await refusal(response, 422);
      assert(body.includes(reason), body);
    };
    await refusedAs(
      await targetTask(fixture, { ...target, fileId: crypto.randomUUID() }),
      "target_unavailable",
    );
    await refusedAs(
      await targetTask(fixture, {
        ...target,
        baseVersionId: crypto.randomUUID(),
      }),
      "target_unavailable",
    );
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
    const member = await addMember(fixture, "bob", "developer");
    await refusedAs(
      await targetTask(fixture, target, member.cookie),
      "target_unavailable",
    );

    const task = await expectJson<{ id: string }>(
      await targetTask(fixture, target),
      201,
    );
    const { versionId } = await publishWorkflow(
      fixture,
      fixture,
      "never-publishes",
      {
        apiVersion: "bakery.dev/v1",
        kind: "workflow",
        name: "never-publishes",
        description: "Asks and publishes nothing.",
        inputs: { brief: { type: "TaskBrief", required: true } },
        steps: [{
          id: "flow",
          steps: [{
            id: "first",
            needs: [],
            uses: "task.brief",
            with: { brief: "$input.brief" },
          }],
        }],
      },
    );
    await refusedAs(
      await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
        body: {
          workflowVersionId: versionId,
          executionMode: "cloud_only",
          budgetLimitUsd: "5",
          inputs: {
            brief: {
              title: "Update the plan",
              description: "Rewrite the plan for operators.",
              taskType: "content",
            },
          },
        },
      }),
      "target_needs_approved_publish",
    );
    await expectJson(
      await apiCall(fixture, fixture, "PUT", "/v1/storage/settings", {
        body: {
          workingVersionsKept: 20,
          trashRetentionDays: 30,
          scratchRetentionDays: 30,
          maxFileBytes: 4,
          organizationQuotaBytes: 1_073_741_824,
          projectQuotaBytes: 1_073_741_824,
          personalQuotaBytes: 1_073_741_824,
        },
      }),
      200,
    );
    await refusedAs(
      await startContentRun(fixture, task.id),
      "attachment_too_large",
    );
    assertEquals(
      (await fixture.pgDatabase.query<{ n: string }>(
        "select count(*)::text as n from bakery.workflow_runs where task_id = $1",
        [task.id],
      )).rows[0]!.n,
      "0",
    );
  }, { env: presetBudgetEnv }));

async function versionsOf(fixture: WorkerFixture, fileId: string) {
  return (await expectJson<
    {
      items: {
        revision: number;
        mediaType: string;
        makerKind: string;
        agentName: string | null;
      }[];
    }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/files/${fileId}/versions`,
    ),
    200,
  )).items;
}

async function putAs(
  fixture: WorkerFixture,
  name: string,
  mediaType: string,
) {
  return await expectJson<Entry>(
    await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
      body: {
        path: `${planFolder}/${name}`,
        mediaType,
        content: btoa("The old notes."),
      },
    }),
    200,
  );
}

test("a target takes only text files, keeps the file's type and names the agent that wrote the version (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const photo = await putAs(fixture, "photo.png", "image/png");
    const refused = await refusal(
      await targetTask(fixture, {
        fileId: photo.id,
        baseVersionId: photo.currentVersionId,
      }),
      422,
    );
    assert(refused.includes("target_type_unsupported"), refused);

    const notes = await putAs(fixture, "notes.txt", "text/plain");
    const { jobs } = await runToPublish(
      fixture,
      await targetedTask(fixture, notes),
    );
    const [saved] = await versionsOf(fixture, notes.id);
    assertEquals(
      [saved!.revision, saved!.mediaType, saved!.makerKind],
      [2, "text/plain", "agent"],
    );
    assert(saved!.agentName);

    const record = await fileHolding(fixture, jobs[2]!.versionId);
    const follow = await targetedTask(fixture, record);
    const damaged = await fixture.pgDatabase.query<{ id: string }>(
      `update bakery.artifact_versions
          set content = overlay(content placing '\\x00'::bytea from 1 for 1)
        where id = $1 and content is not null
        returning id`,
      [record.currentVersionId],
    );
    assertEquals(damaged.rows.length, 1);
    const unstarted = await refusal(
      await startContentRun(fixture, follow),
      409,
    );
    assert(unstarted.includes("ARTIFACT_CONTENT_MISMATCH"), unstarted);
  }, { env: presetBudgetEnv }));

const targetedTask = async (
  fixture: WorkerFixture,
  file: { id: string; currentVersionId: string },
  title?: string,
) =>
  (await expectJson<{ id: string }>(
    await targetTask(
      fixture,
      { fileId: file.id, baseVersionId: file.currentVersionId },
      undefined,
      title,
    ),
    201,
  )).id;

const fileHolding = async (fixture: WorkerFixture, versionId: string) => ({
  id: (await expectJson<{ file: { id: string } }>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/file-versions/${versionId}`,
    ),
    200,
  )).file.id,
  currentVersionId: versionId,
});

test("a file that holds a target's base or its saved copy starts at its first version (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const first = await targetedTask(fixture, plan);
    const { jobs } = await runToPublish(fixture, first);
    assertEquals(
      (await fixture.pgDatabase.query<{ revision: string }>(
        `select revision::text as revision from bakery.artifact_versions
          where metadata ->> 'targetVersionId' = $1`,
        [plan.currentVersionId],
      )).rows.map((row) => row.revision),
      ["1"],
    );

    const record = await fileHolding(fixture, jobs[2]!.versionId);
    const copied = await targetedTask(fixture, record);
    const ahead = await targetedTask(fixture, record);
    await runToPublish(fixture, ahead);
    await runToPublish(fixture, copied);
    const waiting = await readTarget(fixture, copied);
    assertEquals(waiting.state, "needs_choice");
    const saved = await expectJson<Target>(
      await saveTarget(fixture, copied, "new_file", waiting.currentVersionId!),
      200,
    );
    assertEquals(saved.savedRevision, 1);
    assert(saved.savedFileId !== null);
    assertEquals(await sourcesOf(fixture, saved.savedFileId), [[1, copied]]);
    const follow = await targetedTask(fixture, {
      id: saved.savedFileId,
      currentVersionId: saved.savedVersionId!,
    });
    await runToPublish(fixture, follow);
    assertEquals((await readTarget(fixture, follow)).savedRevision, 2);
  }, { env: presetBudgetEnv }));

test("a copy saved beside the target is named from any task title (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const broken = await targetedTask(fixture, plan, "Rewrite\nthe\tplan");
    const long = await targetedTask(
      fixture,
      plan,
      `${"x".repeat(79)}\u{1F680} launch`,
    );
    await runToPublish(fixture, broken, async () => {
      await putPlan(fixture, "Edited meanwhile.", plan.version);
    });
    await runToPublish(fixture, long);
    const names = [];
    for (const task of [broken, long]) {
      const waiting = await readTarget(fixture, task);
      names.push(
        (await expectJson<Target>(
          await saveTarget(
            fixture,
            task,
            "new_file",
            waiting.currentVersionId!,
          ),
          200,
        )).savedFileName,
      );
    }
    assertEquals(names, [
      "plan (from Rewrite the plan).md",
      `plan (from ${"x".repeat(79)}).md`,
    ]);
  }, { env: presetBudgetEnv }));

test("a trashed target says so, keeps the result readable and takes it after a restore (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const task = await targetedTask(fixture, plan);
    let version = plan.version;
    await runToPublish(fixture, task, async () => {
      version = (await expectJson<Entry>(
        await apiCall(
          fixture,
          fixture,
          "DELETE",
          `/v1/storage/entries/${plan.id}`,
          { headers: { "if-match": `"${version}"` } },
        ),
        200,
      )).version;
    });
    const trashed = await readTarget(fixture, task);
    assertEquals(
      [trashed.state, trashed.fileState, trashed.savedFileId],
      ["needs_choice", "trashed", null],
    );
    assert(trashed.resultVersionId !== null);
    assertEquals(
      (await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/file-versions/${trashed.resultVersionId}`,
      )).status,
      200,
    );
    const save = () =>
      saveTarget(fixture, task, "new_file", plan.currentVersionId);
    const refused = await refusal(await save(), 409);
    assert(refused.includes("target_trashed"), refused);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/entries/${plan.id}/restore`,
        { body: {}, headers: { "if-match": `"${version}"` } },
      ),
      200,
    );
    assertEquals((await readTarget(fixture, task)).fileState, "present");
    assertEquals((await expectJson<Target>(await save(), 200)).state, "saved");
  }, { env: presetBudgetEnv }));

test("a permanently removed target says so and keeps the result readable (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const task = await targetedTask(fixture, plan);
    await runToPublish(fixture, task, async () => {
      const trashed = await expectJson<Entry>(
        await apiCall(
          fixture,
          fixture,
          "DELETE",
          `/v1/storage/entries/${plan.id}`,
          { headers: { "if-match": `"${plan.version}"` } },
        ),
        200,
      );
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/storage/entries/${plan.id}/purge`,
          { body: {}, headers: { "if-match": `"${trashed.version}"` } },
        ),
        200,
      );
    });
    const gone = await readTarget(fixture, task);
    assertEquals(
      [gone.fileId, gone.fileState, gone.fileName, gone.state],
      [plan.id, "removed", null, "needs_choice"],
    );
    assert(gone.resultVersionId !== null);
    assertEquals(
      (await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/file-versions/${gone.resultVersionId}`,
      )).status,
      200,
    );
    const refused = await refusal(
      await saveTarget(fixture, task, "new_file", plan.currentVersionId),
      409,
    );
    assert(refused.includes("target_removed"), refused);
  }, { env: presetBudgetEnv }));

test("a reader of a file who cannot read the task is not told which task wrote a version (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const task = await targetedTask(fixture, plan);
    await runToPublish(fixture, task);
    const role = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/organization-roles", {
        body: {
          key: "file-readers",
          name: "File readers",
          permissions: ["artifact:read", "artifactVersion:read"],
        },
      }),
      201,
    );
    const reader = await addMember(fixture, "erin", "guest");
    const assigned = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/organization-roles/${role.id}/members`,
      { body: { principalId: reader.principalId } },
    );
    assert(assigned.ok, await assigned.text());
    const listed = await expectJson<
      {
        items: {
          revision: number;
          makerKind: string;
          agentName: string | null;
          sessionId: string | null;
          attemptId: string | null;
          sourceTaskId: string | null;
          sourceTaskTitle: string | null;
        }[];
      }
    >(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/storage/files/${plan.id}/versions`,
        { cookie: reader.cookie },
      ),
      200,
    );
    assertEquals(
      (await apiCall(fixture, fixture, "GET", `/v1/tasks/${task}`, {
        cookie: reader.cookie,
      })).status,
      404,
    );
    assertEquals(
      listed.items.map((item) => [
        item.revision,
        item.makerKind,
        item.sessionId,
        item.attemptId,
        item.sourceTaskId,
        item.sourceTaskTitle,
      ]),
      [
        [2, "agent", null, null, null, null],
        [1, "person", null, null, null, null],
      ],
    );
    assert(listed.items[0]!.agentName);
    assertEquals(await sourcesOf(fixture, plan.id), [[2, task], [1, null]]);
  }, { env: presetBudgetEnv }));

type Reach = Readonly<Record<string, boolean>>;

async function memorySourceName(
  fixture: WorkerFixture,
  versionId: string,
  principalId: string,
) {
  const sources = await resolveMemorySources(fixture.pgDatabase, {
    organizationId: fixture.organizationId,
    context: {},
    principalId,
    readerMayRead: true,
    versionIds: [versionId],
  });
  return sources.get(versionId)?.name;
}

async function filedAs(
  fixture: WorkerFixture,
  artifact: { id: string; name: string; currentVersionId: string },
) {
  const { file } = await expectJson<
    { file: { id: string; parentId: string } }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/storage/file-versions/${artifact.currentVersionId}`,
    ),
    200,
  );
  return {
    artifactId: artifact.id,
    name: artifact.name,
    versionId: artifact.currentVersionId,
    entryId: file.id,
    folderId: file.parentId,
  };
}

type Filed = Awaited<ReturnType<typeof filedAs>>;

async function artifactsOf(fixture: WorkerFixture, taskId: string) {
  return (await expectJson<
    {
      items: {
        id: string;
        name: string;
        artifactType: string;
        currentVersionId: string;
      }[];
    }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/artifacts?taskId=${taskId}&limit=50`,
    ),
    200,
  )).items;
}

async function attachedCopyOf(fixture: WorkerFixture, taskId: string) {
  const copy = (await artifactsOf(fixture, taskId)).find((item) =>
    item.artifactType === "attachment"
  );
  assert(copy);
  return await filedAs(fixture, copy);
}

async function runDocumentsOf(fixture: WorkerFixture, taskId: string) {
  const documents = (await artifactsOf(fixture, taskId)).filter((item) =>
    item.artifactType !== "attachment"
  );
  assert(documents.length > 0);
  const filed: Filed[] = [];
  for (const item of documents) filed.push(await filedAs(fixture, item));
  return filed;
}

async function fileReach(
  fixture: WorkerFixture,
  taskId: string,
  filed: Filed,
  cookie?: string,
): Promise<Reach> {
  const opens: Record<string, string> = {
    artifact: `/v1/artifacts/${filed.artifactId}`,
    versions: `/v1/artifacts/${filed.artifactId}/versions`,
    comments: `/v1/artifacts/${filed.artifactId}/comments`,
    content: `/v1/artifact-versions/${filed.versionId}/content`,
    extract: `/v1/artifact-versions/${filed.versionId}/extract`,
    probe: `/v1/artifact-versions/${filed.versionId}/probe`,
    versionComments: `/v1/artifact-versions/${filed.versionId}/comments`,
    fileVersion: `/v1/storage/file-versions/${filed.versionId}`,
    fileContent: `/v1/storage/files/${filed.entryId}/content`,
    fileVersions: `/v1/storage/files/${filed.entryId}/versions`,
  };
  const query = encodeURIComponent(filed.name.replace(/\.md$/, ""));
  const lists: Record<string, [string, string]> = {
    taskList: [`/v1/artifacts?taskId=${taskId}&limit=50`, filed.artifactId],
    allArtifacts: ["/v1/artifacts?limit=100", filed.artifactId],
    folder: [
      `/v1/storage/folders/${filed.folderId}/entries?limit=50`,
      filed.entryId,
    ],
    fileSearch: [`/v1/files/search?query=${query}&limit=50`, filed.entryId],
    librarySearch: [
      `/v1/library/search?query=${query}&kind=artifact&limit=50`,
      filed.artifactId,
    ],
  };
  const reach: Record<string, boolean> = {};
  const get = (path: string) =>
    apiCall(fixture, fixture, "GET", path, { cookie });
  for (const [name, path] of Object.entries(opens)) {
    const response = await get(path);
    await response.body?.cancel();
    assert([200, 404].includes(response.status), `${name} ${response.status}`);
    reach[name] = response.status === 200;
  }
  for (const [name, [path, id]] of Object.entries(lists)) {
    const response = await get(path);
    const text = await response.text();
    assert([200, 404].includes(response.status), `${name} ${text}`);
    reach[name] = response.status === 200 && text.includes(id);
  }
  const pack = await expectJson<{ omitted?: unknown }>(
    await apiCall(fixture, fixture, "POST", "/v1/context-packs", {
      cookie,
      body: {
        envelope: {
          modelContextTokens: 200_000,
          counts: {},
          reserved: {
            output: 8_000,
            toolResults: 4_000,
            compaction: 4_000,
            safetyMargin: 2_000,
          },
        },
        candidates: [{
          itemId: "file",
          kind: "artifact",
          artifactVersionId: filed.versionId,
          startByte: 0,
          maxBytes: 4_096,
        }],
      },
    }),
    200,
  );
  reach.contextPack = !JSON.stringify(pack).includes("not_found");
  return reach;
}

async function copyReach(
  fixture: WorkerFixture,
  taskId: string,
  runId: string,
  copy: Filed,
  cookie?: string,
): Promise<Reach> {
  const listed = await expectJson<{ documents: { name: string }[] }>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/runs/${runId}/steps/draft/given`,
      {
        cookie,
      },
    ),
    200,
  );
  return {
    ...await fileReach(fixture, taskId, copy, cookie),
    stepGiven: listed.documents.some((item) => item.name === "plan.md"),
  };
}

const allReach = (reach: Reach, open: boolean) =>
  Object.fromEntries(Object.keys(reach).map((name) => [name, open]));

test("attached files follow folder access (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const dana = await addMember(fixture, "dana", "developer");
    const task = await expectJson<{ id: string }>(
      await targetTask(
        fixture,
        { fileId: plan.id, baseVersionId: plan.currentVersionId },
        dana.cookie,
      ),
      201,
    );
    let copy: Awaited<ReturnType<typeof attachedCopyOf>> | undefined;
    let before: Reach = {};
    let runId = "";
    const run = await runToPublish(
      fixture,
      task.id,
      undefined,
      dana.cookie,
      async () => {
        copy = await attachedCopyOf(fixture, task.id);
        runId = (await fixture.pgDatabase.query<{ id: string }>(
          "select id from bakery.workflow_runs where task_id = $1",
          [task.id],
        )).rows[0]!.id;
        before = await copyReach(fixture, task.id, runId, copy, dana.cookie);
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
      },
    );
    assertEquals(run.runId, runId);
    assert(copy);
    assertEquals(before, allReach(before, true));
    const eli = await addMember(fixture, "eli", "developer");
    const seenBy = (cookie?: string) =>
      copyReach(fixture, task.id, runId, copy!, cookie);
    assertEquals(await seenBy(dana.cookie), allReach(before, false));
    assertEquals(await seenBy(eli.cookie), allReach(before, false));
    assertEquals(await seenBy(), allReach(before, true));
    const citedName = (principalId: string) =>
      memorySourceName(fixture, copy!.versionId, principalId);
    assertEquals(await citedName(dana.principalId), null);
    assertEquals(await citedName(eli.principalId), null);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${folderId}/grants`,
        { body: { principalId: dana.principalId, level: "view" } },
      ),
      201,
    );
    assertEquals(await seenBy(dana.cookie), allReach(before, true));
    assertEquals(await seenBy(eli.cookie), allReach(before, false));
    assertEquals(await citedName(dana.principalId), "plan.md");
    assertEquals(await citedName(eli.principalId), null);
  }, { env: presetBudgetEnv }));

test("what a run writes about a file follows that file's folder access (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const dana = await addMember(fixture, "dana", "developer");
    const task = await expectJson<{ id: string }>(
      await targetTask(
        fixture,
        { fileId: plan.id, baseVersionId: plan.currentVersionId },
        dana.cookie,
      ),
      201,
    );
    let documents: Filed[] = [];
    const seenBy = async (cookie?: string) => {
      const seen: Reach[] = [];
      for (const document of documents) {
        seen.push(await fileReach(fixture, task.id, document, cookie));
      }
      return seen;
    };
    const all = (seen: Reach[], open: boolean) =>
      seen.map((reach) => allReach(reach, open));
    await runToPublish(
      fixture,
      task.id,
      undefined,
      dana.cookie,
      async () => {
        documents = await runDocumentsOf(fixture, task.id);
        const before = await seenBy(dana.cookie);
        assertEquals(before, all(before, true));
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
        assertEquals(await seenBy(dana.cookie), all(before, false));
      },
    );
    const { resultVersionId } = await readTarget(fixture, task.id);
    assert(documents.some((item) => item.versionId === resultVersionId));
    const eli = await addMember(fixture, "eli", "developer");
    const admin = await seenBy();
    assertEquals(admin, all(admin, true));
    assertEquals(await seenBy(dana.cookie), all(admin, false));
    assertEquals(await seenBy(eli.cookie), all(admin, false));
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/storage/folders/${folderId}/grants`,
        { body: { principalId: dana.principalId, level: "view" } },
      ),
      201,
    );
    assertEquals(await seenBy(dana.cookie), all(admin, true));
    assertEquals(await seenBy(eli.cookie), all(admin, false));
  }, { env: presetBudgetEnv }));

test("a person who can no longer open the target cannot decide on its task (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const dana = await addMember(fixture, "dana", "developer");
    const task = await expectJson<{ id: string }>(
      await targetTask(
        fixture,
        { fileId: plan.id, baseVersionId: plan.currentVersionId },
        dana.cookie,
      ),
      201,
    );
    const post = async (path: string, body: unknown, status: number) =>
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/storage/folders/${folderId}/${path}`,
          { body },
        ),
        status,
      );
    await runToPublish(
      fixture,
      task.id,
      async () => {
        await post("restriction", { restricted: true }, 200);
        const open = await openApproval(fixture, task.id, dana.cookie);
        assertEquals(
          await refusalsOf(fixture, open, dana.cookie),
          Array(3).fill([403, "target_hidden"]),
        );
        assertEquals(await openApproval(fixture, task.id, dana.cookie), open);
        await post(
          "grants",
          { principalId: dana.principalId, level: "view" },
          201,
        );
      },
      dana.cookie,
    );
    const seen = await readTarget(fixture, task.id);
    assertEquals(seen.state, "needs_choice");
  }, { env: presetBudgetEnv }));

const trashEntry = async (
  fixture: WorkerFixture,
  file: { id: string; version: number },
) =>
  await expectJson<Entry>(
    await apiCall(
      fixture,
      fixture,
      "DELETE",
      `/v1/storage/entries/${file.id}`,
      { headers: { "if-match": `"${file.version}"` } },
    ),
    200,
  );

const PERMANENT_DELETES = [
  [
    "deleted for good",
    async (fixture: WorkerFixture, file: { id: string; version: number }) => {
      const trashed = await trashEntry(fixture, file);
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/storage/entries/${file.id}/purge`,
          { body: {}, headers: { "if-match": `"${trashed.version}"` } },
        ),
        200,
      );
    },
  ],
  [
    "purged while its record stays",
    async (fixture: WorkerFixture, file: { id: string; version: number }) => {
      await trashEntry(fixture, file);
      await fixture.pgDatabase.query(
        `update bakery.storage_entries set purged_at = now()
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, file.id],
      );
    },
  ],
] as const;

const refusalsOf = async (
  fixture: WorkerFixture,
  approval: { id: string; version: number },
  cookie: string,
) => {
  const refusals = [];
  for (const decision of ["approve", "request_changes", "reject"] as const) {
    const refused = await decide(fixture, approval, decision, cookie);
    refusals.push([refused.status, (await refused.json()).reason]);
  }
  return refusals;
};

const OUT_OF_REACH = {
  onTask: false,
  anywhere: false,
  read: 404,
  mayDecide: false,
};

async function approvalReach(
  fixture: WorkerFixture,
  taskId: string,
  approvalId: string,
  cookie?: string,
) {
  const get = (path: string) =>
    apiCall(fixture, fixture, "GET", path, { cookie });
  const listed = async (query: string) =>
    (await expectJson<{ items: { id: string }[] }>(
      await get(`/v1/approvals?${query}limit=100`),
      200,
    )).items.some((item) => item.id === approvalId);
  const read = await get(`/v1/approvals/${approvalId}`);
  const body = await read.json();
  return {
    onTask: await listed(`taskId=${taskId}&`),
    anywhere: await listed(""),
    read: read.status,
    mayDecide: body.mayDecide ?? false,
  };
}

for (const [how, remove] of PERMANENT_DELETES) {
  test(`only an administrator decides once the target is ${how} (#446)`, () =>
    withWorkerFixture(async (fixture) => {
      await targetDesk(fixture);
      const plan = await putPlan(fixture, "The old plan.");
      const dana = await addMember(fixture, "dana", "developer");
      const eli = await addMember(fixture, "eli", "developer");
      const task = (await expectJson<{ id: string }>(
        await targetTask(
          fixture,
          { fileId: plan.id, baseVersionId: plan.currentVersionId },
          dana.cookie,
        ),
        201,
      )).id;
      await runToPublish(
        fixture,
        task,
        async () => {
          const open = await openApproval(fixture, task, dana.cookie);
          assertEquals(
            await approvalReach(fixture, task, open.id),
            OUT_OF_REACH,
          );
          await remove(fixture, plan);
          assertEquals(
            await refusalsOf(fixture, open, dana.cookie),
            Array(3).fill([403, "target_deleted"]),
          );
          assertEquals(await openApproval(fixture, task, dana.cookie), open);
          assertEquals(
            await approvalReach(fixture, task, open.id, eli.cookie),
            OUT_OF_REACH,
          );
          assertEquals(await approvalReach(fixture, task, open.id), {
            onTask: true,
            anywhere: true,
            read: 200,
            mayDecide: true,
          });
        },
        dana.cookie,
        undefined,
        {},
      );
      assertEquals((await readTarget(fixture, task)).fileState, "removed");
    }, { env: presetBudgetEnv }));
}

test("access lost after approving still tells the person the result was not saved (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const developer = await addMember(fixture, "dana", "developer");
    const task = await expectJson<{ id: string }>(
      await targetTask(
        fixture,
        { fileId: plan.id, baseVersionId: plan.currentVersionId },
        developer.cookie,
      ),
      201,
    );
    await runToPublish(
      fixture,
      task.id,
      undefined,
      developer.cookie,
      async () => {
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
      },
    );
    const seen = await expectJson<Target>(
      await apiCall(fixture, fixture, "GET", `/v1/tasks/${task.id}/target`, {
        cookie: developer.cookie,
      }),
      200,
    );
    assertEquals(
      [seen.state, seen.fileState, seen.fileName, seen.currentVersionId],
      ["needs_choice", "hidden", null, null],
    );
    assert(seen.resultVersionId !== null);
    const refused = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/tasks/${task.id}/target/save`,
      {
        body: { saveAs: "new_file", currentVersionId: plan.currentVersionId },
        cookie: developer.cookie,
      },
    );
    assertEquals(refused.status, 404, await refused.text());
    const owned = await readTarget(fixture, task.id);
    assertEquals([owned.fileState, owned.fileName], ["present", "plan.md"]);
  }, { env: presetBudgetEnv }));

test("an approver who may only view the target is told they cannot save into it (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const { folderId } = await targetDesk(fixture);
    const plan = await putPlan(fixture, "The old plan.");
    const dana = await addMember(fixture, "dana", "developer");
    const task = (await expectJson<{ id: string }>(
      await targetTask(
        fixture,
        { fileId: plan.id, baseVersionId: plan.currentVersionId },
        dana.cookie,
      ),
      201,
    )).id;
    const folder = async (path: string, body: unknown, status: number) =>
      await expectJson(
        await apiCall(
          fixture,
          fixture,
          "POST",
          `/v1/storage/folders/${folderId}/${path}`,
          { body },
        ),
        status,
      );
    await runToPublish(
      fixture,
      task,
      async () => {
        await folder("restriction", { restricted: true }, 200);
        await folder(
          "grants",
          { principalId: dana.principalId, level: "view" },
          201,
        );
      },
      dana.cookie,
    );
    const asDana = async () =>
      await expectJson<Target>(
        await apiCall(fixture, fixture, "GET", `/v1/tasks/${task}/target`, {
          cookie: dana.cookie,
        }),
        200,
      );
    const seen = await asDana();
    assertEquals(
      [seen.state, seen.fileState, seen.maySave],
      ["needs_choice", "present", false],
    );
    const refused = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/tasks/${task}/target/save`,
      {
        body: { saveAs: "new_file", currentVersionId: seen.currentVersionId },
        cookie: dana.cookie,
      },
    );
    assertEquals(refused.status, 403, await refused.text());
    await folder("restriction", { restricted: false }, 200);
    assertEquals((await asDana()).maySave, true);
  }, { env: presetBudgetEnv }));

test("a copy saved beside the target keeps a text type, even after the file turned into an image (#446)", () =>
  withWorkerFixture(async (fixture) => {
    await targetDesk(fixture);
    const types = [];
    for (
      const [name, replacement] of [
        ["memo.txt", "text/plain"],
        ["turn.txt", "image/png"],
      ] as const
    ) {
      const notes = await putAs(fixture, name, "text/plain");
      const task = await targetedTask(fixture, notes);
      await runToPublish(fixture, task, async () => {
        await expectJson(
          await apiCall(fixture, fixture, "PUT", "/v1/storage/files", {
            body: {
              path: `${planFolder}/${name}`,
              mediaType: replacement,
              content: btoa("Changed meanwhile."),
            },
            headers: { "if-match": `"${notes.version}"` },
          }),
          200,
        );
      });
      const saved = await expectJson<Target>(
        await saveTarget(
          fixture,
          task,
          "new_file",
          (await readTarget(fixture, task)).currentVersionId!,
        ),
        200,
      );
      const [copy] = await versionsOf(fixture, saved.savedFileId!);
      assertEquals([copy!.makerKind, Boolean(copy!.agentName)], [
        "agent",
        true,
      ]);
      types.push(copy!.mediaType);
    }
    assertEquals(types, ["text/plain", "text/plain"]);
  }, { env: presetBudgetEnv }));
