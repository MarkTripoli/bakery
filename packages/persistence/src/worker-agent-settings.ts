import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "./postgres.ts";
import { appendAudit } from "./event-audit.ts";
import type { RequestMetadata } from "./types.ts";

export type AgentSetting = {
  agentKey: string;
  enabled: boolean;
  position: number;
  isDefault: boolean;
  autoUpdate: boolean;
};

export type AgentSettingChange = {
  enabled?: boolean;
  position?: number;
  isDefault?: boolean;
  autoUpdate?: boolean;
};

function inListOrder(settings: readonly AgentSetting[]): AgentSetting[] {
  return [...settings]
    .sort((a, b) =>
      a.position - b.position ||
      (a.agentKey < b.agentKey ? -1 : a.agentKey > b.agentKey ? 1 : 0)
    )
    .map((setting) => ({ ...setting }));
}

function withOneEnabledDefault(ordered: AgentSetting[]): AgentSetting[] {
  const kept =
    ordered.find((setting) => setting.isDefault && setting.enabled) ??
      ordered.find((setting) => setting.enabled);
  for (const setting of ordered) setting.isDefault = setting === kept;
  return ordered;
}

export function applyAgentSettingChange(
  settings: readonly AgentSetting[],
  agentKey: string,
  change: AgentSettingChange,
): AgentSetting[] {
  const ordered = inListOrder(settings);
  const index = ordered.findIndex((setting) => setting.agentKey === agentKey);
  const target = ordered[index];
  if (target === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (change.enabled !== undefined) target.enabled = change.enabled;
  if (change.autoUpdate !== undefined) target.autoUpdate = change.autoUpdate;
  if (change.position !== undefined) {
    if (!Number.isInteger(change.position) || change.position < 1) {
      throw new StandardError({ code: "UNPROCESSABLE" });
    }
    ordered.splice(index, 1);
    ordered.splice(
      Math.min(change.position, ordered.length + 1) - 1,
      0,
      target,
    );
  }
  ordered.forEach((setting, at) => {
    setting.position = at + 1;
  });
  if (change.isDefault === true) {
    if (!target.enabled) throw new StandardError({ code: "UNPROCESSABLE" });
    for (const setting of ordered) setting.isDefault = setting === target;
  } else if (
    change.isDefault === false && target.isDefault && target.enabled
  ) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  return withOneEnabledDefault(ordered);
}

export function newlyDetectedAgentSettings(
  settings: readonly AgentSetting[],
  detectedAgentKeys: readonly string[],
): AgentSetting[] {
  const known = new Set(settings.map((setting) => setting.agentKey));
  let lastPosition = settings.reduce(
    (highest, setting) => Math.max(highest, setting.position),
    0,
  );
  let hasDefault = settings.some((setting) =>
    setting.isDefault && setting.enabled
  );
  const added: AgentSetting[] = [];
  for (const agentKey of detectedAgentKeys) {
    if (known.has(agentKey)) continue;
    known.add(agentKey);
    lastPosition += 1;
    added.push({
      agentKey,
      enabled: true,
      position: lastPosition,
      isDefault: !hasDefault,
      autoUpdate: false,
    });
    hasDefault = true;
  }
  return added;
}

type StoredAgentSetting = AgentSetting & { id: string; version: number };

async function lockHostAgentSettings(
  transaction: PgTransactionClient,
  organizationId: string,
  workerHostId: string,
): Promise<StoredAgentSetting[] | null> {
  const host = await transaction.query<{ id: string }>(
    `select id from bakery.worker_hosts
     where organization_id = $1 and id = $2
     for update`,
    [organizationId, workerHostId],
  );
  if (host.rows.length === 0) return null;
  const rows = await transaction.query<StoredAgentSetting>(
    `select id, agent_key as "agentKey", enabled, position,
            is_default as "isDefault", auto_update as "autoUpdate", version
     from bakery.worker_agent_settings
     where organization_id = $1 and worker_host_id = $2
     order by position asc, agent_key asc
     for update`,
    [organizationId, workerHostId],
  );
  return rows.rows;
}

export async function recordDetectedAgentSettings(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    workerHostId: string;
    agentKeys: readonly string[];
  },
): Promise<void> {
  if (options.agentKeys.length === 0) return;
  const stored = await lockHostAgentSettings(
    transaction,
    options.organizationId,
    options.workerHostId,
  );
  if (stored === null) return;
  for (const setting of newlyDetectedAgentSettings(stored, options.agentKeys)) {
    await transaction.query(
      `insert into bakery.worker_agent_settings (
         organization_id, worker_host_id, agent_key, enabled, position,
         is_default, auto_update
       ) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (worker_host_id, agent_key) do nothing`,
      [
        options.organizationId,
        options.workerHostId,
        setting.agentKey,
        setting.enabled,
        setting.position,
        setting.isDefault,
        setting.autoUpdate,
      ],
    );
  }
}

export async function updateWorkerAgentSetting(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    agentKey: string;
    expectedVersion: number;
    change: AgentSettingChange;
    metadata: RequestMetadata;
    now: Date;
  },
): Promise<{ settingId: string; changed: boolean }> {
  const stored = await lockHostAgentSettings(
    transaction,
    options.organizationId,
    options.workerHostId,
  );
  const target = stored?.find((setting) =>
    setting.agentKey === options.agentKey
  );
  if (stored === null || stored === undefined || target === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (target.version !== options.expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const next = applyAgentSettingChange(
    stored,
    options.agentKey,
    options.change,
  );
  const autoUpdateChanged = options.change.autoUpdate !== undefined &&
    options.change.autoUpdate !== target.autoUpdate;
  let changed = false;
  for (const setting of next) {
    const before = stored.find((row) => row.agentKey === setting.agentKey)!;
    const settingChanged = before.enabled !== setting.enabled ||
      before.position !== setting.position ||
      before.isDefault !== setting.isDefault ||
      before.autoUpdate !== setting.autoUpdate;
    if (!settingChanged) continue;
    changed = true;
    const recordsAutoUpdate = autoUpdateChanged && before.id === target.id;
    await transaction.query(
      `update bakery.worker_agent_settings
       set enabled = $3, position = $4, is_default = $5, auto_update = $6,
           auto_update_set_by = case when $7::boolean then $8::uuid
             else auto_update_set_by end,
           auto_update_set_at = case when $7::boolean then $9::timestamptz
             else auto_update_set_at end,
           updated_at = current_timestamp, version = version + 1
       where organization_id = $1 and id = $2`,
      [
        options.organizationId,
        before.id,
        setting.enabled,
        setting.position,
        setting.isDefault,
        setting.autoUpdate,
        recordsAutoUpdate,
        options.principalId,
        options.now.toISOString(),
      ],
    );
  }
  if (changed) {
    const after = next.find((setting) =>
      setting.agentKey === options.agentKey
    )!;
    await appendAudit(transaction, {
      organizationId: options.organizationId,
      principalId: options.principalId,
      operation: "workerAgents.update",
      resourceType: "worker_agent_setting",
      resourceId: target.id,
      requestId: options.metadata.requestId,
      traceId: options.metadata.traceId,
      details: {
        workerHostId: options.workerHostId,
        agentKey: options.agentKey,
        enabled: after.enabled,
        position: after.position,
        isDefault: after.isDefault,
        autoUpdate: after.autoUpdate,
        autoUpdateChanged,
      },
    });
  }
  return { settingId: target.id, changed };
}
