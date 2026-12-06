import { assert, assertEquals } from "@std/assert";
import { createMemoryPromoteStepRunner } from "../../apps/server/src/modules/knowledge/memory-promote-step.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type { EngineStepResult } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import {
  apiCall,
  expectJson,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "./fixed-coding-preset.ts";
import { publishWorkflow } from "./pinned-rules.ts";
import type { WorkerFixture } from "./worker-execution.ts";

const seatOf = (id: string, agentVersionId: string, handsTo: string[]) => ({
  id,
  uses: "agent.freeform",
  agentVersionId,
  handsTo,
  with: {
    prompt: `Do the ${id} part.`,
    maxTurns: 3,
    timeout: "5m",
    maxCostUsd: 1,
    allowedTools: [],
  },
});

const teamDocument = (name: string, agent: string) => ({
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name,
  description: "A writer and a reviewer who each keep their own memory.",
  steps: [{
    id: "approve",
    uses: "human.approval",
    with: { prompt: "Approve what the team may remember." },
  }, {
    id: "team",
    needs: ["approve"],
    route: {
      entry: "writer",
      maxHops: 4,
      exits: ["done"],
      seats: [
        seatOf("writer", agent, ["reviewer"]),
        seatOf("reviewer", agent, ["writer", "done"]),
      ],
    },
  }],
});

export type SeatTeam = Awaited<ReturnType<typeof startSeatTeam>>;

export async function startSeatTeam(
  fixture: WorkerFixture,
  name = "seat-memory-team",
  options: { approved?: boolean } = {},
) {
  const agent = await seedFundedCodingAgent(fixture, fixture, name);
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const newTask = async (title: string) =>
    (await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/tasks", {
        body: {
          applicationId: repository.applicationId,
          taskType: "maintenance",
          title,
          description: "A team that learns across work items.",
        },
      }),
      201,
    )).id;
  const taskId = await newTask("Seat memory");
  const { versionId } = await publishWorkflow(
    fixture,
    fixture,
    name,
    teamDocument(name, agent),
  );
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${taskId}/runs`, {
      body: {
        workflowVersionId: versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "20.00",
        inputs: {},
      },
    }),
    201,
  );
  const workflowId = (await fixture.pgDatabase.query<{ workflowId: string }>(
    `select workflow_id as "workflowId" from bakery.workflow_versions
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, versionId],
  )).rows[0]?.workflowId;
  assert(workflowId !== undefined);
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  const team = {
    engine,
    owner,
    runId: run.id,
    taskId,
    workflowId,
    versionId,
    newTask,
  };
  if (options.approved ?? true) await approveAsPerson(fixture, team);
  return team;
}

