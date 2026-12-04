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
  | "media_connection_ambiguous"
  | "media_connection_unusable";

export type MediaConnectionCandidate = Readonly<{ id: string; label: string }>;

export type MediaConnectionChoice =
  | Readonly<{ connectionId: string }>
  | Readonly<{
    problem: MediaConnectionProblem;
    tools: readonly string[];
    candidates: readonly MediaConnectionCandidate[];
  }>;

const MEDIA_CANDIDATES_SHOWN = 12;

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
  if (Array.isArray(node)) {
    return node.map((child) => withMediaConnection(child, connectionId));
  }
  if (!isRecord(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map((
      [key, child],
    ) => [
      key,
      key === "connectionId" && child === MEDIA_REFERENCE
        ? connectionId
        : withMediaConnection(child, connectionId),
    ]),
  );
}

export function presetMediaTools(
  preset: WorkflowPresetDefinition,
): readonly string[] {
  return [...mediaToolsOf(preset.spec, new Set())].sort();
}

export function chooseMediaConnection(
  tools: readonly string[],
  offered: readonly MediaConnectionCandidate[],
  chosenId?: string,
): MediaConnectionChoice {
  const candidates = offered.slice(0, MEDIA_CANDIDATES_SHOWN);
  if (chosenId !== undefined) {
    return offered.some((candidate) => candidate.id === chosenId)
      ? { connectionId: chosenId }
      : { problem: "media_connection_unusable", tools, candidates };
  }
  if (offered.length === 0) {
    return { problem: "media_connection_missing", tools, candidates };
  }
  if (offered.length > 1) {
    return { problem: "media_connection_ambiguous", tools, candidates };
  }
  return { connectionId: offered[0]!.id };
}

export function mediaConnectionRefusal(
  refusal: Extract<MediaConnectionChoice, { problem: string }>,
): StandardError {
  return new StandardError({
    code: "STATE_CONFLICT",
    params: {
      reason: refusal.problem,
      issues: [
        ...refusal.tools.map((tool) => ({
          path: ["mediaTools", tool],
          code: "media_tool_required",
          message: `A media connection must offer the tool ${tool}`,
        })),
        ...refusal.candidates.map((candidate) => ({
          path: ["mediaConnectionId", candidate.id],
          code: "media_connection_candidate",
          message: candidate.label,
        })),
      ],
    },
  });
}

export async function findMediaConnection(
  transaction: PgTransactionClient,
  organizationId: string,
  preset: WorkflowPresetDefinition,
  chosenId?: string,
): Promise<MediaConnectionChoice> {
  const tools = presetMediaTools(preset);
  const offered = await transaction.query<MediaConnectionCandidate>(
    `select c.id, c.label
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
      order by c.label, c.id`,
    [organizationId, JSON.stringify(tools), tools],
  );
  return chooseMediaConnection(tools, offered.rows, chosenId);
}

export type MediaChoiceFacts = Readonly<{
  connections: readonly Readonly<{ id: string; name: string }>[];
  missingToolCount: number;
  tools: readonly string[];
  problem: MediaConnectionProblem | null;
}>;

const MEDIA_CONNECTIONS_LISTED = 50;

export async function readMediaChoice(
  transaction: PgTransactionClient,
  organizationId: string,
  preset: WorkflowPresetDefinition,
): Promise<MediaChoiceFacts> {
  const tools = presetMediaTools(preset);
  const found = await transaction.query<
    { id: string; label: string; usable: boolean }
  >(
    `select c.id, c.label,
            (c.enabled_capabilities @> $2::jsonb and offered.count = cardinality($3::text[])) as usable
       from bakery.mcp_connections c
       join lateral (
         select manifest from bakery.mcp_capability_snapshots
          where organization_id = c.organization_id and connection_id = c.id
          order by observed_at desc, id desc limit 1
       ) s on true
       cross join lateral (
         select count(distinct tool ->> 'name') as count
           from jsonb_array_elements(coalesce(s.manifest -> 'tools', '[]'::jsonb)) tool
          where tool ->> 'name' = any($3::text[])
       ) offered
      where c.organization_id = $1 and c.status = 'enabled'
        and c.owner_principal_id is null
        and (offered.count > 0 or c.enabled_capabilities ?| $3::text[])
      order by c.label, c.id`,
    [organizationId, JSON.stringify(tools), tools],
  );
  const usable = found.rows.filter((row) => row.usable);
  const choice = chooseMediaConnection(tools, usable);
  return {
    connections: usable.slice(0, MEDIA_CONNECTIONS_LISTED).map((row) => ({
      id: row.id,
      name: row.label,
    })),
    missingToolCount: found.rows.length - usable.length,
    tools,
    problem: "problem" in choice ? choice.problem : null,
  };
}

export async function bindPresetMedia(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    principalId: string;
    workflowId: string;
    workflowVersionId: string;
    preset: WorkflowPresetDefinition;
    chosenConnectionId?: string;
  }>,
): Promise<string> {
  const found = await findMediaConnection(
    transaction,
    facts.organizationId,
    facts.preset,
    facts.chosenConnectionId,
  );
  if ("problem" in found) throw mediaConnectionRefusal(found);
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
  if (current.rows.length === 0) {
    await writeToolCallBindings(transaction, {
      organizationId: facts.organizationId,
      workflowVersionId: facts.workflowVersionId,
      pins,
    });
    return found.connectionId;
  }
  const pinned = current.rows.length === pins.length &&
    pins.every((pin) =>
      current.rows.some((row) =>
        row.step_key === pin.stepKey &&
        row.connection_id === pin.connectionId &&
        row.digest === pin.snapshotDigest
      )
    );
  if (!pinned) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "media_connection_changed" },
    });
  }
  return found.connectionId;
}
