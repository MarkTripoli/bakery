import { test } from "node:test";
import { spawn } from "node:child_process";
import process from "node:process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { executeTaskBrief } from "../../apps/worker/src/task-brief.ts";
import {
  freeformOutcome,
  readFreeformRequest,
} from "../../apps/worker/src/harness-freeform.ts";
import type {
  JobAssignment,
  WorkerResultRequest,
} from "../../apps/worker/src/types.ts";
import { createArtifactPublishStepRunner } from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  composeEngineStepRunners,
  type EngineStepRequest,
  type EngineStepRunner,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { createToolCallStepRunner } from "../../apps/server/src/modules/tool-call/tool-call-step.ts";
import { createPostgresMcpPinnedStatePort } from "../../apps/server/src/modules/mcp/postgres.ts";
import { createRemoteMcpToolTransport } from "../../apps/server/src/modules/mcp/tool-transport.ts";
import type { McpTransport } from "../../apps/server/src/modules/mcp/discovery-transport.ts";
import {
  DEFAULT_RETURNED_FILE_LIMITS,
  returnedFileAnswerMaxBytes,
} from "../../apps/server/src/modules/tool-call/returned-file.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { describeMedia } from "../../apps/server/src/modules/knowledge/probe-media.ts";
import {
  closeDatabase,
  openDatabase,
} from "../../apps/server/src/platform/database.ts";
import { readTestDatabaseConfig } from "../../packages/config/src/env.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { seedOrganization } from "../helpers/coordinator-turns.ts";
import { readRuntimeConfig, type ReturnedFileLimits } from "@bakery/config";
import { forgetSandboxPreflight } from "../../apps/server/src/modules/knowledge/probe.ts";
import { runProbeTick } from "../../apps/server/src/modules/knowledge/probe-runner.ts";
import { probeRunnerDeps } from "../../apps/server/src/platform/probe-runner-task.ts";
import {
  READ_ONLY,
  SEALED,
  writeStub,
} from "../helpers/probe-stub-launcher.ts";

const MEDIA_SERVER = new URL(
  "../fixtures/media-mcp/media-server.sh",
  import.meta.url,
).pathname;
const SCENES = 2;
const STORYBOARD =
  "# Storyboard\n\n## Scene 1: The operator opens the dashboard\nNarration: Start here. 3 s\n\n## Scene 2: The upload resumes after a drop\nNarration: Nothing is lost. 4 s\n";
const SCENE_TITLES = [
  "The operator opens the dashboard",
  "The upload resumes after a drop",
];

type Line = Record<string, unknown>;

function mediaStandIn(env: Record<string, string> = {}) {
  const child = spawn(MEDIA_SERVER, [], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise<void>((resolve) =>
    child.once("close", () => resolve())
  );
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const readLine = async (): Promise<string> => {
    const next = await lines.next();
    if (next.done) throw new Error("media stand-in closed");
    return next.value;
  };
  const writeLine = (line: string) =>
    new Promise<void>((resolve, reject) =>
      child.stdin.write(
        `${line}\n`,
        (error) => error ? reject(error) : resolve(),
      )
    );
  const calls: { name: string; arguments: Line }[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const transport: McpTransport = (request) => {
    const message = JSON.parse(request.body) as Line & {
      id?: number;
      params?: Line;
    };
    const exchange = queue.then(async () => {
      await writeLine(request.body);
      if (message.id === undefined) {
        return {
          kind: "response" as const,
          status: 202,
          contentType: "application/json",
          sessionId: null,
          body: "",
        };
      }
      if (message.method === "tools/call") {
        calls.push({
          name: String(message.params?.name),
          arguments: (message.params?.arguments ?? {}) as Line,
        });
      }
      return {
        kind: "response" as const,
        status: 200,
        contentType: "application/json",
        sessionId: null,
        body: await readLine(),
      };
    });
    queue = exchange.catch(() => undefined);
    return exchange;
  };
  const lastCut = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const answer = await transport({
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "media/cut" }),
      headers: {},
    } as never);
    assert(answer.kind === "response");
    const encoded = (JSON.parse(answer.body) as {
      result: { contentBase64: string };
    }).result.contentBase64;
    return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  };
  return {
    transport,
    calls,
    lastCut,
    async close() {
      child.stdin.end();
      await lines.return?.();
      await exited;
    },
  };
}

async function manifestOfStandIn(): Promise<unknown[]> {
  const media = mediaStandIn();
  try {
    const answer = await media.transport({
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      headers: {},
    } as never);
    assert(answer.kind === "response");
    return (JSON.parse(answer.body) as { result: { tools: unknown[] } })
      .result.tools;
  } finally {
    await media.close();
  }
}

async function registerMediaConnection(fixture: WorkerFixture) {
  const db = fixture.pgDatabase;
  const org = fixture.organizationId;
  const serverId = crypto.randomUUID();
  const connectionId = crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const digest = "c".repeat(64);
  const tools = await manifestOfStandIn();
  await db.query(
    "insert into bakery.mcp_servers (id, organization_id, slug, name, transport, launch_spec, endpoint_template, config_schema, required_capabilities, source_revision, enabled, version) values ($1, $2, $3, 'Media stand-in', 'streamable_http', '{}'::jsonb, 'https://media.example.com/mcp', '{}'::jsonb, '[]'::jsonb, 'rev', true, 1)",
    [serverId, org, "media-" + serverId.slice(0, 8)],
  );
  await db.query(
    "insert into bakery.mcp_connections (id, organization_id, server_id, label, config, enabled_capabilities, status, current_snapshot_id, version) values ($1, $2, $3, 'Media', '{}'::jsonb, '[\"generate_clip\",\"clip_status\",\"voiceover\",\"render\"]'::jsonb, 'enabled', null, 1)",
    [connectionId, org, serverId],
  );
  await db.query(
    "insert into bakery.mcp_capability_snapshots (id, organization_id, connection_id, observed_at, protocol_version, manifest, digest) values ($1, $2, $3, now(), '2026-07-28', $4::jsonb, $5)",
    [snapshotId, org, connectionId, JSON.stringify({ tools }), digest],
  );
  await db.query(
    "update bakery.mcp_connections set current_snapshot_id = $2 where id = $1",
    [connectionId, snapshotId],
  );
  const classify = (
    tool: string,
    effectClass: string,
    keyArgument: string | null,
    pairedRead: string | null,
  ) =>
    db.query(
      "insert into bakery.mcp_tool_classifications (organization_id, connection_id, tool_name, effect_class, effect_key_argument, paired_read_tool, snapshot_digest, classified_by) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        org,
        connectionId,
        tool,
        effectClass,
        keyArgument,
        pairedRead,
        digest,
        fixture.principalId,
      ],
    );
  await classify("generate_clip", "write_async", "requestKey", "clip_status");
  await classify("clip_status", "read", null, null);
  await classify("voiceover", "write_idempotent", "requestKey", null);
  await classify("render", "write_idempotent", "requestKey", null);
  return connectionId;
}

