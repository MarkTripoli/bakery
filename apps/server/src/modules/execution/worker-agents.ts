import type { PgTransactionClient } from "../../platform/database.ts";
import { type Context } from "hono";
import type { AuthVariables } from "../auth/middleware.ts";
import { parseIdempotencyKey, StandardError } from "@bakery/contracts/http";
import {
  acpKnownAgent,
  agentSourceOf,
  CODING_AGENT_DISPLAY_NAMES,
  CODING_AGENT_FEATURES,
  isCodingAgentKey,
  isMachineAgentKey,
  readableAgentVersion,
  workerAgentStatus,
} from "@bakery/contracts/coding-agents";
import { updateWorkerAgentSetting } from "@bakery/persistence/machine-readiness";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import {
  contractSchemas,
  type OrganizationId,
} from "@bakery/contracts/contracts";
import { iso } from "./shared.ts";
import { jsonResponse, parseContract } from "./http.ts";
import { replayedJsonCommand } from "./replayed-command.ts";
import {
  machineTransaction,
  type MachineTransactionClient,
  parseCursorQuery,
} from "./machines.ts";
import {
  requestMetadataLocal,
  requireIfMatchVersion,
} from "./provider-bindings.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

export type WorkerAgentRow = {
  id: string;
  agentKey: string;
  enabled: boolean;
  position: number;
  isDefault: boolean;
  autoUpdate: boolean;
  autoUpdateSetBy: string | null;
  autoUpdateSetAt: Date | null;
  settingsVersion: number;
  componentId: string | null;
  actualVersion: string | null;
  latestVersion: string | null;
  registryDisplayName: string | null;
  support: string | null;
  supportedRange: string | null;
  signIn: string | null;
  lastDetectedAt: Date | null;
};

const WORKER_AGENT_COLUMNS = `setting.id, setting.agent_key as "agentKey",
  setting.enabled, setting.position, setting.is_default as "isDefault",
  setting.auto_update as "autoUpdate",
  setting.auto_update_set_by as "autoUpdateSetBy",
  setting.auto_update_set_at as "autoUpdateSetAt",
  setting.version as "settingsVersion",
  component.id as "componentId", component.actual_version as "actualVersion",
  coalesce(release.latest_version, component.available_version)
    as "latestVersion", registry.display_name as "registryDisplayName",
  component.support,
  component.supported_range as "supportedRange",
  component.sign_in_state as "signIn",
  component.observed_at as "lastDetectedAt"
  from bakery.worker_agent_settings as setting
  left join bakery.worker_components as component
    on component.organization_id = setting.organization_id
   and component.worker_host_id = setting.worker_host_id
   and component.agent_key = setting.agent_key
  left join bakery.coding_agent_releases as release
    on release.agent_key = setting.agent_key
  left join bakery.acp_registry_agents as registry
    on registry.agent_key = setting.agent_key`;

const UNKNOWN_FEATURES = Object.freeze({
  steering: null,
  toolGateway: null,
  usage: null,
});

function agentIdentity(agentKey: string, registryDisplayName: string | null) {
  if (isCodingAgentKey(agentKey)) {
    return {
      displayName: CODING_AGENT_DISPLAY_NAMES[agentKey],
      source: "builtin" as const,
      features: { ...CODING_AGENT_FEATURES[agentKey] },
    };
  }
  const known = acpKnownAgent(agentKey);
  return {
    displayName: known?.displayName ?? registryDisplayName ?? agentKey,
    source: isMachineAgentKey(agentKey)
      ? agentSourceOf(agentKey)
      : "acp_registry" as const,
    features: { ...(known?.features ?? UNKNOWN_FEATURES) },
  };
}

