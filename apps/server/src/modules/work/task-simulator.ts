import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  PREVIEW_RUN_ACTION,
  PREVIEW_RUN_MAX_ATTEMPTS,
} from "@bakery/persistence";
import { appendAudit } from "@bakery/persistence/event-audit";
import { machineHeardSql } from "@bakery/persistence/machine-readiness";
import type { z } from "zod";
import type { PgTransactionClient } from "../../platform/database.ts";
import { readPreview } from "../knowledge/previews/running-store.ts";
import { previewTunnels } from "../knowledge/previews/tunnel.ts";
import { readableTaskClause } from "./run-activity.ts";
import {
  liveStartId,
  readableTask,
  readLatestStart,
  refuse,
  requirePerson,
  runHead,
  stopStart,
  type TaskRow,
} from "./task-preview.ts";
import { requireWorkTransaction } from "./work-transaction.ts";

export const ANDROID_EMULATOR_CAPABILITY = "android-emulator";
export const ANDROID_EMULATOR_COMMAND = "android-emulator";

const PRIORITY = 10;
const INPUT_PATH = "/input";
const INPUT_TIMEOUT_MS = 10_000;
const SETUP_REASONS = Object.freeze(
  ["kvm_missing", "emulator_missing", "adb_missing", "avd_missing"] as const,
);

type SimulatorOverviewView = z.output<typeof contractSchemas.SimulatorOverview>;
type SimulatorInputView = z.output<typeof contractSchemas.SimulatorInput>;
type SimulatorInputResultView = z.output<
  typeof contractSchemas.SimulatorInputResult
>;
type SetupReason = typeof SETUP_REASONS[number];

type MachineRow = Readonly<{
  id: string;
  name: string;
  heard: boolean;
  capabilities: unknown;
  toolchain_versions: unknown;
}>;

type Reach = Pick<
  SimulatorOverviewView,
  "availability" | "setupReason" | "machineId" | "machineName" | "busyTaskId"
>;

function setupReasonOf(machine: MachineRow): SetupReason | "unreported" {
  const reported = typeof machine.toolchain_versions === "object" &&
      machine.toolchain_versions !== null
    ? (machine.toolchain_versions as Record<string, unknown>)[
      ANDROID_EMULATOR_CAPABILITY
    ]
    : undefined;
  return SETUP_REASONS.find((reason) => reason === reported) ?? "unreported";
}

function hasEmulator(machine: MachineRow): boolean {
  return Array.isArray(machine.capabilities) &&
    machine.capabilities.includes(ANDROID_EMULATOR_CAPABILITY);
}

async function latestMachine(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<MachineRow | undefined> {
  const machine = await transaction.query<MachineRow>(
    `select host.id, host.name, ${machineHeardSql("host")} as heard,
            host.capabilities, host.toolchain_versions
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.worker_hosts host
         on host.organization_id = attempt.organization_id
        and host.id = attempt.worker_host_id
      where attempt.organization_id = $1 and step.run_id = $2
        and host.archived_at is null
      order by attempt.created_at desc, attempt.id desc
      limit 1`,
    [organizationId, runId],
  );
  return machine.rows[0];
}

async function otherTaskOn(
  context: ActionContext,
  machineId: string,
  taskId: string,
): Promise<{ taskId: string; readable: boolean } | undefined> {
  const { transaction, organizationId, actor } = requireWorkTransaction(
    context,
  );
  const reach = readableTaskClause(actor, 5);
  const found = await transaction.query<{ task_id: string; readable: boolean }>(
    `select start.task_id,
            exists (
              select 1 from bakery.tasks task
               where task.organization_id = start.organization_id
                 and task.id = start.task_id and ${reach.sql}
            ) as readable
       from bakery.preview_starts start
      where start.organization_id = $1 and start.worker_host_id = $2
        and start.kind = 'simulator' and start.task_id <> $3
        and start.status = any($4::text[])
      limit 1`,
    [
      organizationId,
      machineId,
      taskId,
      ["queued", "starting", "ready"],
      ...reach.values,
    ],
  );
  const row = found.rows[0];
  return row ? { taskId: row.task_id, readable: row.readable } : undefined;
}

async function reachOf(
  context: ActionContext,
  task: TaskRow,
): Promise<Reach> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const none = {
    setupReason: null,
    machineId: null,
    machineName: null,
    busyTaskId: null,
  };
  if (task.archived_at !== null) return { ...none, availability: "archived" };
  if (task.repository_id === null) {
    return { ...none, availability: "no_repository" };
  }
  if (task.current_run_id === null) return { ...none, availability: "no_run" };
  const machine = await latestMachine(
    transaction,
    organizationId,
    task.current_run_id,
  );
  if (machine === undefined) return { ...none, availability: "no_run" };
  const named = {
    ...none,
    machineId: machine.id,
    machineName: machine.name,
  };
  if (!machine.heard) return { ...named, availability: "offline" };
  const other = await otherTaskOn(context, machine.id, task.id);
  if (other !== undefined) {
    return {
      ...named,
      availability: "other_task",
      busyTaskId: other.readable ? other.taskId : null,
    };
  }
  if (!hasEmulator(machine)) {
    return {
      ...named,
      availability: "needs_setup",
      setupReason: setupReasonOf(machine),
    };
  }
  return { ...named, availability: "ready" };
}