async function activeAgent(fixture: WorkerFixture, label: string) {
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
      "/v1/agents/" + agentId + "/activations",
      { body: { versionId }, headers: { "if-match": '"1"' } },
    ),
    200,
  );
  return agentId;
}

async function videoWorld(fixture: WorkerFixture) {
  await seedPresetRepository(fixture.pgDatabase, fixture, {});
  const writer = await activeAgent(fixture, "writer");
  const reviewer = await activeAgent(fixture, "reviewer");
  await expectJson(
    await apiCall(fixture, fixture, "PUT", "/v1/agent-defaults", {
      body: { writerAgentId: writer, reviewerAgentId: reviewer },
    }),
    200,
  );
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        taskType: "content",
        title: "Launch video",
        description: "A thirty second launch video for operators.",
      },
    }),
    201,
  );
  return task.id;
}

const startVideo = (
  fixture: WorkerFixture,
  taskId: string,
  budgetLimitUsd: string,
  mediaConnectionId?: string,
) =>
  apiCall(fixture, fixture, "POST", "/v1/tasks/" + taskId + "/runs", {
    body: {
      presetId: "video-factory",
      executionMode: "cloud_only",
      budgetLimitUsd,
      ...(mediaConnectionId === undefined ? {} : { mediaConnectionId }),
    },
  });

async function completeNextJob(
  fixture: WorkerFixture,
  stepKey: string,
  storyboard = STORYBOARD,
  seen?: Map<string, JobAssignment>,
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
  seen?.set(stepKey, assignment);
  const proof = {
    leaseToken: assignment.leaseToken,
    fence: String(assignment.fence),
    workerSessionId: session.workerSessionId,
    workerSessionGeneration: String(session.workerSessionGeneration),
  };
  const publish: Parameters<typeof executeTaskBrief>[2] = async (request) =>
    await client.publishArtifact(assignment.attemptId, {
      ...proof,
      ...request,
    });
  const answer = stepKey === "storyboard"
    ? storyboard
    : stepKey + ": the launch.\n";
  const outcome = assignment.action === "task.brief"
    ? await executeTaskBrief(assignment, new AbortController().signal, publish)
    : await freeformOutcome({
      assignment,
      publish,
      signal: new AbortController().signal,
      bytes: new TextEncoder().encode(answer),
      answer,
      route: undefined,
      stop: undefined,
      limits: { maxTurns: 30, maxCostUsd: 2, timeoutMs: 1_200_000 },
      source: "video-factory-test",
    });
  await client.postResult(
    assignment.attemptId,
    { ...proof, localSeq: "1", ...outcome } as unknown as WorkerResultRequest,
    crypto.randomUUID(),
  );
}

async function decide(
  fixture: WorkerFixture,
  taskId: string,
  decision: "approve" | "request_changes",
) {
  const listed = await expectJson<
    { items: { id: string; version: number; status: string }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      "/v1/approvals?taskId=" + taskId + "&limit=100",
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
      "/v1/approvals/" + open.id + "/decision",
      {
        body: {
          decision,
          expectedVersion: open.version,
          ...(decision === "request_changes"
            ? { comment: "Cut the second scene shorter." }
            : {}),
        },
      },
    ),
    200,
  );
}

function beforeEachCall(
  before: ((request: EngineStepRequest) => Promise<void>) | undefined,
  runner: EngineStepRunner,
): EngineStepRunner {
  return before === undefined ? runner : {
    handles: runner.handles,
    async run(request) {
      await before(request);
      return await runner.run(request);
    },
  };
}

async function revokeMediaCredential(
  fixture: WorkerFixture,
  connectionId: string,
) {
  const secretId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    "insert into bakery.secrets (id, organization_id, name, revoked_at) values ($1, $2, 'Media credential', now())",
    [secretId, fixture.organizationId],
  );
  await fixture.pgDatabase.query(
    "update bakery.mcp_connections set secret_id = $2 where id = $1",
    [connectionId, secretId],
  );
  return async () => {
    await fixture.pgDatabase.query(
      "update bakery.mcp_connections set secret_id = null where secret_id = $1",
      [secretId],
    );
    await fixture.pgDatabase.query("delete from bakery.secrets where id = $1", [
      secretId,
    ]);
  };
}

type SceneRead = {
  spentUsd: string;
  scenes: {
    number: number;
    state: string;
    reason: string | null;
    costUsd: string | null;
  }[];
};

async function stepCharges(fixture: WorkerFixture, runId: string) {
  return (await fixture.pgDatabase.query<
    { step_key: string; status: string; settled: string | null }
  >(
    "select s.step_key, s.status, r.settled_usd::text as settled from bakery.run_steps s join bakery.budget_reservations r on r.organization_id = s.organization_id and r.run_step_id = s.id join bakery.budget_accounts a on a.id = r.budget_account_id and a.scope = 'run' where s.run_id = $1 and s.step_key ~ '(clip|voiceover|render)(@[0-9]+)?$' order by s.step_key",
    [runId],
  )).rows;
}