export async function approveAsPerson(
  fixture: WorkerFixture,
  team: Readonly<{
    engine: ReturnType<typeof createBakeryPostgresWorkflowRepository>;
    owner: NonNullable<
      Awaited<
        ReturnType<
          ReturnType<
            typeof createBakeryPostgresWorkflowRepository
          >["acquireEngineOwner"]
        >
      >
    >;
    runId: string;
    taskId: string;
  }>,
) {
  const approval = await team.engine.findNext(team.runId, team.owner);
  assertEquals(approval?.stepKey, "approve");
  const listed = await expectJson<
    { items: { id: string; version: number; status: string }[] }
  >(
    await apiCall(
      fixture,
      fixture,
      "GET",
      `/v1/approvals?taskId=${team.taskId}&limit=100`,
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
  assertEquals(
    await team.engine.completeApprovalWait(approval!, team.owner),
    true,
  );
}

export async function approvalStepId(
  fixture: WorkerFixture,
  team: Readonly<{ runId: string }>,
): Promise<string> {
  const step = (await fixture.pgDatabase.query<{ id: string }>(
    `select id from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key = 'approve'
      limit 1`,
    [fixture.organizationId, team.runId],
  )).rows[0];
  assert(step !== undefined);
  return step.id;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export type SourceVersion = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export async function seedSourceVersion(
  fixture: WorkerFixture,
  options: {
    taskId: string;
    runId: string | null;
    stepKey: string | null;
    body: string | Uint8Array<ArrayBuffer>;
    artifactId?: string;
    revision?: number;
    mediaType?: string;
    publicationStatus?: string;
    withoutContent?: boolean;
    runStepId?: string;
    writtenAfterApproval?: boolean;
  },
): Promise<SourceVersion> {
  const artifactId = options.artifactId ?? crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const bytes = typeof options.body === "string"
    ? new TextEncoder().encode(options.body)
    : options.body;
  const sha256 = await sha256Hex(bytes);
  if (options.artifactId === undefined) {
    await fixture.pgDatabase.query(
      `insert into bakery.artifacts (id, organization_id, task_id, artifact_type, name)
       values ($1, $2, $3, 'research', $4)`,
      [
        artifactId,
        fixture.organizationId,
        options.taskId,
        `seat memory source ${artifactId}`,
      ],
    );
  }
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions (
       id, organization_id, artifact_id, task_id, author_id, revision,
       metadata, content, sha256, size_bytes, media_type, run_id, step_key,
       publication_status, run_step_id, created_at
     ) values ($1, $2, $3, $4, $5, $6, '{}'::jsonb, $7, $8, $9, $10, $11, $12,
       $13, $14, case when $15::boolean then now() + interval '1 hour'
                      else now() - interval '1 day' end)`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      options.taskId,
      fixture.principalId,
      options.revision ?? 1,
      options.withoutContent ? null : bytes,
      sha256,
      bytes.byteLength,
      options.mediaType ?? "text/markdown",
      options.runId,
      options.stepKey,
      options.publicationStatus ?? "current",
      options.runStepId ?? null,
      options.writtenAfterApproval ?? false,
    ],
  );
  return { artifactId, versionId, sha256 };
}

export async function promote(
  fixture: WorkerFixture,
  team: SeatTeam,
  source: SourceVersion,
  seat: string | undefined,
): Promise<EngineStepResult> {
  const runner = createMemoryPromoteStepRunner({
    database: fixture.pgDatabase,
  });
  return await runner.run({
    organizationId: fixture.organizationId,
    runId: team.runId,
    taskId: team.taskId,
    repositoryId: null,
    requestedBy: fixture.principalId,
    traceId: crypto.randomUUID(),
    stepKey: "team@1.writer",
    iteration: 0,
    action: "memory.promote",
    input: {
      artifact: source,
      sourceRevision: "0123abc",
      ...(seat === undefined ? {} : { seat }),
    },
  });
}

export type StoredSeatEntry = Readonly<{
  id: string;
  seat: string;
  revision: number;
  body: string;
  sourceArtifactVersionId: string;
  supersedesId: string | null;
  retiredAt: string | null;
  retiredByEntryId: string | null;
}>;

export async function storedSeatEntries(
  fixture: WorkerFixture,
  workflowId: string,
): Promise<StoredSeatEntry[]> {
  return (await fixture.pgDatabase.query<StoredSeatEntry>(
    `select id, seat, revision, body,
            source_artifact_version_id as "sourceArtifactVersionId",
            supersedes_id as "supersedesId",
            retired_at::text as "retiredAt",
            retired_by_entry_id as "retiredByEntryId"
       from bakery.seat_memory_entries
      where organization_id = $1 and workflow_id = $2
      order by created_at, id`,
    [fixture.organizationId, workflowId],
  )).rows;
}

export async function retire(
  fixture: WorkerFixture,
  workflowId: string,
  seat: string,
  entryId: string,
  cookie?: string,
): Promise<Response> {
  return await apiCall(
    fixture,
    fixture,
    "POST",
    `/v1/workflows/${workflowId}/seats/${seat}/memory/${entryId}/retire`,
    { body: {}, ...(cookie === undefined ? {} : { cookie }) },
  );
}