export function workerAgentProjection(row: WorkerAgentRow) {
  const detected = row.componentId !== null;
  const version = detected ? readableAgentVersion(row.actualVersion) : null;
  const latestVersion = detected ? row.latestVersion : null;
  const identity = agentIdentity(row.agentKey, row.registryDisplayName);
  return contractSchemas.WorkerAgent.parse({
    agentKey: row.agentKey,
    displayName: identity.displayName,
    source: identity.source,
    version,
    latestVersion,
    support: detected ? row.support : null,
    supportedRange: detected ? row.supportedRange : null,
    signIn: detected ? row.signIn : null,
    status: workerAgentStatus({
      detected,
      support: row.support,
      signIn: row.signIn,
      version,
      latestVersion,
    }),
    features: identity.features,
    enabled: row.enabled,
    position: row.position,
    isDefault: row.isDefault,
    autoUpdate: row.autoUpdate,
    autoUpdateSetBy: row.autoUpdateSetBy,
    autoUpdateSetAt: row.autoUpdateSetAt ? iso(row.autoUpdateSetAt) : null,
    lastDetectedAt: detected && row.lastDetectedAt
      ? iso(row.lastDetectedAt)
      : null,
    settingsVersion: row.settingsVersion,
  });
}

export async function listWorkerAgents(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  return await machineTransaction(
    context,
    options,
    "worker:read",
    "workerAgents.list",
    async (transaction, organization, principal) => {
      const binding: CursorBinding = {
        action: "workerAgents.list",
        organizationId: organization,
        principalId: principal.principalId,
        ordering: "position:asc,id:asc",
        filters: JSON.stringify({ workerHostId }),
        schemaVersion: 1,
      };
      const { cursor, limit } = parseCursorQuery(context);
      const hosts = await transaction.query<{ id: string }>(
        `select id from bakery.worker_hosts
         where organization_id = $1 and id = $2`,
        [organization, workerHostId],
      );
      if (hosts.rows.length === 0) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      const position = await decodeCursor(options.secret, cursor, binding);
      const rows = await transaction.query<WorkerAgentRow>(
        `select ${WORKER_AGENT_COLUMNS}
         where setting.organization_id = $1 and setting.worker_host_id = $2
           and ($3::integer is null
             or (setting.position, setting.id) > ($3, $4::uuid))
         order by setting.position asc, setting.id asc
         limit $5`,
        [
          organization,
          workerHostId,
          position?.position ?? null,
          position?.id ?? null,
          limit + 1,
        ],
      );
      const visible = rows.rows.slice(0, limit);
      const last = visible.at(-1);
      const nextCursor = rows.rows.length > limit && last
        ? await encodeCursor(options.secret, binding, {
          position: last.position,
          id: last.id,
        })
        : null;
      const page = contractSchemas["Page<WorkerAgent>"].parse({
        items: visible.map(workerAgentProjection),
        nextCursor,
      });
      return jsonResponse(page, 200, false);
    },
  );
}

async function workerAgent(
  transaction: MachineTransactionClient,
  organizationId: OrganizationId,
  workerHostId: string,
  agentKey: string,
) {
  const rows = await transaction.query<WorkerAgentRow>(
    `select ${WORKER_AGENT_COLUMNS}
     where setting.organization_id = $1 and setting.worker_host_id = $2
       and setting.agent_key = $3`,
    [organizationId, workerHostId, agentKey],
  );
  const row = rows.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return workerAgentProjection(row);
}

export async function updateWorkerAgent(
  context: Context<{ Variables: AuthVariables }>,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const workerHostId = context.req.param("id") ?? "";
  const agentKey = context.req.param("agentKey") ?? "";
  const change = await parseContract(
    context,
    contractSchemas.WorkerAgentUpdate,
  );
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const metadata = requestMetadataLocal(context);
  const expectedVersion = requireIfMatchVersion(context);
  return await machineTransaction(
    context,
    options,
    "worker:manage",
    "workerAgents.update",
    async (transaction, organization, principal) =>
      await replayedJsonCommand(context, {
        transaction,
        organizationId: organization,
        principalId: principal.principalId,
        operation: "workerAgents.update",
        target: `${workerHostId}/${agentKey}`,
        idempotencyKey,
        expectedVersion,
        input: change,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      }, async () => {
        await updateWorkerAgentSetting(transaction, {
          organizationId: organization,
          principalId: principal.principalId,
          workerHostId,
          agentKey,
          expectedVersion,
          change,
          metadata,
          now: new Date(),
        });
        return await workerAgent(
          transaction,
          organization,
          workerHostId,
          agentKey,
        );
      }),
  );
}

export const AGENT_NOT_ENABLED = "agent_not_enabled" as const;