async function driveRun(
  fixture: WorkerFixture,
  media: ReturnType<typeof mediaStandIn>,
  taskId: string,
  runId: string,
  decisions: ("approve" | "request_changes")[],
  onPending?: () => Promise<void>,
  options: Readonly<{
    returnedFile?: ReturnedFileLimits;
    fileFetch?: typeof fetch;
    storyboard?: string;
    beforeToolCall?: (request: EngineStepRequest) => Promise<void>;
    assignments?: Map<string, JobAssignment>;
  }> = {},
) {
  const { storyboard, beforeToolCall, assignments, ...toolCall } = options;
  const limits = toolCall.returnedFile ?? DEFAULT_RETURNED_FILE_LIMITS;
  const mcpDb = openDatabase(readTestDatabaseConfig().databaseUrl);
  try {
    const engine = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 1,
      budgetPolicy: presetBudgetPolicy,
      engineSteps: composeEngineStepRunners([
        createArtifactPublishStepRunner({ database: fixture.pgDatabase }),
        beforeEachCall(
          beforeToolCall,
          createToolCallStepRunner({
            database: fixture.pgDatabase,
            registry: { integrations: [] } as never,
            providerRequests: {} as never,
            ...toolCall,
            mcp: {
              pinnedState: createPostgresMcpPinnedStatePort(mcpDb),
              transport: createRemoteMcpToolTransport({
                database: fixture.pgDatabase,
                secretsKey: undefined,
                transport: media.transport,
                maxResultBytes: returnedFileAnswerMaxBytes(limits),
              }),
            },
          }),
        ),
      ]),
    });
    const owner = await engine.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      600_000,
    );
    assert(owner !== undefined);
    const visited: string[] = [];
    for (let turn = 0; turn < 80; turn++) {
      await fixture.pgDatabase.query(
        "update bakery.run_steps set dispatch = dispatch - 'stepRetryAt' where run_id = $1 and dispatch ? 'stepRetryAt'",
        [runId],
      );
      const key = await engine.findNext(runId, owner).catch((error) => {
        if (String(error).includes("WORKFLOW_ENGINE_OWNER_LOST")) {
          return undefined;
        }
        throw error;
      });
      if (key === undefined) break;
      visited.push(key.stepKey);
      if (/(^|[.:/])(re)?approve(@\d+)?$/.test(key.stepKey)) {
        const decision = decisions.shift();
        assert(decision, "no decision left for " + key.stepKey);
        await decide(fixture, taskId, decision);
        assertEquals(await engine.completeApprovalWait(key, owner), true);
        continue;
      }
      const admitted = await engine.admit(key, owner);
      if (admitted.jobId !== undefined) {
        await completeNextJob(fixture, key.stepKey, storyboard, assignments);
      } else if (!admitted.terminal) {
        await onPending?.();
      }
    }
    return visited;
  } finally {
    await closeDatabase(mcpDb);
  }
}

async function stepsOf(fixture: WorkerFixture, runId: string) {
  return (await fixture.pgDatabase.query<
    { step_key: string; status: string }
  >(
    "select step_key, status from bakery.run_steps where run_id = $1 order by position, iteration",
    [runId],
  )).rows;
}

async function cutVersions(fixture: WorkerFixture, taskId: string) {
  return (await fixture.pgDatabase.query<
    { id: string; media_type: string; content: Uint8Array | null }
  >(
    "select v.id, v.media_type, v.content from bakery.artifact_versions v join bakery.artifacts a on a.organization_id = v.organization_id and a.id = v.artifact_id where a.task_id = $1 and a.artifact_type = 'video' and a.name = 'cut' order by v.created_at, v.id",
    [taskId],
  )).rows;
}

async function toolReservations(fixture: WorkerFixture, runId: string) {
  return (await fixture.pgDatabase.query<{ reserved: string }>(
    "select max(reservation.reserved_usd)::text as reserved from bakery.budget_reservations reservation join bakery.run_steps step on step.organization_id = reservation.organization_id and step.id = reservation.run_step_id where step.run_id = $1 and step.step_key ~ '(clip|voiceover|render)(@[0-9]+)?$' group by step.id order by 1",
    [runId],
  )).rows.map((row) => row.reserved);
}

test("a video run makes one clip per scene, records each call's cost cap and publishes a probed video (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      const visited = await driveRun(fixture, media, taskId, run.id, [
        "approve",
      ]);
      const steps = await stepsOf(fixture, run.id);
      assertEquals(
        steps.find((step) => step.step_key === "publish")?.status,
        "completed",
        JSON.stringify({ visited, steps }),
      );
      const clipCalls = media.calls.filter((call) =>
        call.name === "generate_clip"
      );
      assertEquals(clipCalls.length, SCENES);
      assertEquals(
        clipCalls.map((call) =>
          (call.arguments.scene as { title: string }).title
        ),
        SCENE_TITLES,
      );
      const render = media.calls.find((call) => call.name === "render");
      assertEquals((render?.arguments.clips as unknown[]).length, SCENES);
      const caps = await toolReservations(fixture, run.id);
      assertEquals(caps.filter((cap) => cap === "0.500000").length, SCENES);
      assert(caps.includes("0.250000"), JSON.stringify(caps));
      assert(caps.includes("0.750000"), JSON.stringify(caps));
      const cuts = await cutVersions(fixture, taskId);
      assertEquals(cuts.length, 1);
      assertEquals(cuts[0]!.media_type, "video/mp4");
      assertEquals(
        describeMedia(new Uint8Array(cuts[0]!.content!), "video/mp4"),
        { durationMs: SCENES * 1000 },
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a storyboard with no numbered scene headings fails its step with the reason and makes no clip (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, [], undefined, {
        storyboard: "Scene one: a loaf. Scene two: a knife.\n",
      });
      const storyboard = (await fixture.pgDatabase.query<
        { status: string; error: { code: string; detail: string } }
      >(
        "select status, error from bakery.run_steps where run_id = $1 and step_key = 'storyboard'",
        [run.id],
      )).rows[0];
      assertEquals(storyboard?.status, "failed", JSON.stringify(storyboard));
      assertEquals(storyboard?.error.code, "FREEFORM_DOCUMENT_REFUSED");
      assert(
        storyboard?.error.detail.includes(
          "refused it under its numberedScenes rule",
        ),
        JSON.stringify(storyboard?.error),
      );
      assertEquals(
        media.calls.filter((call) => call.name === "generate_clip").length,
        0,
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a clip the provider refuses fails its scene with the provider's own words (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn({ MEDIA_FAIL_CLIP: "2" });
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, []);
      const read = await expectJson<{
        stoppedAtCap: boolean;
        scenes: { number: number; state: string; reason: string | null }[];
      }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/media`),
        200,
      );
      const shown = JSON.stringify(read);
      assertEquals(
        read.scenes.map((scene) => [scene.number, scene.state, scene.reason]),
        [[1, "ready", null], [
          2,
          "failed",
          "The provider rejected the prompt.",
        ]],
        shown,
      );
      assertEquals(read.stoppedAtCap, false, shown);
      const refused = (await stepCharges(fixture, run.id)).filter((row) =>
        row.status === "failed"
      );
      assertEquals(
        refused.map((row) => Number(row.settled)),
        [0],
        JSON.stringify(refused),
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("one failed scene is tried again, the other scenes keep their clips and the run finishes (#78)", () =>
  withWorkerFixture(async (fixture) => {
    const refusing = mediaStandIn({ MEDIA_FAIL_CLIP: "2" });
    const working = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, refusing, taskId, run.id, []);
      const failed = (await fixture.pgDatabase.query<
        { id: string; step_key: string }
      >(
        "select id, step_key from bakery.run_steps where run_id = $1 and status = 'failed'",
        [run.id],
      )).rows;
      assertEquals(failed.length, 1, JSON.stringify(failed));
      const completedBefore = (await fixture.pgDatabase.query<
        { id: string; step_key: string; output: unknown }
      >(
        "select id, step_key, output from bakery.run_steps where run_id = $1 and status = 'completed' order by step_key",
        [run.id],
      )).rows;
      assert(completedBefore.length > 0);
      const retried = await expectJson<{ status: string }>(
        await apiCall(fixture, fixture, "POST", `/v1/runs/${run.id}/retries`, {
          body: { fromStepId: failed[0]!.id },
        }),
        201,
      );
      assertEquals(retried.status, "queued");
      await driveRun(fixture, working, taskId, run.id, ["approve"]);
      const finished = (await fixture.pgDatabase.query<{ status: string }>(
        "select status from bakery.workflow_runs where id = $1",
        [run.id],
      )).rows[0];
      assertEquals(finished?.status, "completed");
      assertEquals(
        working.calls.filter((call) => call.name === "generate_clip").length,
        1,
      );
      const completedAfter = (await fixture.pgDatabase.query<
        { id: string; step_key: string; output: unknown }
      >(
        "select id, step_key, output from bakery.run_steps where run_id = $1 and status = 'completed' and iteration >= 0 and step_key = any($2::text[]) order by step_key",
        [run.id, completedBefore.map((row) => row.step_key)],
      )).rows;
      assertEquals(completedAfter, completedBefore);
      const history = (await fixture.pgDatabase.query<
        { id: string; status: string }
      >(
        "select id, status from bakery.run_steps where run_id = $1 and step_key = $2 and iteration < 0",
        [run.id, failed[0]!.step_key],
      )).rows;
      assertEquals(history, [{ id: failed[0]!.id, status: "failed" }]);
      const steps = await expectJson<{ items: { id: string }[] }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/steps`),
        200,
      );
      assert(!steps.items.some((step) => step.id === failed[0]!.id));
    } finally {
      await refusing.close();
      await working.close();
    }
  }, { env: presetBudgetEnv }));