async function overview(
  context: ActionContext,
  task: TaskRow,
): Promise<SimulatorOverviewView> {
  return contractSchemas.SimulatorOverview.parse({
    ...await reachOf(context, task),
    start: await readLatestStart(context, "simulator"),
  });
}

export async function readTaskSimulator(
  context: ActionContext,
): Promise<SimulatorOverviewView> {
  return await overview(context, await readableTask(context, false));
}

export async function startTaskSimulator(
  context: ActionContext,
): Promise<SimulatorOverviewView> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  requirePerson(context);
  const task = await readableTask(context, true);
  const running = await liveStartId(
    transaction,
    organizationId,
    task.id,
    "simulator",
  );
  if (running !== undefined) return await overview(context, task);
  const reach = await reachOf(context, task);
  if (reach.availability !== "ready" || reach.machineId === null) {
    refuse(`simulator_${reach.availability}`);
  }
  await transaction.query(
    `select 1 from bakery.worker_hosts where organization_id = $1 and id = $2
      for update`,
    [organizationId, reach.machineId],
  );
  if (await otherTaskOn(context, reach.machineId, task.id) !== undefined) {
    refuse("simulator_other_task");
  }
  const revision = await headOrNone(
    transaction,
    organizationId,
    task.current_run_id!,
  );
  const startId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.jobs (
       id, organization_id, action, input, requirements, status, available_at,
       priority, max_attempts
     ) values ($1, $2, $3, $4::jsonb, $5::jsonb, 'queued', now(), $6, $7)`,
    [
      jobId,
      organizationId,
      PREVIEW_RUN_ACTION,
      JSON.stringify({
        startId,
        repositoryId: task.repository_id,
        revision,
        command: ANDROID_EMULATOR_COMMAND,
        port: null,
        kind: "simulator",
        device: null,
      }),
      JSON.stringify({ capabilities: [], workerHostId: reach.machineId }),
      PRIORITY,
      PREVIEW_RUN_MAX_ATTEMPTS,
    ],
  );
  await transaction.query(
    `insert into bakery.preview_starts (
       id, organization_id, task_id, run_id, repository_id, worker_host_id,
       job_id, requested_by, revision, command, port, kind
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, null, 'simulator')`,
    [
      startId,
      organizationId,
      task.id,
      task.current_run_id,
      task.repository_id,
      reach.machineId,
      jobId,
      principalId,
      revision,
      ANDROID_EMULATOR_COMMAND,
    ],
  );
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "simulator.start",
    resourceType: "preview_start",
    resourceId: startId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: { taskId: task.id, jobId },
  });
  return await overview(context, task);
}

const NO_COMMIT_SHA = "0000000000000000000000000000000000000000";

async function headOrNone(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string> {
  try {
    return await runHead(transaction, organizationId, runId);
  } catch (error) {
    if (error instanceof StandardError) return NO_COMMIT_SHA;
    throw error;
  }
}

export async function stopTaskSimulator(
  context: ActionContext,
): Promise<SimulatorOverviewView> {
  await stopStart(context, "simulator");
  return await overview(context, await readableTask(context, false));
}

function missing(field: string): never {
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: {
      issues: [{
        path: [field],
        code: "required",
        message: `${field} is required for this kind of input`,
      }],
    },
  });
}

function forwardedInput(input: SimulatorInputView): Record<string, unknown> {
  switch (input.kind) {
    case "tap":
      if (input.x === undefined) return missing("x");
      if (input.y === undefined) return missing("y");
      return { kind: "tap", x: input.x, y: input.y };
    case "key":
      if (input.key === undefined) return missing("key");
      return { kind: "key", key: input.key };
    case "text":
      if (input.text === undefined) return missing("text");
      return { kind: "text", text: input.text };
  }
}

async function runningEmulatorAttempt(
  context: ActionContext,
): Promise<string> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const start = await readLatestStart(context, "simulator");
  if (start?.status !== "ready" || start.previewId === null) {
    refuse("simulator_not_running");
  }
  const preview = await readPreview(
    transaction,
    organizationId,
    start.previewId,
  );
  if (preview === null || preview.status !== "ready") {
    refuse("simulator_not_running");
  }
  return preview.attemptId;
}

export async function inputTaskSimulator(
  context: ActionContext,
  input: SimulatorInputView,
): Promise<SimulatorInputResultView> {
  requirePerson(context);
  const body = forwardedInput(input);
  const tunnel = previewTunnels.get(await runningEmulatorAttempt(context));
  if (tunnel === undefined) refuse("simulator_unreachable");
  const payload = new TextEncoder().encode(JSON.stringify(body));
  let response: Response;
  try {
    response = await tunnel.fetch({
      method: "POST",
      path: INPUT_PATH,
      headers: new Headers({
        "content-type": "application/json",
        "content-length": String(payload.byteLength),
      }),
      body: new Blob([payload]).stream(),
      signal: AbortSignal.timeout(INPUT_TIMEOUT_MS),
    });
  } catch {
    return refuse("simulator_unreachable");
  }
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 204) {
    return contractSchemas.SimulatorInputResult.parse({ accepted: true });
  }
  if (response.status === 400 || response.status === 413) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  return refuse("simulator_input_failed");
}
