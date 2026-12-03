import { StandardError } from "@bakery/contracts/http";
import type { WorkflowPresetDefinition } from "@bakery/contracts/workflow-presets";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  checkToolCallPins,
  writeToolCallBindings,
} from "../workflows/version-tool-bindings.ts";

export const PRESET_MEDIA_INPUT = "media";
const MEDIA_REFERENCE = "$input.media";

export type MediaConnectionProblem =
  | "media_connection_missing"
  | "media_connection_ambiguous";

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function presetDeclaresMedia(preset: WorkflowPresetDefinition): boolean {
  const inputs = (preset.spec as { inputs?: unknown }).inputs;
  return isRecord(inputs) && Object.hasOwn(inputs, PRESET_MEDIA_INPUT);
}

function mediaToolsOf(node: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    for (const child of node) mediaToolsOf(child, into);
  } else if (isRecord(node)) {
    const input = node.with;
    if (
      node.uses === "tool.call" && isRecord(input) &&
      input.connectionId === MEDIA_REFERENCE && typeof input.tool === "string"
    ) {
      into.add(input.tool);
    }
    for (const child of Object.values(node)) mediaToolsOf(child, into);
  }
  return into;
}

function withMediaConnection(node: unknown, connectionId: string): unknown {
  if (node === MEDIA_REFERENCE) return connectionId;
  if (Array.isArray(node)) {
    return node.map((child) => withMediaConnection(child, connectionId));
  }
  if (!isRecord(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map((
      [key, child],
    ) => [key, withMediaConnection(child, connectionId)]),
  );
}

export async function findMediaConnection(
  transaction: PgTransactionClient,
  organizationId: string,
  preset: WorkflowPresetDefinition,
): Promise<Readonly<{ connectionId: string }> | MediaConnectionProblem> {
  const tools = [...mediaToolsOf(preset.spec, new Set())];
  const offered = await transaction.query<{ id: string }>(
    `select c.id
       from bakery.mcp_connections c
       join lateral (
         select manifest from bakery.mcp_capability_snapshots
          where organization_id = c.organization_id and connection_id = c.id
          order by observed_at desc, id desc limit 1
       ) s on true
      where c.organization_id = $1 and c.status = 'enabled'
        and c.owner_principal_id is null
        and c.enabled_capabilities @> $2::jsonb
        and (
          select count(distinct tool ->> 'name')
            from jsonb_array_elements(coalesce(s.manifest -> 'tools', '[]'::jsonb)) tool
           where tool ->> 'name' = any($3::text[])
        ) = cardinality($3::text[])
      order by c.id`,
    [organizationId, JSON.stringify(tools), tools],
  );
  if (offered.rows.length === 0) return "media_connection_missing";
  if (offered.rows.length > 1) return "media_connection_ambiguous";
  return { connectionId: offered.rows[0]!.id };
}

export async function bindPresetMedia(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    principalId: string;
    workflowId: string;
    workflowVersionId: string;
    preset: WorkflowPresetDefinition;
  }>,
): Promise<string> {
  const found = await findMediaConnection(
    transaction,
    facts.organizationId,
    facts.preset,
  );
  if (typeof found === "string") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: found },
    });
  }
  await transaction.query(
    `select pg_advisory_xact_lock(hashtextextended($1, 0))`,
    [`preset-media:${facts.organizationId}:${facts.workflowVersionId}`],
  );
  const { issues, pins } = await checkToolCallPins(transaction, {
    organizationId: facts.organizationId,
    principalId: facts.principalId,
    workflowId: facts.workflowId,
    definition: withMediaConnection(facts.preset.spec, found.connectionId),
  });
  if (issues.length > 0 || pins.length === 0) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "media_connection_unusable" },
    });
  }
  const current = await transaction.query<
    { step_key: string; connection_id: string; digest: string }
  >(
    `select step_key, mcp_connection_id as connection_id,
            mcp_snapshot_digest as digest
       from bakery.capability_bindings
      where organization_id = $1 and workflow_version_id = $2
        and step_key = any($3::text[])`,
    [
      facts.organizationId,
      facts.workflowVersionId,
      pins.map((pin) => pin.stepKey),
    ],
  );
  const pinned = current.rows.length === pins.length &&
    pins.every((pin) =>
      current.rows.some((row) =>
        row.step_key === pin.stepKey &&
        row.connection_id === pin.connectionId &&
        row.digest === pin.snapshotDigest
      )
    );
  if (!pinned) {
    await transaction.query(
      `delete from bakery.capability_bindings
        where organization_id = $1 and workflow_version_id = $2
          and step_key = any($3::text[])`,
      [
        facts.organizationId,
        facts.workflowVersionId,
        pins.map((pin) => pin.stepKey),
      ],
    );
    await writeToolCallBindings(transaction, {
      organizationId: facts.organizationId,
      workflowVersionId: facts.workflowVersionId,
      pins,
    });
  }
  return found.connectionId;
}