test("a failed storyboard job is tried again, a new job runs and the run finishes (#78)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, [], undefined, {
        storyboard: "Scene one: a loaf. Scene two: a knife.\n",
      });
      const failed = (await fixture.pgDatabase.query<{ id: string }>(
        "select id from bakery.run_steps where run_id = $1 and step_key = 'storyboard' and status = 'failed'",
        [run.id],
      )).rows;
      assertEquals(failed.length, 1);
      const jobsBefore = await fixture.pgDatabase.query<{ id: string }>(
        "select job.id from bakery.jobs job where job.run_step_id = $1",
        [failed[0]!.id],
      );
      assertEquals(jobsBefore.rows.length, 1);
      await expectJson(
        await apiCall(fixture, fixture, "POST", `/v1/runs/${run.id}/retries`, {
          body: { fromStepId: failed[0]!.id },
        }),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, ["approve"]);
      const storyboards = (await fixture.pgDatabase.query<
        { id: string; status: string; iteration: number }
      >(
        "select id, status, iteration from bakery.run_steps where run_id = $1 and step_key = 'storyboard' order by iteration desc",
        [run.id],
      )).rows;
      assertEquals(
        storyboards.map((row) => [row.status, row.iteration]),
        [["completed", 0], ["failed", -1]],
        JSON.stringify(storyboards),
      );
      assert(storyboards[0]!.id !== failed[0]!.id);
      const jobsAfter = await fixture.pgDatabase.query<{ id: string }>(
        "select job.id from bakery.jobs job where job.run_step_id = $1",
        [storyboards[0]!.id],
      );
      assertEquals(jobsAfter.rows.length, 1);
      assert(jobsAfter.rows[0]!.id !== jobsBefore.rows[0]!.id);
      const finished = (await fixture.pgDatabase.query<{ status: string }>(
        "select status from bakery.workflow_runs where id = $1",
        [run.id],
      )).rows[0];
      assertEquals(finished?.status, "completed");
      assertEquals(
        media.calls.filter((call) => call.name === "generate_clip").length,
        SCENES,
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a step that did not fail cannot be tried again and the refusal names why (#78)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, ["approve"]);
      const done = (await fixture.pgDatabase.query<{ id: string }>(
        "select id from bakery.run_steps where run_id = $1 and step_key = 'publish'",
        [run.id],
      )).rows[0]!;
      const refused = await apiCall(
        fixture,
        fixture,
        "POST",
        `/v1/runs/${run.id}/retries`,
        { body: { fromStepId: done.id } },
      );
      assertEquals(refused.status, 409);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a clip the provider refuses with a reported cost is charged that cost (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn({
      MEDIA_FAIL_CLIP: "2",
      MEDIA_FAIL_CLIP_COST: "0.15",
    });
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, []);
      const refused = (await stepCharges(fixture, run.id)).filter((row) =>
        row.status === "failed"
      );
      assertEquals(
        refused.map((row) => Number(row.settled)),
        [0.15],
        JSON.stringify(refused),
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a clip refused before it was sent, on a stale classification, charges nothing (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await fixture.pgDatabase.query(
        "update bakery.mcp_tool_classifications set snapshot_digest = repeat('d', 64)",
      );
      await driveRun(fixture, media, taskId, run.id, []);
      const codes = (await fixture.pgDatabase.query<{ code: string | null }>(
        "select error ->> 'code' as code from bakery.run_steps where run_id = $1 and step_key ~ 'clip$' and status = 'failed'",
        [run.id],
      )).rows.map((row) => row.code);
      const read = await expectJson<{
        spentUsd: string;
        scenes: { number: number; state: string; costUsd: string | null }[];
      }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/media`),
        200,
      );
      const shown = JSON.stringify({ codes, read });
      assertEquals(codes, ["TOOL_CALL_MCP_CLASSIFICATION_STALE"], shown);
      const failed = read.scenes.find((scene) => scene.state === "failed");
      assert(failed !== undefined, shown);
      assertEquals(Number(failed.costUsd ?? 0), 0, shown);
      assertEquals(Number(read.spentUsd), 4, shown);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a clip sent before its classification changed mid-render is still charged (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      let reclassified = false;
      await driveRun(fixture, media, taskId, run.id, [], async () => {
        if (reclassified) return;
        reclassified = true;
        await fixture.pgDatabase.query(
          "update bakery.mcp_tool_classifications set snapshot_digest = repeat('d', 64) where tool_name = 'generate_clip'",
        );
      });
      const read = await expectJson<SceneRead>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/media`),
        200,
      );
      const charges = await stepCharges(fixture, run.id);
      const shown = JSON.stringify({ read, charges, calls: media.calls });
      const sent = media.calls.filter((call) => call.name === "generate_clip")
        .length;
      assert(reclassified && sent >= 1, shown);
      const sentClips = charges.filter((row) =>
        row.status === "failed" && Number(row.settled) > 0
      );
      assertEquals(sentClips.length, sent, shown);
      for (const clip of sentClips) {
        assertEquals(Number(clip.settled), 0.5, shown);
      }
      assertEquals(
        read.scenes.filter((scene) => Number(scene.costUsd ?? 0) === 0.5)
          .length,
        sent,
        shown,
      );
      assertEquals(Number(read.spentUsd), 4 + 0.5 * sent, shown);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a voiceover reclassified as a read on a revoked credential is never sent and charges nothing (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      const connectionId = await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      let revoked = false;
      let forget = async () => {};
      await driveRun(fixture, media, taskId, run.id, [], undefined, {
        beforeToolCall: async (request) => {
          if (revoked || !/voiceover/.test(request.stepKey)) return;
          revoked = true;
          await fixture.pgDatabase.query(
            "update bakery.mcp_tool_classifications set effect_class = 'read', effect_key_argument = null where tool_name = 'voiceover'",
          );
          forget = await revokeMediaCredential(fixture, connectionId);
        },
      }).finally(() => forget());
      const charges = await stepCharges(fixture, run.id);
      const error = (await fixture.pgDatabase.query<{ code: string | null }>(
        "select error ->> 'code' as code from bakery.run_steps where run_id = $1 and step_key ~ 'voiceover$'",
        [run.id],
      )).rows;
      const shown = JSON.stringify({ charges, error, calls: media.calls });
      assert(revoked, shown);
      assertEquals(
        media.calls.filter((call) => call.name === "voiceover").length,
        0,
        shown,
      );
      const voiceover = charges.filter((row) =>
        /voiceover$/.test(row.step_key)
      );
      assertEquals(
        voiceover.map((row) => [row.status, Number(row.settled)]),
        [["failed", 0]],
        shown,
      );
      assertEquals(error.map((row) => row.code), [
        "TOOL_CALL_MCP_CREDENTIAL_REVOKED",
      ], shown);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a credential revoked before the first clip sends nothing, charges nothing and says so (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      const connectionId = await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      const forget = await revokeMediaCredential(fixture, connectionId);
      await driveRun(fixture, media, taskId, run.id, []).finally(forget);
      const read = await expectJson<SceneRead>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/media`),
        200,
      );
      const shown = JSON.stringify({ read, calls: media.calls });
      assertEquals(media.calls.length, 0, shown);
      const failed = read.scenes.filter((scene) => scene.state === "failed");
      assert(failed.length >= 1, shown);
      for (const scene of failed) {
        assertEquals(
          scene.reason,
          "The media connection's credential was revoked, so this scene was not sent.",
          shown,
        );
        assertEquals(Number(scene.costUsd ?? 0), 0, shown);
      }
      assertEquals(Number(read.spentUsd), 4, shown);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

async function cutRow(fixture: WorkerFixture, taskId: string) {
  return (await fixture.pgDatabase.query<
    { content: Uint8Array | null; sha256: string; size_bytes: string }
  >(
    "select v.content, v.sha256, v.size_bytes::text from bakery.artifact_versions v join bakery.artifacts a on a.organization_id = v.organization_id and a.id = v.artifact_id where a.task_id = $1 and a.artifact_type = 'video' and a.name = 'cut'",
    [taskId],
  )).rows;
}

test("a 200 KB cut returned inline lands as the cut's version with its bytes and digest (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn({ MEDIA_RENDER_PAD_BYTES: String(200 * 1024) });
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      const visited = await driveRun(fixture, media, taskId, run.id, [
        "approve",
      ]);
      const steps = await stepsOf(fixture, run.id);
      assertEquals(
        steps.find((step) => step.step_key === "publish")?.status,
        "completed",
        JSON.stringify({ visited, steps }),
      );
      const sent = await media.lastCut();
      assert(sent.byteLength > 200 * 1024);
      const rows = await cutRow(fixture, taskId);
      assertEquals(rows.length, 1);
      assertEquals(new Uint8Array(rows[0]!.content!), sent);
      assertEquals(rows[0]!.sha256, await sha256Bytes(sent));
      assertEquals(Number(rows[0]!.size_bytes), sent.byteLength);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a cut over the inline ceiling is returned by link, fetched and stored with its digest (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const link = "https://media.example.com/cuts/latest.mp4";
    const media = mediaStandIn({
      MEDIA_RENDER_PAD_BYTES: String(64 * 1024),
      MEDIA_RENDER_LINK: link,
    });
    const fetched: string[] = [];
    const fileFetch = (async (input: string | URL | Request) => {
      fetched.push(String(input));
      return new Response(await media.lastCut(), { status: 200 });
    }) as typeof fetch;
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      const visited = await driveRun(
        fixture,
        media,
        taskId,
        run.id,
        ["approve"],
        undefined,
        {
          returnedFile: { inlineMaxBytes: 1024, fetchMaxBytes: 1024 * 1024 },
          fileFetch,
        },
      );
      const steps = await stepsOf(fixture, run.id);
      assertEquals(
        steps.find((step) => step.step_key === "publish")?.status,
        "completed",
        JSON.stringify({ visited, steps }),
      );
      assertEquals(fetched, [link]);
      const sent = await media.lastCut();
      const rows = await cutRow(fixture, taskId);
      assertEquals(rows.length, 1);
      assertEquals(new Uint8Array(rows[0]!.content!), sent);
      assertEquals(rows[0]!.sha256, await sha256Bytes(sent));
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a linked cut over the fetch ceiling fails the render by name and saves nothing (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn({
      MEDIA_RENDER_PAD_BYTES: String(64 * 1024),
      MEDIA_RENDER_LINK: "https://media.example.com/cuts/latest.mp4",
    });
    const fileFetch = (async () =>
      new Response(await media.lastCut(), { status: 200 })) as typeof fetch;
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, ["approve"], undefined, {
        returnedFile: { inlineMaxBytes: 1024, fetchMaxBytes: 32 * 1024 },
        fileFetch,
      });
      const render = (await fixture.pgDatabase.query<
        { status: string; error: { code: string } }
      >(
        "select status, error from bakery.run_steps where run_id = $1 and step_key = 'render'",
        [run.id],
      )).rows[0];
      assertEquals(render?.status, "failed");
      assertEquals(
        render?.error.code,
        "TOOL_CALL_FILE_REFUSED_RETURNED_FILE_TOO_LARGE",
      );
      assertEquals((await cutRow(fixture, taskId)).length, 0);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("request changes sends the cut to an editor, renders a new version and publishes it once approved (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      const assignments = new Map<string, JobAssignment>();
      const visited = await driveRun(
        fixture,
        media,
        taskId,
        run.id,
        [
          "request_changes",
          "approve",
        ],
        undefined,
        { assignments },
      );
      const renders = media.calls.filter((call) => call.name === "render");
      assertEquals(renders.length, 2, JSON.stringify(visited));
      assert(renders[1]!.arguments.edits !== undefined);
      const cuts = await cutVersions(fixture, taskId);
      assertEquals(cuts.length, 2);
      const editKey = [...assignments.keys()].find((key) =>
        /(^|[.:/])edit(@\d+)?$/.test(key)
      );
      assert(editKey, JSON.stringify([...assignments.keys()]));
      const edit = assignments.get(editKey)!;
      const asked = readFreeformRequest(edit, {
        prefix: "VIDEO_FACTORY_TEST",
        title: "Video factory test",
      });
      assert("prompt" in asked, JSON.stringify(asked));
      assertStringIncludes(asked.prompt, "Cut the second scene shorter.");
      const pinnedCut = (edit.contextInputs ?? []).find((input) =>
        input.slot === "cut"
      );
      assert(pinnedCut, JSON.stringify(edit.contextInputs));
      assertEquals(
        pinnedCut.digest,
        (await fixture.pgDatabase.query<{ sha256: string }>(
          "select sha256 from bakery.artifact_versions where id = $1",
          [cuts[0]!.id],
        )).rows[0]?.sha256,
      );
      assertEquals(
        describeMedia(new Uint8Array(cuts[1]!.content!), "video/mp4"),
        { durationMs: (SCENES + 1) * 1000 },
      );
      assertEquals(
        (await stepsOf(fixture, run.id)).find((step) =>
          step.step_key === "publish"
        )?.status,
        "completed",
      );
      const read = await expectJson<{
        cuts: {
          number: number;
          decision: string | null;
          decidedBy: string | null;
          decidedAt: string | null;
          decisionNote: string | null;
        }[];
      }>(
        await apiCall(fixture, fixture, "GET", "/v1/runs/" + run.id + "/media"),
        200,
      );
      const decided = JSON.stringify(read.cuts);
      assertEquals(
        read.cuts.map((cut) => [cut.number, cut.decision, cut.decisionNote]),
        [[2, "approve", null], [
          1,
          "request_changes",
          "Cut the second scene shorter.",
        ]],
        decided,
      );
      assert(
        read.cuts.every((cut) =>
          cut.decidedBy === fixture.principalId && cut.decidedAt !== null
        ),
        decided,
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a video run whose budget is below the media calls' worst case is refused before it starts (#442)", () =>
  withWorkerFixture(async (fixture) => {
    await registerMediaConnection(fixture);
    const taskId = await videoWorld(fixture);
    const refused = await expectJson<
      { reason?: string }
    >(
      await startVideo(fixture, taskId, "5.99"),
      409,
    );
    assertEquals(refused.reason, "budget_below_reservation");
    assertEquals(
      (await fixture.pgDatabase.query(
        "select 1 from bakery.workflow_runs where task_id = $1",
        [taskId],
      )).rows.length,
      0,
    );
  }, { env: presetBudgetEnv }));

test("each re-cut renders anew under its own key, so two re-cuts make two new versions (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, [
        "request_changes",
        "request_changes",
        "approve",
      ]);
      const renders = media.calls.filter((call) => call.name === "render");
      assertEquals(renders.length, 3);
      assertEquals(
        new Set(renders.map((call) => call.arguments.requestKey)).size,
        3,
      );
      assertEquals((await cutVersions(fixture, taskId)).length, 3);
      assertEquals(
        (await stepsOf(fixture, run.id)).find((step) =>
          step.step_key === "publish"
        )?.status,
        "completed",
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

async function requireShortVideos(fixture: WorkerFixture) {
  const kind = await fixture.pgDatabase.query<{ id: string }>(
    "insert into bakery.artifact_kinds (organization_id, key) values ($1, 'video') returning id",
    [fixture.organizationId],
  );
  await fixture.pgDatabase.query(
    "insert into bakery.artifact_kind_versions (organization_id, kind_id, revision, definition, digest) values ($1, $2, 1, $3, 'test-digest')",
    [fixture.organizationId, kind.rows[0]!.id, {
      key: "video",
      name: "Video",
      description: "A rendered cut.",
      text: false,
      facts: [],
      rules: [{
        type: "maxDurationSeconds",
        severity: "require",
        options: { value: 1 },
      }],
    }],
  );
}

async function probeTick(fixture: WorkerFixture, durationMs: number) {
  const dir = await mkdtemp(join(tmpdir(), "bakery-video-"));
  const spoolDir = await mkdtemp(join(tmpdir(), "bakery-video-"));
  const frame = JSON.stringify({
    result: {
      status: "described",
      kind: "video",
      mediaType: "video/mp4",
      byteLength: 144,
      durationMs,
    },
  });
  try {
    const launcher = await writeStub(dir, "sealed", {
      selfTest: SEALED,
      filesystem: READ_ONLY,
      probe: "printf '%s' '" + frame + "'",
    });
    const config = readRuntimeConfig(
      {
        BAKERY_ENV: "test",
        BAKERY_PROBE_SPOOL_DIR: spoolDir,
        BAKERY_PUBLIC_BASE_URL: fixture.config.publicBaseUrl,
      },
      "server",
    );
    const built = probeRunnerDeps(config, fixture.pgDatabase);
    forgetSandboxPreflight();
    await runProbeTick(
      fixture.pgDatabase,
      {
        ...built,
        probeOptions: { ...built.probeOptions, launcherPath: launcher },
      },
      { limit: 25 },
    );
  } finally {
    forgetSandboxPreflight();
    await rm(dir, { recursive: true, force: true });
    await rm(spoolDir, { recursive: true, force: true });
  }
}

test("a cut the probe refuses fails the render with the probe's reason and is never published (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      await requireShortVideos(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(
        fixture,
        media,
        taskId,
        run.id,
        ["approve"],
        () => probeTick(fixture, SCENES * 1000),
      );
      const failedRender = (await fixture.pgDatabase.query<
        {
          status: string;
          error: { code: string; message: string; fileCheck: string };
        }
      >(
        "select status, error from bakery.run_steps where run_id = $1 and step_key = 'render'",
        [run.id],
      )).rows[0];
      assertEquals(failedRender?.status, "failed");
      assertEquals(failedRender?.error.code, "TOOL_CALL_FILE_PROBE_REFUSED");
      assertEquals(failedRender?.error.fileCheck, "refused");
      assert(
        failedRender?.error.message.includes("can last at most 1 second,"),
        failedRender?.error.message,
      );
      const steps = await stepsOf(fixture, run.id);
      assertEquals(
        steps.some((step) => step.step_key === "publish"),
        false,
      );
      const cuts = await fixture.pgDatabase.query<{ status: string }>(
        "select v.publication_status as status from bakery.artifact_versions v join bakery.artifacts a on a.id = v.artifact_id where a.task_id = $1 and a.artifact_type = 'video'",
        [taskId],
      );
      assertEquals(cuts.rows.map((row) => row.status), ["refused"]);
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("a video preset stays pinned to its first media connection and a swap is refused by name (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const first = await registerMediaConnection(fixture);
    const taskId = await videoWorld(fixture);
    await expectJson(await startVideo(fixture, taskId, "20"), 201);
    await fixture.pgDatabase.query(
      "update bakery.mcp_connections set status = 'disabled' where id = $1",
      [first],
    );
    await registerMediaConnection(fixture);
    const next = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          taskType: "content",
          title: "Second video",
          description: "Another launch video for operators.",
        },
      }),
      201,
    );
    const refused = await expectJson<{ code: string; reason?: string }>(
      await startVideo(fixture, next.id, "20"),
      409,
    );
    assertEquals(
      [refused.code, refused.reason],
      ["STATE_CONFLICT", "media_connection_changed"],
    );
  }, { env: presetBudgetEnv }));

test("a video run names its media connection when two offer the tools and a foreign or short one is refused (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const first = await registerMediaConnection(fixture);
    const second = await registerMediaConnection(fixture);
    const short = await registerMediaConnection(fixture);
    await fixture.pgDatabase.query(
      'update bakery.mcp_connections set enabled_capabilities = \'["generate_clip","clip_status","voiceover"]\'::jsonb where id = $1',
      [short],
    );
    const taskId = await videoWorld(fixture);
    const ambiguous = await expectJson<
      { reason?: string; issues?: { path: string[]; code: string }[] }
    >(await startVideo(fixture, taskId, "20"), 409);
    assertEquals(ambiguous.reason, "media_connection_ambiguous");
    assertEquals(
      ambiguous.issues?.filter((issue) =>
        issue.code === "media_connection_candidate"
      ).map((issue) => issue.path[1]).sort(),
      [first, second].sort(),
    );
    for (const refused of [crypto.randomUUID(), short]) {
      const problem = await expectJson<{ code: string; reason?: string }>(
        await startVideo(fixture, taskId, "20", refused),
        409,
      );
      assertEquals(
        [problem.code, problem.reason],
        ["STATE_CONFLICT", "media_connection_unusable"],
      );
    }
    await expectJson(await startVideo(fixture, taskId, "20", second), 201);
    const bound = await fixture.pgDatabase.query<{ connection_id: string }>(
      "select distinct mcp_connection_id as connection_id from bakery.capability_bindings where organization_id = $1 and mcp_connection_id is not null",
      [fixture.organizationId],
    );
    assertEquals(bound.rows.map((row) => row.connection_id), [second]);
  }, { env: presetBudgetEnv }));

test("the video preset read lists the connections that can make it, counts the short ones and names the tools (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const first = await registerMediaConnection(fixture);
    const second = await registerMediaConnection(fixture);
    const short = await registerMediaConnection(fixture);
    await fixture.pgDatabase.query(
      "update bakery.mcp_connections set label = 'Studio' where id = $1",
      [second],
    );
    await fixture.pgDatabase.query(
      'update bakery.mcp_connections set enabled_capabilities = \'["generate_clip","clip_status","voiceover"]\'::jsonb where id = $1',
      [short],
    );
    await videoWorld(fixture);
    const page = await expectJson<{
      items: {
        id: string;
        availability: {
          reasons: string[];
          media?: {
            connections: { id: string; name: string }[];
            missingToolCount: number;
            tools: string[];
          };
        } | null;
      }[];
    }>(await apiCall(fixture, fixture, "GET", "/v1/workflow-presets"), 200);
    const video = page.items.find((item) => item.id === "video-factory");
    assertEquals(video?.availability?.media, {
      connections: [{ id: first, name: "Media" }, {
        id: second,
        name: "Studio",
      }],
      missingToolCount: 1,
      tools: ["generate_clip", "render", "voiceover"],
    });
    assertEquals(
      video?.availability?.reasons.includes("media_connection_ambiguous"),
      true,
    );
    const content = page.items.find((item) => item.id === "content-factory");
    assertEquals(content === undefined, false);
    assertEquals(content?.availability?.media, undefined);
  }, { env: presetBudgetEnv }));

test("the video read shows spend against the cap, the six stages, each scene and every cut (#442)", () =>
  withWorkerFixture(async (fixture) => {
    const media = mediaStandIn();
    try {
      await registerMediaConnection(fixture);
      const taskId = await videoWorld(fixture);
      const run = await expectJson<{ id: string }>(
        await startVideo(fixture, taskId, "20"),
        201,
      );
      await driveRun(fixture, media, taskId, run.id, [
        "request_changes",
        "approve",
      ]);
      const read = await expectJson<{
        runId: string;
        capUsd: string;
        spentUsd: string;
        recutLimit: number | null;
        stoppedAtCap: boolean;
        stages: { key: string; state: string }[];
        scenes: {
          number: number;
          shows: string | null;
          state: string;
          startedAt: string | null;
          durationMs: number | null;
          costUsd: string | null;
        }[];
        cuts: {
          number: number;
          publicationStatus: string;
          sizeBytes: number;
        }[];
      }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${run.id}/media`),
        200,
      );
      const shown = JSON.stringify(read);
      assertEquals(read.runId, run.id);
      assertEquals(Number(read.capUsd), 20, shown);
      assert(Number(read.spentUsd) > 0, shown);
      assert(Number(read.spentUsd) <= 20, shown);
      assertEquals(
        read.stages.map((stage) => [stage.key, stage.state]),
        [
          ["script", "done"],
          ["storyboard", "done"],
          ["scenes", "done"],
          ["cut", "done"],
          ["approve", "done"],
          ["publish", "done"],
        ],
        shown,
      );
      assertEquals(read.recutLimit, 3, shown);
      assertEquals(read.stoppedAtCap, false, shown);
      assertEquals(read.scenes.map((scene) => scene.number), [1, 2], shown);
      assertEquals(
        read.scenes.map((scene) => scene.shows),
        SCENE_TITLES,
        shown,
      );
      for (const scene of read.scenes) {
        assertEquals(scene.state, "ready", shown);
        assert(scene.startedAt !== null, shown);
        assertEquals(scene.costUsd, "0.400000", shown);
        assertEquals(scene.durationMs, 1000, shown);
      }
      const settled = (await fixture.pgDatabase.query<
        { settled: string; reserved: string; scope: string }
      >(
        "select r.settled_usd::text as settled, r.reserved_usd::text as reserved, a.scope from bakery.budget_reservations r join bakery.budget_accounts a on a.id = r.budget_account_id join bakery.run_steps s on s.organization_id = r.organization_id and s.id = r.run_step_id where s.run_id = $1 and s.step_key ~ 'clip$' order by a.scope",
        [run.id],
      )).rows;
      assertEquals(
        settled.map((row) => [row.scope, row.reserved, row.settled]),
        [
          ["installation", "0.500000", "0.400000"],
          ["installation", "0.500000", "0.400000"],
          ["run", "0.500000", "0.400000"],
          ["run", "0.500000", "0.400000"],
        ],
        shown,
      );
      const account = (await fixture.pgDatabase.query<
        { settled: string; reserved: string }
      >(
        "select settled_usd::text as settled, reserved_usd::text as reserved from bakery.budget_accounts where scope = 'run' and run_id = $1",
        [run.id],
      )).rows[0]!;
      assertEquals(
        Number(read.spentUsd),
        Number(account.settled) + Number(account.reserved),
        shown,
      );
      assertEquals(
        read.cuts.map((cut) => [cut.number, cut.publicationStatus]),
        [[2, "current"], [1, "current"]],
        shown,
      );
      assert(read.cuts.every((cut) => cut.sizeBytes > 0), shown);
      await probeTick(fixture, 30_000);
      const entry = (await fixture.pgDatabase.query<
        { parent_id: string; artifact_id: string }
      >(
        "select e.parent_id, e.artifact_id from bakery.storage_entries e join bakery.artifacts a on a.organization_id = e.organization_id and a.id = e.artifact_id where a.task_id = $1 and a.artifact_type = 'video' and a.name = 'cut'",
        [taskId],
      )).rows[0];
      assert(entry !== undefined, "the cut has no Files entry");
      const listing = await expectJson<{
        items: {
          artifactId: string | null;
          mediaType: string | null;
          durationMs: number | null;
          madeByStepKey: string | null;
        }[];
      }>(
        await apiCall(
          fixture,
          fixture,
          "GET",
          `/v1/storage/folders/${entry.parent_id}/entries`,
        ),
        200,
      );
      const row = listing.items.find((item) =>
        item.artifactId === entry.artifact_id
      );
      const listed = JSON.stringify(listing.items);
      assert(row !== undefined, listed);
      assertEquals(row.mediaType, "video/mp4", listed);
      assertEquals(row.durationMs, 30_000, listed);
      assert(row.madeByStepKey !== null, listed);
      assert(/render/.test(row.madeByStepKey), listed);
      const outputs = await expectJson<
        { items: { artifactType: string; name: string }[] }
      >(
        await apiCall(
          fixture,
          fixture,
          "GET",
          "/v1/artifacts?taskId=" + taskId + "&limit=25",
        ),
        200,
      );
      assert(
        outputs.items.some((item) => item.artifactType === "video"),
        JSON.stringify(outputs.items),
      );
    } finally {
      await media.close();
    }
  }, { env: presetBudgetEnv }));

test("the video read is not found to another organization and to a non-member (#442)", () =>
  withWorkerFixture(async (fixture) => {
    await registerMediaConnection(fixture);
    const taskId = await videoWorld(fixture);
    const run = await expectJson<{ id: string }>(
      await startVideo(fixture, taskId, "20"),
      201,
    );
    const stranger = await seedOrganization(fixture, "stranger", {
      role: "admin",
    });
    const path = `/v1/runs/${run.id}/media`;
    const fromOtherOrganization = await apiCall(
      fixture,
      {
        ...fixture,
        organizationId: stranger.organizationId,
      },
      "GET",
      path,
      { cookie: stranger.cookie },
    );
    assertEquals(fromOtherOrganization.status, 404);
    await fromOtherOrganization.body?.cancel();
    const nonMember = await apiCall(fixture, fixture, "GET", path, {
      cookie: stranger.cookie,
    });
    assertEquals(nonMember.status, 404);
    await nonMember.body?.cancel();
    const member = await apiCall(fixture, fixture, "GET", path);
    assertEquals(member.status, 200, await member.clone().text());
    await member.body?.cancel();
  }, { env: presetBudgetEnv }));
