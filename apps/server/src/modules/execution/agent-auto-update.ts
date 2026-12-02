import {
  agentVersionIsNewer,
  agentVersionSupport,
  isMachineAgentKey,
} from "@bakery/contracts/coding-agents";
import { type PgDatabase, withPgTransaction } from "@bakery/persistence";
import {
  ACTIVE_ATTEMPT_STATUSES,
  appendMaintenanceEvent,
  OPERATION_COLUMNS,
  type OperationRow,
} from "./maintenance.ts";

export const AUTO_UPDATE_IDLE_WAIT_SECONDS = 7 * 24 * 60 * 60;
const AUTO_UPDATE_OFFLINE_EXPIRY_SECONDS = 24 * 60 * 60;

type Candidate = {
  organization_id: string;
  worker_host_id: string;
  agent_key: string;
  component_key: string;
  actual_version: string;
  latest_version: string;
  auto_update_set_by: string;
  inventory_revision: number;
  credential_generation: number;
  desired_mode: string;
};

export function shouldAutoUpdate(candidate: {
  agentKey: string;
  actualVersion: string;
  latestVersion: string;
}): boolean {
  return isMachineAgentKey(candidate.agentKey) &&
    agentVersionIsNewer(candidate.latestVersion, candidate.actualVersion) &&
    agentVersionSupport(candidate.agentKey, candidate.latestVersion) ===
      "supported";
}

export async function queueAutomaticAgentUpdates(
  database: PgDatabase,
): Promise<number> {
  const candidates = await database.query<Candidate>(
    `select setting.organization_id, setting.worker_host_id,
            setting.agent_key, component.component_key,
            component.actual_version, release.latest_version,
            setting.auto_update_set_by, host.inventory_revision,
            host.credential_generation, host.desired_mode
       from bakery.worker_agent_settings as setting
       join bakery.worker_hosts as host
         on host.organization_id = setting.organization_id
        and host.id = setting.worker_host_id
       join bakery.worker_components as component
         on component.organization_id = setting.organization_id
        and component.worker_host_id = setting.worker_host_id
        and component.agent_key = setting.agent_key
       join bakery.coding_agent_releases as release
         on release.agent_key = setting.agent_key
      where setting.auto_update
        and setting.auto_update_set_by is not null
        and host.status <> 'revoked' and host.desired_mode <> 'revoked'
        and component.maintenance_support -> 'verbs' ? 'update_component'
        and not exists (
          select 1 from bakery.worker_maintenance_operations as operation
           where operation.organization_id = setting.organization_id
             and operation.worker_host_id = setting.worker_host_id
             and operation.component_key = component.component_key
             and operation.target_version = release.latest_version
             and operation.trigger = 'auto'
             and operation.phase <> 'expired'
        )`,
  );
  let queued = 0;
  for (const candidate of candidates.rows) {
    if (
      !shouldAutoUpdate({
        agentKey: candidate.agent_key,
        actualVersion: candidate.actual_version,
        latestVersion: candidate.latest_version,
      })
    ) continue;
    queued += await withPgTransaction(database, async (transaction) => {
      await transaction.query(
        `select 1 from bakery.worker_hosts
          where organization_id = $1 and id = $2
          for update`,
        [candidate.organization_id, candidate.worker_host_id],
      );
      const inserted = await transaction.query<OperationRow>(
        `insert into bakery.worker_maintenance_operations (
         organization_id, worker_host_id, verb, component_key,
         target_version, requested_by, expected_inventory_revision,
         expected_credential_generation, captured_desired_mode, phase,
         trigger, deadline_at, expires_at, idempotency_key, request_digest
       )
       select $1, $2, 'update_component', $3, $4, $5, $6, $7, $8,
         case when exists (
           select 1 from bakery.job_attempts
            where organization_id = $1 and worker_host_id = $2
              and status = any($9::text[])
         ) then 'waiting_for_idle' else 'queued' end,
         'auto',
         clock_timestamp() + ($10::integer * interval '1 second'),
         clock_timestamp() + ($11::integer * interval '1 second'),
         'auto:' || gen_random_uuid()::text, 'auto'
       where not exists (
         select 1 from bakery.worker_maintenance_operations
          where worker_host_id = $2
            and verb not in ('refresh_inventory', 'verify')
            and phase not in ('succeeded', 'failed', 'canceled', 'expired')
       )
       on conflict do nothing
       returning ${OPERATION_COLUMNS}`,
        [
          candidate.organization_id,
          candidate.worker_host_id,
          candidate.component_key,
          candidate.latest_version,
          candidate.auto_update_set_by,
          candidate.inventory_revision,
          candidate.credential_generation,
          candidate.desired_mode,
          ACTIVE_ATTEMPT_STATUSES,
          AUTO_UPDATE_IDLE_WAIT_SECONDS,
          AUTO_UPDATE_OFFLINE_EXPIRY_SECONDS,
        ],
      );
      for (const row of inserted.rows) {
        await appendMaintenanceEvent(
          transaction,
          candidate.organization_id,
          row,
          crypto.randomUUID().replaceAll("-", ""),
        );
      }
      return inserted.rows.length;
    });
  }
  return queued;
}