const JOB_AGENT_TURNED_OFF_EVERYWHERE = `job.status = 'queued'
        and jsonb_typeof(job.agent_config) = 'object'
        and exists (
          select 1
            from bakery.worker_agent_settings as setting
            join bakery.worker_hosts as host
              on host.organization_id = setting.organization_id
             and host.id = setting.worker_host_id
             and host.status <> 'revoked'
            join bakery.worker_components as component
              on component.organization_id = setting.organization_id
             and component.worker_host_id = setting.worker_host_id
             and component.agent_key = setting.agent_key
           where setting.organization_id = job.organization_id
             and setting.agent_key = job.agent_config->>'harness'
             and not setting.enabled
        )
        and not exists (
          select 1
            from bakery.worker_agent_settings as setting
            join bakery.worker_hosts as host
              on host.organization_id = setting.organization_id
             and host.id = setting.worker_host_id
             and host.status <> 'revoked'
            join bakery.worker_components as component
              on component.organization_id = setting.organization_id
             and component.worker_host_id = setting.worker_host_id
             and component.agent_key = setting.agent_key
           where setting.organization_id = job.organization_id
             and setting.agent_key = job.agent_config->>'harness'
             and setting.enabled
        )`;

export const AGENT_WAIT_MACHINE_LIMIT = 20;

export type AgentWaitMachine = { workerHostId: string; name: string };

export type AgentWait = { agentKey: string; machines: AgentWaitMachine[] };

export function agentWaitFields(wait: AgentWait | undefined) {
  return {
    agentWaitReason: wait ? AGENT_NOT_ENABLED : null,
    agentWaitAgentKey: wait?.agentKey ?? null,
    agentWaitMachines: wait?.machines ?? [],
  };
}

async function readAgentWaits(
  transaction: PgTransactionClient,
  subjectId: string,
  fromAndScope: string,
  params: unknown[],
): Promise<Map<string, AgentWait>> {
  const result = await transaction.query<{
    subject_id: string;
    agent_key: string;
    machines: AgentWaitMachine[];
  }>(
    `select distinct on (${subjectId}) ${subjectId} as subject_id,
            job.agent_config->>'harness' as agent_key,
            coalesce((
              select json_agg(machine order by machine.name, machine."workerHostId")
                from (
                  select host.id as "workerHostId", host.name
                    from bakery.worker_agent_settings as setting
                    join bakery.worker_hosts as host
                      on host.organization_id = setting.organization_id
                     and host.id = setting.worker_host_id
                     and host.status <> 'revoked'
                    join bakery.worker_components as component
                      on component.organization_id = setting.organization_id
                     and component.worker_host_id = setting.worker_host_id
                     and component.agent_key = setting.agent_key
                   where setting.organization_id = job.organization_id
                     and setting.agent_key = job.agent_config->>'harness'
                     and not setting.enabled
                   order by host.name, host.id
                   limit ${AGENT_WAIT_MACHINE_LIMIT}
                ) as machine
            ), '[]'::json) as machines
       ${fromAndScope}
        and ${JOB_AGENT_TURNED_OFF_EVERYWHERE}
      order by ${subjectId}, job.created_at, job.id`,
    params,
  );
  return new Map(
    result.rows.map((row) => [row.subject_id, {
      agentKey: row.agent_key,
      machines: row.machines,
    }]),
  );
}

export async function readRunsWaitingOnAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  runIds: readonly string[],
): Promise<Map<string, AgentWait>> {
  if (runIds.length === 0) return new Map();
  return await readAgentWaits(
    transaction,
    "run.id",
    `from bakery.workflow_runs as run
       join bakery.run_steps as step
         on step.organization_id = run.organization_id and step.run_id = run.id
       join bakery.jobs as job
         on job.organization_id = run.organization_id
        and job.run_step_id = step.id
      where run.organization_id = $1
        and run.id = any($2::uuid[])`,
    [organizationId, runIds],
  );
}

export async function readTurnsWaitingOnAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  turnIds: readonly string[],
): Promise<Map<string, AgentWait>> {
  if (turnIds.length === 0) return new Map();
  return await readAgentWaits(
    transaction,
    "job.conversation_turn_id",
    `from bakery.jobs as job
      where job.organization_id = $1
        and job.conversation_turn_id = any($2::uuid[])`,
    [organizationId, turnIds],
  );
}
