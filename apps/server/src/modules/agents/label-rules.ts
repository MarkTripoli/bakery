import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { requireCommandMetadata, StandardError } from "@bakery/contracts/http";
import { AgentImplementedAction } from "@bakery/contracts/implemented-actions";
import {
  LabelBehavioursSchema,
  normalizeLabelName,
  TrustedActorsSchema,
} from "@bakery/contracts/label-rules";
import { appendAudit } from "@bakery/persistence";
import { boundedPostgresMutation } from "../../platform/bounded-mutation.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";

type LabelRule = z.output<typeof contractSchemas.LabelRule>;
type LabelRulePage = z.output<typeof contractSchemas["Page<LabelRule>"]>;
type LabelRuleCreate = z.output<typeof contractSchemas.LabelRuleCreate>;
type LabelRuleUpdate = z.output<typeof contractSchemas.LabelRuleUpdate>;
type CursorQuery = z.output<typeof contractSchemas.CursorQuery>;

type LabelRuleRow = {
  id: string;
  name: string;
  description: string;
  behaviours: unknown;
  trusted_actors: unknown;
  enabled: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
};

const LABEL_RULE_COLUMNS =
  "id, name, description, behaviours, trusted_actors, enabled, created_at, updated_at, version";
const LABEL_RULES_ORDERING = "createdAt:desc,id:desc";
const DEFAULT_PAGE_SIZE = 25;

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function toLabelRule(row: LabelRuleRow): LabelRule {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    behaviours: LabelBehavioursSchema.parse(row.behaviours),
    trustedActors: TrustedActorsSchema.parse(row.trusted_actors),
    enabled: row.enabled,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    version: row.version,
  };
}

async function auditLabelRule(
  context: ActionContext,
  operation: string,
  resourceId: string,
): Promise<void> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation,
    resourceType: "label_rule",
    resourceId,
    requestId: context.requestId,
    traceId: context.traceId,
  });
}

export function createLabelRulesListHandler(secret: string) {
  return async (
    context: ActionContext,
    query: CursorQuery,
  ): Promise<LabelRulePage> => {
    const { transaction, organizationId, principalId } = requireWorkTransaction(
      context,
    );
    const binding: CursorBinding = {
      action: AgentImplementedAction.LabelRulesList,
      principalId,
      organizationId,
      ordering: LABEL_RULES_ORDERING,
      filters: "{}",
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, query.cursor, binding);
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const result = await transaction.query<
      LabelRuleRow & { cursor_created_at: string }
    >(
      `select ${LABEL_RULE_COLUMNS},
          to_char(
            created_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          ) as cursor_created_at
         from bakery.label_rules
        where organization_id = $1
          and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
        order by created_at desc, id desc
        limit $4`,
      [
        organizationId,
        position && "createdAt" in position ? position.createdAt : null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    const visible = result.rows.slice(0, limit);
    const last = visible.at(-1);
    return {
      items: visible.map(toLabelRule),
      nextCursor: result.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          createdAt: last.cursor_created_at,
          id: last.id,
        })
        : null,
    };
  };
}

export async function getLabelRule(
  context: ActionContext,
): Promise<LabelRule> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const id = context.params.id;
  if (!id) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const found = await transaction.query<LabelRuleRow>(
    `select ${LABEL_RULE_COLUMNS}
       from bakery.label_rules
      where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  const row = found.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return toLabelRule(row);
}

export async function createLabelRule(
  context: ActionContext,
  input: LabelRuleCreate,
): Promise<LabelRule> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const id = crypto.randomUUID();
  const name = input.name.trim();
  const inserted = await boundedPostgresMutation(() =>
    transaction.query<LabelRuleRow>(
      `insert into bakery.label_rules (
         id, organization_id, name, normalized_name, description,
         behaviours, trusted_actors
       ) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
       returning ${LABEL_RULE_COLUMNS}`,
      [
        id,
        organizationId,
        name,
        normalizeLabelName(name),
        input.description.trim(),
        JSON.stringify(LabelBehavioursSchema.parse(input.behaviours)),
        JSON.stringify(TrustedActorsSchema.parse(input.trustedActors ?? [])),
      ],
    )
  );
  const row = inserted.rows[0];
  if (!row) throw new Error("LABEL_RULE_INSERT_FAILED");
  await auditLabelRule(context, AgentImplementedAction.LabelRulesCreate, id);
  return toLabelRule(row);
}

export async function updateLabelRule(
  context: ActionContext,
  input: LabelRuleUpdate,
): Promise<LabelRule> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const id = context.params.id;
  if (!id) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const { expectedVersion } = requireCommandMetadata(context);
  if (expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  const name = input.name?.trim();
  const behaviours = input.behaviours === undefined
    ? null
    : JSON.stringify(LabelBehavioursSchema.parse(input.behaviours));
  const trustedActors = input.trustedActors === undefined
    ? null
    : JSON.stringify(TrustedActorsSchema.parse(input.trustedActors));
  const updated = await boundedPostgresMutation(() =>
    transaction.query<LabelRuleRow>(
      `update bakery.label_rules
          set name = coalesce($4, name),
              normalized_name = coalesce($5, normalized_name),
              description = coalesce($6, description),
              behaviours = coalesce($7::jsonb, behaviours),
              trusted_actors = coalesce($8::jsonb, trusted_actors),
              enabled = coalesce($9, enabled),
              updated_at = now(),
              version = version + 1
        where organization_id = $1 and id = $2 and version = $3
        returning ${LABEL_RULE_COLUMNS}`,
      [
        organizationId,
        id,
        expectedVersion,
        name ?? null,
        name === undefined ? null : normalizeLabelName(name),
        input.description?.trim() ?? null,
        behaviours,
        trustedActors,
        input.enabled ?? null,
      ],
    )
  );
  const row = updated.rows[0];
  if (!row) {
    const visible = await transaction.query(
      "select 1 from bakery.label_rules where organization_id = $1 and id = $2",
      [organizationId, id],
    );
    throw new StandardError({
      code: visible.rows.length === 1
        ? "PRECONDITION_FAILED"
        : "RESOURCE_NOT_FOUND",
    });
  }
  await auditLabelRule(context, AgentImplementedAction.LabelRulesUpdate, id);
  return toLabelRule(row);
}
