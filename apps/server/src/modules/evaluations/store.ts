/**
 * Evaluation batches over Postgres (issue #44 slice 1): scorers and cases,
 * immutable datasets, batch admission with one result row per required case
 * x scorer x side x repetition, the batch read with counts, coverage and the
 * gate, cancel, comparison, and the idempotent recording of an attempt. Every
 * read is organization-scoped and bounded; decisions are domain.ts.
 */

import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  evaluateCheck,
  type EvaluationCheckSpec,
} from "@bakery/contracts/evaluation-scoring";
import {
  type AgentVersionCreateConfig,
  AgentVersionCreateConfigSchema,
} from "@bakery/contracts/contracts";
import { repositoryExecutionRequirements } from "@bakery/persistence/repository-admission";
import { canonicalJson } from "../../platform/canonical-json.ts";
import {
  budgetContentDigest,
  type BudgetPolicy,
  budgetPolicyUsable,
  reserveWorkflowAction,
} from "../work/budget.ts";
import { pinStepContextInputs } from "../workflow-adapter/step-context-inputs.ts";
import { StandardError } from "@bakery/contracts/http";
import { ModelScorerConfig } from "@bakery/contracts/model-scorer-config";
import {
  appendDomainEvent,
  type PgTransactionClient,
  spendLimitsEnforced,
} from "@bakery/persistence";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import type { RunEnvironment } from "../work/run-environment.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { readBlobBytes } from "../knowledge/reads.ts";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import {
  batchStateOf,
  budgetReport,
  checkSpecOf,
  compareBatches,
  compatibility,
  corpusReport,
  emptyCounts,
  type GateBlocker,
  type GateRule,
  isMeasured,
  judgeGateCounts,
  LOCAL_RUN_MAX_INPUT_BYTES,
  LOCAL_RUN_MAX_RESULTS,
  localRunStep,
  nameComparison,
  optionalScorerProblem,
  pinSpec,
  type ReportFact,
  RESULT_STATES,
  type ResultFact,
  type ResultState,
  ResultState as State,
  resultStateOfAttempt,
  type Role,
  type UsageGroup,
  usageGroupOf,
  type UsageMeasurement,
  validatePin,
} from "./domain.ts";

/** The most result rows one batch may admit. */
export const MAX_BATCH_RESULTS = 20_000;
const TS = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

const notFound = (): never => {
  throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
};
function unprocessable(field: string, code: string): never {
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: { issues: [{ path: [field], code, message: code }] },
  });
}
const conflict = (reason: string): never => {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
};
const iso = (v: Date | string) =>
  (v instanceof Date ? v : new Date(v)).toISOString();

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON with sorted keys, so a digest does not depend on key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value as object).sort().map((k) =>
      JSON.stringify(k) + ":" + canonical((value as Record<string, unknown>)[k])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function pageLimit(limit: number | undefined): number {
  const value = limit ?? 25;
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    unprocessable("limit", "out_of_range");
  }
  return value;
}

// ---------------------------------------------------------------- scorers

type DefinitionRow = {
  id: string;
  slug: string;
  revision: number;
  evaluator_type: string;
  config: unknown;
  digest: string;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
  version: number;
  cursor_created_at?: string;
};

const definition = (row: DefinitionRow) => ({
  id: row.id,
  slug: row.slug,
  revision: Number(row.revision),
  evaluatorType: row.evaluator_type,
  config: row.config,
  digest: row.digest,
  enabled: row.enabled,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  version: Number(row.version),
});

function modelScorerConfigOf(config: unknown): ModelScorerConfig {
  const parsed = ModelScorerConfig.safeParse(config);
  if (!parsed.success) unprocessable("config", "model_scorer_config_invalid");
  return parsed.data;
}

type ScorerAgent =
  | Readonly<{ ok: true; config: AgentVersionCreateConfig }>
  | Readonly<{ ok: false; reason: string }>;

async function loadScorerAgent(
  tx: PgTransactionClient,
  organizationId: string,
  scorer: ModelScorerConfig,
): Promise<ScorerAgent> {
  const agent = (await tx.query<{ config: unknown; enabled: boolean }>(
    `select version.config, definition.enabled
       from bakery.agent_versions version
       join bakery.agent_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.agent_id
      where version.organization_id = $1 and version.id = $2`,
    [organizationId, scorer.agentVersionId],
  )).rows[0];
  if (!agent) return { ok: false, reason: "model_scorer_agent_not_found" };
  if (!agent.enabled) {
    return { ok: false, reason: "model_scorer_agent_disabled" };
  }
  const config = AgentVersionCreateConfigSchema.safeParse(agent.config);
  if (!config.success) {
    return { ok: false, reason: "model_scorer_agent_invalid" };
  }
  if (config.data.harness !== scorer.harness) {
    return { ok: false, reason: "model_scorer_agent_harness_mismatch" };
  }
  const billedModel = config.data.billing?.model;
  if (
    billedModel === undefined
      ? await spendLimitsEnforced(tx, organizationId)
      : billedModel !== scorer.model
  ) {
    return { ok: false, reason: "model_scorer_agent_model_mismatch" };
  }
  return { ok: true, config: config.data };
}

async function requireScorerAgentBilling(
  tx: PgTransactionClient,
  organizationId: string,
  scorer: ModelScorerConfig,
) {
  const agent = await loadScorerAgent(tx, organizationId, scorer);
  if (!agent.ok) unprocessable("config", agent.reason);
}

/**
 * A scorer revision. The same slug and revision again with the same content
 * answers the stored row; with other content it is a conflict, since a
 * revision never changes.
 */
export async function createDefinition(
  context: ActionContext,
  input: {
    slug: string;
    revision: number;
    evaluatorType: string;
    config: unknown;
  },
) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  const config = input.evaluatorType === "model"
    ? modelScorerConfigOf(input.config)
    : input.config;
  if (input.evaluatorType === "model") {
    await requireScorerAgentBilling(
      tx,
      organizationId,
      config as ModelScorerConfig,
    );
  }
  const digest = await sha256(canonical({
    slug: input.slug,
    revision: input.revision,
    evaluatorType: input.evaluatorType,
    config,
  }));
  const inserted = await tx.query<DefinitionRow>(
    `insert into bakery.evaluation_definitions
       (organization_id, slug, revision, evaluator_type, config, digest, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (organization_id, slug, revision) do nothing
     returning *`,
    [
      organizationId,
      input.slug,
      input.revision,
      input.evaluatorType,
      JSON.stringify(config),
      digest,
      principalId,
    ],
  );
  if (inserted.rows[0]) return definition(inserted.rows[0]);
  const existing = await tx.query<DefinitionRow>(
    "select * from bakery.evaluation_definitions where organization_id = $1 and slug = $2 and revision = $3",
    [organizationId, input.slug, input.revision],
  );
  if (existing.rows[0]?.digest !== digest) {
    conflict("evaluation_revision_exists");
  }
  return definition(existing.rows[0]);
}

export function createDefinitionLister(secret: string) {
  return async (
    context: ActionContext,
    input: { cursor?: string; limit?: number },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    const binding: CursorBinding = {
      action: "evaluationDefinitions.list",
      principalId,
      organizationId,
      ordering: "createdAt:desc,id:desc",
      filters: "{}",
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<DefinitionRow>(
      `select *, to_char(created_at at time zone 'UTC', ${TS}) as cursor_created_at
         from bakery.evaluation_definitions
        where organization_id = $1
          and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
        order by created_at desc, id desc limit $4`,
      [
        organizationId,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    return await page(found.rows, limit, definition, secret, binding);
  };
}

async function page<R extends { id: string; cursor_created_at?: string }, T>(
  rows: R[],
  limit: number,
  map: (row: R) => T,
  secret: string,
  binding: CursorBinding,
) {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map(map),
    nextCursor: rows.length > limit && last
      ? await encodeCursor(secret, binding, {
        createdAt: last.cursor_created_at!,
        id: last.id,
      })
      : null,
  };
}

// ------------------------------------------------------------------ cases

type CaseRow = {
  id: string;
  repository_id: string | null;
  name: string;
  input_artifact_version_id: string | null;
  expected: unknown;
  tags: unknown;
  revision: number;
  created_at: Date;
  updated_at: Date;
  version: number;
  cursor_created_at?: string;
};

const caseOut = (row: CaseRow) => ({
  id: row.id,
  repositoryId: row.repository_id,
  name: row.name,
  inputArtifactVersionId: row.input_artifact_version_id,
  expected: row.expected,
  tags: row.tags,
  revision: Number(row.revision),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  version: Number(row.version),
});

export async function createCase(
  context: ActionContext,
  input: {
    repositoryId: string;
    name: string;
    inputArtifactVersionId: string;
    expected: unknown;
    tags?: string[];
  },
) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  const refs = await tx.query<{ repo: boolean; input: boolean }>(
    `select exists (select 1 from bakery.repositories
                     where organization_id = $1 and id = $2) as repo,
            exists (select 1 from bakery.artifact_versions
                     where organization_id = $1 and id = $3) as input`,
    [organizationId, input.repositoryId, input.inputArtifactVersionId],
  );
  if (!refs.rows[0].repo || !refs.rows[0].input) notFound();
  const inserted = await tx.query<CaseRow>(
    `insert into bakery.evaluation_cases (organization_id, repository_id, name,
       input_artifact_version_id, expected, tags, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning *`,
    [
      organizationId,
      input.repositoryId,
      input.name,
      input.inputArtifactVersionId,
      JSON.stringify(input.expected ?? null),
      JSON.stringify(input.tags ?? []),
      principalId,
    ],
  );
  return caseOut(inserted.rows[0]);
}

export function createCaseLister(secret: string) {
  return async (
    context: ActionContext,
    input: { repositoryId?: string; cursor?: string; limit?: number },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    const binding: CursorBinding = {
      action: "evaluationCases.list",
      principalId,
      organizationId,
      ordering: "createdAt:desc,id:desc",
      filters: JSON.stringify({ repositoryId: input.repositoryId ?? null }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<CaseRow>(
      `select *, to_char(created_at at time zone 'UTC', ${TS}) as cursor_created_at
         from bakery.evaluation_cases
        where organization_id = $1
          and ($2::uuid is null or repository_id = $2)
          and ($3::timestamptz is null or (created_at, id) < ($3, $4::uuid))
        order by created_at desc, id desc limit $5`,
      [
        organizationId,
        input.repositoryId ?? null,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    return await page(found.rows, limit, caseOut, secret, binding);
  };
}

// --------------------------------------------------------------- datasets

type DatasetRow = {
  id: string;
  name: string;
  cases: { caseId: string; caseRevision: number }[];
  digest: string;
  created_at: Date;
  cursor_created_at?: string;
};

const datasetOut = (row: DatasetRow) => ({
  id: row.id,
  name: row.name,
  cases: row.cases,
  digest: row.digest,
  createdAt: iso(row.created_at),
});

/** An immutable dataset: the cases' current revisions, pinned in order. */
export async function createDataset(
  context: ActionContext,
  input: { name: string; caseIds: string[] },
) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  if (new Set(input.caseIds).size !== input.caseIds.length) {
    unprocessable("caseIds", "duplicate_case");
  }
  const found = await tx.query<{ id: string; revision: number }>(
    "select id, revision from bakery.evaluation_cases where organization_id = $1 and id = any($2::uuid[])",
    [organizationId, input.caseIds],
  );
  const revisions = new Map(found.rows.map((r) => [r.id, Number(r.revision)]));
  if (revisions.size !== input.caseIds.length) notFound();
  const cases = input.caseIds.map((caseId) => ({
    caseId,
    caseRevision: revisions.get(caseId)!,
  }));
  const digest = await sha256(canonical(cases));
  const inserted = await tx.query<DatasetRow>(
    `insert into bakery.evaluation_datasets (organization_id, name, cases, digest, created_by)
     values ($1, $2, $3, $4, $5) returning *`,
    [organizationId, input.name, JSON.stringify(cases), digest, principalId],
  );
  return datasetOut(inserted.rows[0]);
}

export function createDatasetLister(secret: string) {
  return async (
    context: ActionContext,
    input: { cursor?: string; limit?: number },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    const binding: CursorBinding = {
      action: "evaluationDatasets.list",
      principalId,
      organizationId,
      ordering: "createdAt:desc,id:desc",
      filters: "{}",
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<DatasetRow>(
      `select *, to_char(created_at at time zone 'UTC', ${TS}) as cursor_created_at
         from bakery.evaluation_datasets
        where organization_id = $1
          and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
        order by created_at desc, id desc limit $4`,
      [
        organizationId,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    return await page(found.rows, limit, datasetOut, secret, binding);
  };
}

// ---------------------------------------------------------------- batches

type ScorerPin = {
  scorerId: string;
  slug: string;
  scorerRevision: number;
  evaluatorType: string;
  /** False for an optional (sampled) model scorer; absent on a batch admitted before it existed. */
  required?: boolean;
};

type BatchRow = {
  id: string;
  dataset_id: string;
  dataset_digest: string;
  candidate: unknown;
  baseline: unknown | null;
  scorers: ScorerPin[];
  gate_rule: GateRule;
  limits: unknown;
  /** Stored at admission; null for a batch admitted before the column existed. */
  pin_digest: string | null;
  state: string;
  canceled_at: Date | null;
  canceled_by: string | null;
  completed_at: Date | null;
  run_id: string | null;
  created_at: Date;
  updated_at: Date;
  version: number;
  cursor_created_at?: string;
};

/**
 * What a pin names, for display: the definition's id and its current name, or a
 * null name when the pin names nothing this organization can resolve. The pin
 * itself stays the opaque record of what was measured; this is only a read of
 * the name it points at.
 */
async function pinDefinition(
  tx: PgTransactionClient,
  organizationId: string,
  pin: unknown,
): Promise<
  | { definitionId: string; name: string | null; catalogKey: string | null }
  | null
> {
  if (typeof pin !== "object" || pin === null) return null;
  const { kind, id } = pin as { kind?: unknown; id?: unknown };
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const source = kind === "agentVersion" || kind === "agent"
    ? "select name, null as catalog_key from bakery.agent_definitions"
    : kind === "workflowVersion" || kind === "workflow"
    ? `select name,
              case when origin_kind = 'catalog' then origin_catalog_key end
                as catalog_key
         from bakery.workflow_definitions`
    : null;
  if (source === null) {
    return { definitionId: id, name: null, catalogKey: null };
  }
  const found = await tx.query<
    { name: string; catalog_key: string | null }
  >(
    `${source} where organization_id = $1 and id = $2`,
    [organizationId, id],
  );
  return {
    definitionId: id,
    name: found.rows[0]?.name ?? null,
    catalogKey: found.rows[0]?.catalog_key ?? null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BatchCreate = {
  datasetId: string;
  candidate: unknown;
  baseline?: unknown;
  scorerIds: string[];
  optionalScorerIds?: string[];
  requireAllPassed?: boolean;
  minPassRate?: number;
  repetitions?: number;
  budgetLimitUsd?: string | number;
};

/**
 * Admits a batch and writes every required result as missing. Deterministic
 * scorers come first in the pinned order, so execution runs them first.
 */
export async function createBatch(context: ActionContext, input: BatchCreate) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  // A pin names one exact version, so a repeated run measures the same thing.
  // Hashed and stored as validated, so one version has one spelling and one digest.
  const checkedCandidate = validatePin(input.candidate);
  if (!checkedCandidate.ok) unprocessable("candidate", checkedCandidate.reason);
  const candidatePin = checkedCandidate.pin;
  let baselinePin: typeof candidatePin | null = null;
  if (input.baseline !== undefined && input.baseline !== null) {
    const checkedBaseline = validatePin(input.baseline);
    if (!checkedBaseline.ok) unprocessable("baseline", checkedBaseline.reason);
    baselinePin = checkedBaseline.pin;
  }
  const dataset = await tx.query<DatasetRow>(
    "select * from bakery.evaluation_datasets where organization_id = $1 and id = $2",
    [organizationId, input.datasetId],
  );
  if (!dataset.rows[0]) notFound();
  if (new Set(input.scorerIds).size !== input.scorerIds.length) {
    unprocessable("scorerIds", "duplicate_scorer");
  }
  const scorerRows = await tx.query<
    {
      id: string;
      slug: string;
      revision: number;
      evaluator_type: string;
      enabled: boolean;
    }
  >(
    "select id, slug, revision, evaluator_type, enabled from bakery.evaluation_definitions where organization_id = $1 and id = any($2::uuid[])",
    [organizationId, input.scorerIds],
  );
  if (scorerRows.rows.length !== input.scorerIds.length) notFound();
  if (scorerRows.rows.some((s) => !s.enabled)) {
    unprocessable("scorerIds", "scorer_disabled");
  }
  const optionalIds = input.optionalScorerIds ?? [];
  const problem = optionalScorerProblem(
    scorerRows.rows.map((s) => ({
      scorerId: s.id,
      evaluatorType: s.evaluator_type,
    })),
    optionalIds,
  );
  if (problem !== null) unprocessable(problem.field, problem.reason);
  if (
    scorerRows.rows.some((s) => s.evaluator_type === "model") &&
    !(Number(input.budgetLimitUsd ?? 0) > 0) &&
    await spendLimitsEnforced(tx, organizationId)
  ) unprocessable("budgetLimitUsd", "model_scorer_budget_required");
  const scorers: ScorerPin[] = scorerRows.rows
    .map((s) => ({
      scorerId: s.id,
      slug: s.slug,
      scorerRevision: Number(s.revision),
      evaluatorType: s.evaluator_type,
      required: !optionalIds.includes(s.id),
    }))
    .sort((a, b) =>
      (a.evaluatorType === "deterministic" ? 0 : 1) -
        (b.evaluatorType === "deterministic" ? 0 : 1) ||
      input.scorerIds.indexOf(a.scorerId) - input.scorerIds.indexOf(b.scorerId)
    );
  const repetitions = input.repetitions ?? 1;
  const roles: Role[] = baselinePin === null
    ? ["candidate"]
    : ["candidate", "baseline"];
  const cases = dataset.rows[0].cases;
  const total = cases.length * scorers.length * roles.length * repetitions;
  if (total > MAX_BATCH_RESULTS) unprocessable("datasetId", "batch_too_large");
  const rule: GateRule = {
    requireAllPassed: input.requireAllPassed ?? true,
    minPassRate: input.minPassRate ?? null,
  };
  const pinDigest = await sha256(canonical(pinSpec({
    datasetDigest: dataset.rows[0].digest,
    candidate: candidatePin,
    baseline: baselinePin,
    scorers: scorers.map((s) => ({
      scorerId: s.scorerId,
      scorerRevision: s.scorerRevision,
      required: s.required ?? true,
    })),
    repetitions,
  })));
  const batch = await tx.query<BatchRow>(
    `insert into bakery.evaluation_batches (organization_id, dataset_id,
       dataset_digest, candidate, baseline, scorers, gate_rule, limits, state,
       created_by, pin_digest)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', $9, $10) returning *`,
    [
      organizationId,
      input.datasetId,
      dataset.rows[0].digest,
      JSON.stringify(candidatePin),
      baselinePin === null ? null : JSON.stringify(baselinePin),
      JSON.stringify(scorers),
      JSON.stringify(rule),
      JSON.stringify({
        repetitions,
        budgetLimitUsd: input.budgetLimitUsd === undefined
          ? null
          : String(input.budgetLimitUsd),
      }),
      principalId,
      pinDigest,
    ],
  );
  const id = batch.rows[0].id;
  // One insert: the result grid, in case order, every row missing.
  await tx.query(
    `insert into bakery.evaluation_results (organization_id, batch_id, role,
       case_id, case_revision, ordinal, scorer_id, scorer_revision, repetition,
       state, reason, required)
     select $1, $2, role, (c.value->>'caseId')::uuid,
            (c.value->>'caseRevision')::integer, c.ordinality::integer,
            (s.value->>'scorerId')::uuid, (s.value->>'scorerRevision')::integer,
            rep, 'missing', 'Not run yet.',
            coalesce((s.value->>'required')::boolean, true)
       from jsonb_array_elements($3::jsonb) with ordinality as c
       cross join jsonb_array_elements($4::jsonb) as s
       cross join unnest($5::text[]) as role
       cross join generate_series(1, $6::integer) as rep`,
    [
      organizationId,
      id,
      JSON.stringify(cases),
      JSON.stringify(scorers),
      roles,
      repetitions,
    ],
  );
  return await batchView(tx, organizationId, id);
}

/** The batch with what it used, counts, coverage, state and gate. */
export async function batchView(
  tx: PgTransactionClient,
  organizationId: string,
  batchId: string,
) {
  const found = await tx.query<BatchRow>(
    "select * from bakery.evaluation_batches where organization_id = $1 and id = $2",
    [organizationId, batchId],
  );
  const row = found.rows[0];
  if (!row) notFound();
  return await viewOf(tx, organizationId, row);
}

async function viewOf(
  tx: PgTransactionClient,
  organizationId: string,
  row: BatchRow,
) {
  const grouped = await tx.query<
    { state: ResultState; n: string; attempted: boolean }
  >(
    `select state, count(*)::text as n, bool_or(attempt_count > 0) as attempted
       from bakery.evaluation_results
      where organization_id = $1 and batch_id = $2 and role = 'candidate' and required
      group by state`,
    [organizationId, row.id],
  );
  const counts = emptyCounts();
  let attempted = false;
  for (const g of grouped.rows) {
    if ((RESULT_STATES as string[]).includes(g.state)) {
      counts[g.state] = Number(g.n);
    }
    attempted ||= g.attempted;
  }
  const required = Object.values(counts).reduce((s, n) => s + n, 0);
  const state = batchStateOf({
    canceled: row.canceled_at !== null,
    required,
    counts,
    attempted,
  });
  const blockers = await tx.query<GateBlocker>(
    `select case_id as "caseId", scorer_id as "scorerId", state
       from bakery.evaluation_results
      where organization_id = $1 and batch_id = $2 and role = 'candidate'
        and required and state <> 'passed'
      order by ordinal, scorer_id, repetition limit 100`,
    [organizationId, row.id],
  );
  const dataset = await tx.query<{ name: string; case_count: number }>(
    "select name, jsonb_array_length(cases)::int as case_count from bakery.evaluation_datasets where organization_id = $1 and id = $2",
    [organizationId, row.dataset_id],
  );
  // The corpus report: each candidate result's history, grouped, so a batch of
  // thousands is one read. A result is interrupted if any attempt at it was.
  const history = await tx.query<
    {
      required: boolean;
      state: ResultState;
      attempted: boolean;
      interrupted: boolean;
      n: string;
    }
  >(
    `select r.required, r.state, r.attempt_count > 0 as attempted,
            exists (select 1 from bakery.evaluation_attempts a
                     where a.organization_id = r.organization_id
                       and a.result_id = r.id and a.state = 'interrupted') as interrupted,
            count(*)::text as n
       from bakery.evaluation_results r
      where r.organization_id = $1 and r.batch_id = $2 and r.role = 'candidate'
      group by 1, 2, 3, 4`,
    [organizationId, row.id],
  );
  const factsOf = (required: boolean): ReportFact[] =>
    history.rows.filter((h) => h.required === required).map((h) => ({
      state: h.state,
      attempts: h.attempted ? 1 : 0,
      interrupted: h.interrupted,
      count: Number(h.n),
    }));
  const optionalFacts = factsOf(false);
  // What the model attempts cost, from the usage ledger: each attempt's
  // worker attempt id is its delivery key, which the ledger rows carry too.
  const spent = await tx.query<
    {
      evaluator_type: string;
      measurement: UsageMeasurement | null;
      n: string;
      cost: string | null;
      since: string;
    }
  >(
    `select d.evaluator_type, u.measurement, count(*)::text as n,
            sum(u.cost)::text as cost,
            to_char(min(a.created_at) at time zone 'UTC', ${TS}) as since
       from bakery.evaluation_attempts a
       join bakery.evaluation_results r
         on r.organization_id = a.organization_id and r.id = a.result_id
       join bakery.evaluation_definitions d
         on d.organization_id = r.organization_id and d.id = r.scorer_id
       left join lateral (
         select case when count(*) = 0 then null
                     when bool_or(x.measurement = 'unknown') then 'unknown'
                     when bool_or(x.measurement = 'estimated') then 'estimated'
                     else 'reported' end as measurement,
                sum(x.cost_usd) as cost
           from bakery.usage_records x
          where x.organization_id = a.organization_id
            and x.attempt_id::text = a.delivery_key
       ) u on true
      where a.organization_id = $1 and r.batch_id = $2
      group by 1, 2`,
    [organizationId, row.id],
  );
  const usageGroups: UsageGroup[] = [];
  for (const g of spent.rows) {
    const group = usageGroupOf(
      g.evaluator_type,
      g.measurement === null
        ? null
        : { measurement: g.measurement, costUsd: g.cost },
    );
    if (group !== null) {
      usageGroups.push({
        ...group,
        count: Number(g.n),
        costUsd: group.costUsd,
        since: g.since,
      });
    }
  }
  const limitUsd = (row.limits as { budgetLimitUsd?: unknown } | null)
    ?.budgetLimitUsd;
  const scorers = row.scorers.map((s) => ({
    ...s,
    required: s.required ?? true,
  }));
  const repetitions = Number(
    (row.limits as { repetitions?: unknown } | null)?.repetitions ?? 1,
  );
  // Stored at admission; read from the pins for a batch admitted before that.
  const pinDigest = row.pin_digest ?? await sha256(canonical(pinSpec({
    datasetDigest: row.dataset_digest,
    candidate: row.candidate,
    baseline: row.baseline,
    scorers,
    repetitions,
  })));
  return {
    id: row.id,
    datasetId: row.dataset_id,
    datasetName: dataset.rows[0]?.name ?? "",
    caseCount: dataset.rows[0]?.case_count ?? 0,
    datasetDigest: row.dataset_digest,
    candidate: row.candidate,
    candidateDefinition: await pinDefinition(tx, organizationId, row.candidate),
    baseline: row.baseline,
    baselineDefinition: row.baseline === null
      ? null
      : await pinDefinition(tx, organizationId, row.baseline),
    scorers,
    repetitions,
    minPassRate: row.gate_rule.minPassRate ?? null,
    pinDigest,
    state,
    requiredCount: required,
    measuredCount: counts.passed + counts.failed,
    counts,
    budget: budgetReport(
      typeof limitUsd === "string" ? limitUsd : null,
      usageGroups,
    ),
    report: corpusReport(factsOf(true)),
    optionalReport: optionalFacts.length === 0
      ? null
      : corpusReport(optionalFacts),
    gate: judgeGateCounts(
      { required, counts, blockers: blockers.rows },
      row.gate_rule,
      state,
    ),
    hiddenCount: 0,
    canceledAt: row.canceled_at ? iso(row.canceled_at) : null,
    canceledBy: row.canceled_by,
    runId: row.run_id,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: Number(row.version),
  };
}

export async function getBatch(context: ActionContext) {
  const { transaction: tx, organizationId } = requireWorkTransaction(context);
  const id = context.params.id;
  if (!id) notFound();
  return await batchView(tx, organizationId, id);
}

export function createBatchLister(secret: string) {
  return async (
    context: ActionContext,
    input: { cursor?: string; limit?: number; pinDigest?: string },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    if (
      input.pinDigest !== undefined && !/^[0-9a-f]{64}$/.test(input.pinDigest)
    ) unprocessable("pinDigest", "pin_digest_invalid");
    const binding: CursorBinding = {
      action: "evaluationBatches.list",
      principalId,
      organizationId,
      ordering: "createdAt:desc,id:desc",
      filters: JSON.stringify({ pinDigest: input.pinDigest ?? null }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<BatchRow>(
      `select *, to_char(created_at at time zone 'UTC', ${TS}) as cursor_created_at
         from bakery.evaluation_batches
        where organization_id = $1
          and ($2::timestamptz is null or (created_at, id) < ($2, $3::uuid))
          and ($5::text is null or pin_digest = $5)
        order by created_at desc, id desc limit $4`,
      [
        organizationId,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
        input.pinDigest ?? null,
      ],
    );
    const visible = found.rows.slice(0, limit);
    const items = [];
    for (const row of visible) {
      items.push(await viewOf(tx, organizationId, row));
    }
    const last = visible.at(-1);
    return {
      items,
      nextCursor: found.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          createdAt: last.cursor_created_at!,
          id: last.id,
        })
        : null,
    };
  };
}

/**
 * Cancels a batch under the version guard: no new attempts, completed
 * results kept, still-missing results canceled with the reason.
 */
export async function cancelBatch(
  context: ActionContext,
  expectedVersion: number,
) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  const id = context.params.id;
  if (id === undefined) notFound();
  const locked = await tx.query<BatchRow>(
    "select * from bakery.evaluation_batches where organization_id = $1 and id = $2 for update",
    [organizationId, id],
  );
  const row = locked.rows[0];
  if (!row) notFound();
  if (Number(row.version) !== expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const view = await viewOf(tx, organizationId, row);
  if (view.state !== "queued" && view.state !== "running") {
    conflict("evaluation_batch_settled");
  }
  await tx.query(
    `update bakery.evaluation_results
        set state = 'canceled', reason = 'The batch was canceled before this ran.',
            updated_at = now(), version = version + 1
      where organization_id = $1 and batch_id = $2 and state = 'missing'`,
    [organizationId, id],
  );
  await tx.query(
    `update bakery.evaluation_batches
        set state = 'canceled', canceled_at = now(), canceled_by = $3,
            completed_at = now(), updated_at = now(), version = version + 1
      where organization_id = $1 and id = $2`,
    [organizationId, id, principalId],
  );
  if (row.run_id !== null) {
    await finishBatchRun(tx, organizationId, row.run_id, "canceled");
  }
  return await batchView(tx, organizationId, id);
}

// ---------------------------------------------------------------- results

type ResultRow = {
  id: string;
  batch_id: string;
  role: Role;
  case_id: string;
  case_revision: number;
  ordinal: number;
  scorer_id: string;
  scorer_revision: number;
  repetition: number;
  required: boolean;
  state: ResultState;
  reason: string | null;
  score: string | null;
  output_artifact_version_id: string | null;
  attempt_count: number;
  updated_at: Date;
};

/** A result as listed: with the name of the case it measured. */
type ListedResultRow = ResultRow & { case_name: string };

const resultOut = (row: ListedResultRow) => ({
  id: row.id,
  batchId: row.batch_id,
  role: row.role,
  caseId: row.case_id,
  caseName: row.case_name,
  caseRevision: Number(row.case_revision),
  scorerId: row.scorer_id,
  scorerRevision: Number(row.scorer_revision),
  repetition: Number(row.repetition),
  required: row.required,
  state: row.state,
  reason: row.reason,
  score: row.score === null ? null : Number(row.score),
  outputArtifactVersionId: row.output_artifact_version_id,
  attemptCount: Number(row.attempt_count),
  updatedAt: iso(row.updated_at),
});

export function createResultLister(secret: string) {
  return async (
    context: ActionContext,
    input: {
      state?: ResultState;
      required?: boolean;
      cursor?: string;
      limit?: number;
    },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    const batchId = context.params.id;
    const exists = await tx.query(
      "select 1 from bakery.evaluation_batches where organization_id = $1 and id = $2",
      [organizationId, batchId],
    );
    if (!exists.rows[0]) notFound();
    const binding: CursorBinding = {
      action: "evaluationBatchResults.list",
      principalId,
      organizationId,
      ordering: "position:asc,iteration:asc,id:asc",
      filters: JSON.stringify({
        batchId,
        state: input.state ?? null,
        required: input.required ?? null,
      }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<ListedResultRow>(
      `select r.*, c.name as case_name from bakery.evaluation_results as r
         join bakery.evaluation_cases as c
           on c.organization_id = r.organization_id and c.id = r.case_id
        where r.organization_id = $1 and r.batch_id = $2
          and ($3::text is null or r.state = $3)
          and ($4::integer is null or (r.ordinal, r.id) > ($4, $5::uuid))
          and ($7::boolean is null or r.required = $7)
        order by r.ordinal, r.id limit $6`,
      [
        organizationId,
        batchId,
        input.state ?? null,
        position?.position ?? null,
        position?.id ?? null,
        limit + 1,
        input.required ?? null,
      ],
    );
    const visible = found.rows.slice(0, limit);
    const last = visible.at(-1);
    return {
      items: visible.map(resultOut),
      nextCursor: found.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          position: Number(last.ordinal),
          iteration: 0,
          id: last.id,
        })
        : null,
    };
  };
}

type AttemptRow = {
  id: string;
  result_id: string;
  attempt_no: number;
  state: ResultState | "interrupted";
  reason: string | null;
  score: string | null;
  started_at: Date | null;
  ended_at: Date | null;
  trace_ref: string | null;
  created_at: Date;
  evaluator_type: string;
  usage_measurement: UsageMeasurement | null;
  usage_cost: string | null;
};

export function createAttemptLister(secret: string) {
  return async (
    context: ActionContext,
    input: { cursor?: string; limit?: number },
  ) => {
    const { transaction: tx, organizationId, principalId } =
      requireWorkTransaction(context);
    const limit = pageLimit(input.limit);
    const resultId = context.params.id;
    const exists = await tx.query(
      "select 1 from bakery.evaluation_results where organization_id = $1 and id = $2",
      [organizationId, resultId],
    );
    if (!exists.rows[0]) notFound();
    const binding: CursorBinding = {
      action: "evaluationAttempts.list",
      principalId,
      organizationId,
      ordering: "position:asc,iteration:asc,id:asc",
      filters: JSON.stringify({ resultId }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const found = await tx.query<AttemptRow>(
      `select a.*, d.evaluator_type, u.measurement as usage_measurement,
              u.cost as usage_cost
         from bakery.evaluation_attempts a
         join bakery.evaluation_results r
           on r.organization_id = a.organization_id and r.id = a.result_id
         join bakery.evaluation_definitions d
           on d.organization_id = r.organization_id and d.id = r.scorer_id
         left join lateral (
           select case when count(*) = 0 then null
                       when bool_or(x.measurement = 'unknown') then 'unknown'
                       when bool_or(x.measurement = 'estimated') then 'estimated'
                       else 'reported' end as measurement,
                  sum(x.cost_usd)::text as cost
             from bakery.usage_records x
            where x.organization_id = a.organization_id
              and x.attempt_id::text = a.delivery_key
         ) u on true
        where a.organization_id = $1 and a.result_id = $2
          and ($3::integer is null or a.attempt_no > $3)
        order by a.attempt_no limit $4`,
      [organizationId, resultId, position?.position ?? null, limit + 1],
    );
    const visible = found.rows.slice(0, limit);
    const last = visible.at(-1);
    return {
      items: visible.map((row) => ({
        id: row.id,
        resultId: row.result_id,
        attemptNo: Number(row.attempt_no),
        state: row.state,
        reason: row.reason,
        score: row.score === null ? null : Number(row.score),
        startedAt: row.started_at ? iso(row.started_at) : null,
        endedAt: row.ended_at ? iso(row.ended_at) : null,
        traceRef: row.trace_ref,
        usage: usageGroupOf(
          row.evaluator_type,
          row.usage_measurement === null
            ? null
            : { measurement: row.usage_measurement, costUsd: row.usage_cost },
        ),
        createdAt: iso(row.created_at),
      })),
      nextCursor: found.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          position: Number(last.attempt_no),
          iteration: 0,
          id: last.id,
        })
        : null,
    };
  };
}

export type AttemptRecord = Readonly<{
  deliveryKey: string;
  /** "interrupted": the attempt ended before it measured anything; its result is an error with the reason. */
  state: Exclude<ResultState, "missing"> | "interrupted";
  reason: string | null;
  score: number | null;
  startedAt: Date | null;
  endedAt: Date | null;
  traceRef?: string | null;
  outputArtifactVersionId?: string | null;
}>;

/**
 * Records one attempt at a result, for the executor. A duplicate delivery
 * (the same delivery key) adds nothing and answers "duplicate"; a canceled
 * batch takes no attempt and answers "canceled", so the worker's result post
 * still succeeds. Only passed and failed carry a score, and they
 * must; any other state keeps its reason and has none. The result shows the
 * latest attempt; earlier attempts stay as they were.
 */
export async function recordAttempt(
  tx: PgTransactionClient,
  organizationId: string,
  resultId: string,
  attempt: AttemptRecord,
  /** A caller that records many attempts settles the batch's state itself, once. */
  options: { settleBatch?: boolean } = {},
): Promise<"recorded" | "duplicate" | "canceled"> {
  const measured = attempt.state !== "interrupted" && isMeasured(attempt.state);
  if (measured !== (attempt.score !== null)) {
    unprocessable("score", measured ? "score_required" : "score_not_allowed");
  }
  if (attempt.score !== null && (attempt.score < 0 || attempt.score > 1)) {
    unprocessable("score", "out_of_range");
  }
  if (!measured && !attempt.reason) unprocessable("reason", "reason_required");
  // Lock order matches cancelBatch: the batch row first, then the result
  // row. The reverse order deadlocks a cancel racing a worker report, and a
  // locked batch row keeps the cancel check below current.
  const batch = await tx.query<{ canceled_at: Date | null }>(
    `select b.canceled_at from bakery.evaluation_batches b
      where b.organization_id = $1
        and b.id = (select r.batch_id from bakery.evaluation_results r
                     where r.organization_id = $1 and r.id = $2)
      for update of b`,
    [organizationId, resultId],
  );
  const batchRow = batch.rows[0];
  if (!batchRow) notFound();
  const locked = await tx.query<ResultRow>(
    `select r.* from bakery.evaluation_results r
      where r.organization_id = $1 and r.id = $2 for update of r`,
    [organizationId, resultId],
  );
  const found = locked.rows[0];
  if (!found) notFound();
  const row = { ...found, canceled_at: batchRow.canceled_at };
  const seen = await tx.query(
    "select 1 from bakery.evaluation_attempts where organization_id = $1 and result_id = $2 and delivery_key = $3",
    [organizationId, resultId, attempt.deliveryKey],
  );
  if (seen.rows[0]) return "duplicate";
  // A canceled batch takes no attempt, but the worker's result still lands:
  // the attempt is acknowledged and nothing changes.
  if (row.canceled_at !== null) return "canceled";
  await tx.query(
    `insert into bakery.evaluation_attempts (organization_id, result_id,
       attempt_no, delivery_key, state, reason, score, started_at, ended_at,
       trace_ref)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      organizationId,
      resultId,
      Number(row.attempt_count) + 1,
      attempt.deliveryKey,
      attempt.state,
      attempt.reason,
      attempt.score,
      attempt.startedAt,
      attempt.endedAt,
      attempt.traceRef ?? null,
    ],
  );
  await tx.query(
    `update bakery.evaluation_results
        set state = $3, reason = $4, score = $5,
            output_artifact_version_id = coalesce($6, output_artifact_version_id),
            attempt_count = attempt_count + 1, updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2`,
    [
      organizationId,
      resultId,
      resultStateOfAttempt(attempt.state),
      attempt.reason,
      attempt.score,
      attempt.outputArtifactVersionId ?? null,
    ],
  );
  if (options.settleBatch !== false) {
    await settleBatchState(tx, organizationId, row.batch_id);
  }
  return "recorded";
}

/**
 * Moves a batch's stored state to what its results say: completed or
 * completed_with_errors once nothing is still to run, running once something
 * has been attempted. The one place that decides it, for an attempt and for a
 * skip alike.
 */
async function settleBatchState(
  tx: PgTransactionClient,
  organizationId: string,
  batchId: string,
) {
  const view = await batchView(tx, organizationId, batchId);
  if (view.state === "completed" || view.state === "completed_with_errors") {
    const settled = await tx.query<{ run_id: string | null }>(
      `update bakery.evaluation_batches
          set state = $3, completed_at = coalesce(completed_at, now()),
              updated_at = now(), version = version + 1
        where organization_id = $1 and id = $2 and state <> $3
        returning run_id`,
      [organizationId, batchId, view.state],
    );
    const runId = settled.rows[0]?.run_id;
    if (runId) await finishBatchRun(tx, organizationId, runId, "completed");
  } else if (view.state === "running") {
    await tx.query(
      `update bakery.evaluation_batches set state = 'running', updated_at = now(),
              version = version + 1
        where organization_id = $1 and id = $2 and state = 'queued'`,
      [organizationId, batchId],
    );
  }
}

// ------------------------------------------------------- the local corpus run

type RunRow = {
  id: string;
  role: Role;
  case_id: string;
  input_artifact_version_id: string | null;
  evaluator_type: string;
  config: unknown;
};

export async function runBatch(context: ActionContext) {
  const { transaction: tx, organizationId, principalId } =
    requireWorkTransaction(context);
  const batchId = context.params.id;
  if (!batchId) notFound();
  const batch = await tx.query<
    { canceled_at: Date | null; run_id: string | null; version: number }
  >(
    `select canceled_at, run_id, version from bakery.evaluation_batches
      where organization_id = $1 and id = $2 for update`,
    [organizationId, batchId],
  );
  const locked = batch.rows[0];
  if (!locked) notFound();
  if (locked.canceled_at !== null) conflict("batch_canceled");
  if (locked.run_id === null) {
    const runId = await admitOfflineBatchRun(
      tx,
      organizationId,
      principalId,
      batchId,
    );
    await appendDomainEvent(tx, {
      organizationId,
      eventType: "evaluation.batch.run_requested",
      aggregateId: batchId,
      aggregateVersion: Number(locked.version) + 1,
      payload: { batchId },
      traceId: context.traceId,
      outboxDeliveryKey: "evaluation-batch-run:" + runId,
    });
  } else {
    await requestScoringAgain(
      tx,
      context,
      organizationId,
      batchId,
      locked.run_id,
    );
  }
  return await batchView(tx, organizationId, batchId);
}

async function requestScoringAgain(
  tx: PgTransactionClient,
  context: ActionContext,
  organizationId: string,
  batchId: string,
  runId: string,
) {
  const pending = await tx.query<{ next_version: number }>(
    `select coalesce(max(e.aggregate_version), 0) + 1 as next_version
       from bakery.evaluation_batches b
       join bakery.workflow_runs r
         on r.organization_id = b.organization_id and r.id = b.run_id
       left join bakery.domain_events e
         on e.organization_id = b.organization_id and e.aggregate_id = b.id
        and e.event_type = 'evaluation.batch.run_requested'
      where b.organization_id = $1 and b.id = $2 and r.id = $3
        and r.status = 'running'
        and b.state not in ('completed', 'completed_with_errors')
      group by b.id`,
    [organizationId, batchId, runId],
  );
  const nextVersion = pending.rows[0]?.next_version;
  if (nextVersion === undefined) return;
  await appendDomainEvent(tx, {
    organizationId,
    eventType: "evaluation.batch.run_requested",
    aggregateId: batchId,
    aggregateVersion: Number(nextVersion),
    payload: { batchId },
    traceId: context.traceId,
    outboxDeliveryKey: "evaluation-batch-run:" + runId + ":" +
      crypto.randomUUID(),
  });
}

export type BatchScoringChunk = Readonly<{
  done: boolean;
  settled: number;
}>;

export async function scoreBatchChunk(
  tx: PgTransactionClient,
  organizationId: string,
  batchId: string,
  blobStore?: OrganizationBlobStore,
  dispatch: ModelScoreDispatch = {},
): Promise<BatchScoringChunk> {
  const batch = await tx.query<
    { canceled_at: Date | null; run_id: string | null; run_status: string }
  >(
    `select b.canceled_at, b.run_id, r.status as run_status
       from bakery.evaluation_batches b
       join bakery.workflow_runs r
         on r.organization_id = b.organization_id and r.id = b.run_id
      where b.organization_id = $1 and b.id = $2
      for update of b`,
    [organizationId, batchId],
  );
  const locked = batch.rows[0];
  if (
    !locked || locked.run_id === null || locked.canceled_at !== null ||
    locked.run_status !== "running"
  ) {
    return { done: true, settled: 0 };
  }
  const runId = locked.run_id;
  const pending = await tx.query<RunRow>(
    `select r.id, r.role, r.case_id, c.input_artifact_version_id,
            d.evaluator_type, d.config
       from bakery.evaluation_results r
       join bakery.evaluation_cases c
         on c.organization_id = r.organization_id and c.id = r.case_id
       join bakery.evaluation_definitions d
         on d.organization_id = r.organization_id and d.id = r.scorer_id
      where r.organization_id = $1 and r.batch_id = $2 and r.state = 'missing'
        and not exists (
          select 1 from bakery.run_steps s
           where s.organization_id = r.organization_id and s.run_id = $4
             and s.step_key = $5 || r.id::text
        )
      order by r.ordinal, r.id limit $3`,
    [
      organizationId,
      batchId,
      LOCAL_RUN_MAX_RESULTS,
      locked.run_id,
      MODEL_SCORE_STEP_PREFIX,
    ],
  );
  const wanted = [
    ...new Set(
      pending.rows
        .filter((r) =>
          localRunStep({ role: r.role, evaluatorType: r.evaluator_type })
              .action === "check" && r.input_artifact_version_id !== null
        )
        .map((r) => r.input_artifact_version_id as string),
    ),
  ];
  const outputs = new Map<string, RecordedOutput>();
  if (wanted.length > 0) {
    const found = await tx.query<RecordedVersionRow>(
      `select id, size_bytes::text, sha256, blob_id, purged_at,
              case when blob_id is null and size_bytes <= $3
                   then content end as content
         from bakery.artifact_versions
        where organization_id = $1 and id = any($2::uuid[])`,
      [organizationId, wanted, LOCAL_RUN_MAX_INPUT_BYTES],
    );
    for (const v of found.rows) {
      outputs.set(v.id, await readRecordedOutput(v, organizationId, blobStore));
    }
  }
  const now = () => new Date();
  const policy = dispatch.budgetPolicy !== undefined &&
      budgetPolicyUsable(dispatch.budgetPolicy)
    ? dispatch.budgetPolicy
    : undefined;
  const modelPending = pending.rows.some((r) =>
    r.role === "candidate" && r.evaluator_type === "model"
  );
  const scoresModels = policy !== undefined ||
    (modelPending && !await spendLimitsEnforced(tx, organizationId));
  for (const result of pending.rows) {
    const step = localRunStep({
      role: result.role,
      evaluatorType: result.evaluator_type,
    });
    if (
      scoresModels && result.role === "candidate" &&
      result.evaluator_type === "model"
    ) {
      await dispatchModelScore(tx, {
        organizationId,
        batchId,
        runId,
        result,
        policy,
      });
      continue;
    }
    if (step.action === "skip") {
      await tx.query(
        `update bakery.evaluation_results
            set state = 'skipped', reason = $3, updated_at = now(),
                version = version + 1
          where organization_id = $1 and id = $2 and state = 'missing'`,
        [organizationId, result.id, step.reason],
      );
      continue;
    }
    const attempt = (
      verdict: {
        state: "passed" | "failed" | "error";
        score: number | null;
        reason: string | null;
      },
    ) =>
      recordAttempt(tx, organizationId, result.id, {
        ...verdict,
        deliveryKey: "local-corpus:" + result.id,
        startedAt: now(),
        endedAt: now(),
        outputArtifactVersionId: result.input_artifact_version_id,
      }, { settleBatch: false });
    const spec = checkSpecOf(result.config);
    if (!spec.ok) {
      await attempt({ state: "error", score: null, reason: spec.reason });
      continue;
    }
    const output = result.input_artifact_version_id === null
      ? undefined
      : outputs.get(result.input_artifact_version_id);
    if (output === undefined) {
      await attempt({
        state: "error",
        score: null,
        reason: "The case has no recorded output to check.",
      });
      continue;
    }
    if (output.bytes === null) {
      await attempt({ state: "error", score: null, reason: output.reason });
      continue;
    }
    await attempt(
      evaluateCheck(spec.spec as EvaluationCheckSpec, output.bytes),
    );
  }
  await settleBatchState(tx, organizationId, batchId);
  const view = await batchView(tx, organizationId, batchId);
  const settledBatch = view.state === "completed" ||
    view.state === "completed_with_errors";
  if (settledBatch) {
    await finishBatchRun(tx, organizationId, runId, "completed");
  }
  return {
    done: settledBatch || pending.rows.length < LOCAL_RUN_MAX_RESULTS,
    settled: pending.rows.length,
  };
}

export type ModelScoreDispatch = Readonly<{ budgetPolicy?: BudgetPolicy }>;

const MODEL_SCORE_ACTION = "evaluation.score";
const MODEL_SCORE_STEP_PREFIX = "evaluation.score:";
const MODEL_SCORE_OUTPUT_SCHEMA = Object.freeze({ type: "object" });

async function dispatchModelScore(
  tx: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    batchId: string;
    runId: string;
    result: RunRow;
    policy: BudgetPolicy | undefined;
  }>,
) {
  const { organizationId, runId, result } = options;
  const fail = async (reason: string, stepId?: string) => {
    if (stepId !== undefined) {
      await tx.query(
        `update bakery.run_steps
            set status = 'failed', finished_at = now(), updated_at = now(),
                error = $4::jsonb, version = version + 1
          where organization_id = $1 and run_id = $2 and id = $3`,
        [organizationId, runId, stepId, JSON.stringify({ reason })],
      );
    }
    await recordAttempt(tx, organizationId, result.id, {
      state: "error",
      score: null,
      reason,
      deliveryKey: MODEL_SCORE_STEP_PREFIX + result.id,
      startedAt: new Date(),
      endedAt: new Date(),
      outputArtifactVersionId: result.input_artifact_version_id,
    }, { settleBatch: false });
  };
  const scorer = ModelScorerConfig.safeParse(result.config);
  if (!scorer.success) {
    return await fail("The model scorer config is not valid.");
  }
  const agent = await loadScorerAgent(tx, organizationId, scorer.data);
  if (!agent.ok) {
    return await fail(
      `The scorer's agent version cannot pay for it: ${agent.reason}.`,
    );
  }
  const outputVersionId = result.input_artifact_version_id;
  if (outputVersionId === null) {
    return await fail("The case has no recorded output to score.");
  }
  const input = {
    evaluationResultId: result.id,
    outputArtifactVersionId: outputVersionId,
    rubric: scorer.data.rubric,
    outputSchema: MODEL_SCORE_OUTPUT_SCHEMA,
    ...(agent.config.billing === undefined ? { model: scorer.data.model } : {}),
  };
  const step = (await tx.query<{ id: string }>(
    `insert into bakery.run_steps (
       organization_id, run_id, step_key, position, status, input, started_at
     ) select $1, $2, $3, coalesce(max(position), 0) + 1, 'running',
              $4::jsonb, now()
         from bakery.run_steps
        where organization_id = $1 and run_id = $2
     returning id`,
    [
      organizationId,
      runId,
      MODEL_SCORE_STEP_PREFIX + result.id,
      JSON.stringify(input),
    ],
  )).rows[0];
  if (!step) throw new StandardError({ code: "STATE_CONFLICT" });
  const pinned = await pinStepContextInputs(tx, {
    organizationId,
    runId,
    slots: [{ slot: "output", value: outputVersionId }],
  });
  if (!pinned.ok) {
    return await fail(
      "The recorded output cannot be pinned for the judge.",
      step.id,
    );
  }
  const agentVersionId = scorer.data.agentVersionId;
  await tx.query("savepoint model_score_reservation");
  let reservation;
  try {
    reservation = await reserveWorkflowAction(tx, {
      organizationId,
      runId,
      runStepId: step.id,
      action: MODEL_SCORE_ACTION,
      actionVersion: options.batchId,
      contentDigest: await budgetContentDigest({
        action: MODEL_SCORE_ACTION,
        input,
        agentVersionId,
      }),
      agentVersionId,
      billing: agent.config.billing ?? null,
      policy: options.policy,
    });
  } catch (error) {
    await tx.query("rollback to savepoint model_score_reservation");
    await tx.query("release savepoint model_score_reservation");
    const reason = error instanceof StandardError &&
        error.code === "STATE_CONFLICT"
      ? (error.params as { reason?: unknown } | undefined)?.reason
      : undefined;
    if (typeof reason !== "string") throw error;
    return await fail(
      `The model scoring budget refused this result: ${reason}.`,
      step.id,
    );
  }
  await tx.query("release savepoint model_score_reservation");
  await tx.query(
    `insert into bakery.jobs (
       organization_id, run_step_id, action, input, status, available_at,
       priority, max_attempts, requirements, agent_version_id, agent_config,
       skill_refs, billing, installation_reservation_id, context_inputs
     ) values ($1, $2, $3, $4::jsonb, 'queued', now(), 0, 1, $5::jsonb, $6,
               $7::jsonb, '[]'::jsonb, $8::jsonb, $9, $10::jsonb)
     on conflict (run_step_id, action) do nothing`,
    [
      organizationId,
      step.id,
      MODEL_SCORE_ACTION,
      JSON.stringify(input),
      canonicalJson(repositoryExecutionRequirements(null, MODEL_SCORE_ACTION)),
      agentVersionId,
      canonicalJson(agent.config),
      JSON.stringify(agent.config.billing ?? null),
      reservation?.installationReservationId ?? null,
      JSON.stringify(pinned.inputs),
    ],
  );
}

const BATCH_RUN_ENVIRONMENT: RunEnvironment = "offline";
const BATCH_RUN_STEP_KEY = "evaluation.score";

async function admitOfflineBatchRun(
  tx: PgTransactionClient,
  organizationId: string,
  principalId: string,
  batchId: string,
): Promise<string> {
  const runId = crypto.randomUUID();
  const snapshot = {
    schemaVersion: 1,
    kind: "evaluation",
    evaluationBatchId: batchId,
  };
  await tx.query(
    `insert into bakery.workflow_runs (
       id, organization_id, kind, task_id, workflow_version_id, requested_by,
       status, snapshot, budget_limit_usd, environment, started_at
     ) select $1, $2, 'evaluation', null, null, $3, 'running', $4::jsonb,
              coalesce((b.limits->>'budgetLimitUsd')::numeric, 0), $5, now()
         from bakery.evaluation_batches b
        where b.organization_id = $2 and b.id = $6`,
    [
      runId,
      organizationId,
      principalId,
      JSON.stringify(snapshot),
      BATCH_RUN_ENVIRONMENT,
      batchId,
    ],
  );
  await tx.query(
    `insert into bakery.run_steps (
       organization_id, run_id, step_key, position, status, input, started_at
     ) values ($1, $2, $3, 0, 'running', $4::jsonb, now())`,
    [organizationId, runId, BATCH_RUN_STEP_KEY, JSON.stringify({ batchId })],
  );
  await tx.query(
    `update bakery.evaluation_batches
        set run_id = $3, updated_at = now(), version = version + 1
      where organization_id = $1 and id = $2`,
    [organizationId, batchId, runId],
  );
  return runId;
}

async function finishBatchRun(
  tx: PgTransactionClient,
  organizationId: string,
  runId: string,
  status: "completed" | "canceled",
) {
  await tx.query(
    `update bakery.run_steps
        set status = $3, finished_at = coalesce(finished_at, now()),
            updated_at = now(), version = version + 1
      where organization_id = $1 and run_id = $2 and status = 'running'`,
    [organizationId, runId, status],
  );
  await tx.query(
    `update bakery.workflow_runs
        set status = $3, finished_at = coalesce(finished_at, now()),
            updated_at = now(), version = version + 1
      where organization_id = $1 and id = $2 and status = 'running'`,
    [organizationId, runId, status],
  );
}

/** A recorded output's bytes, or the plain reason a local check cannot read them. */
type RecordedOutput =
  | { bytes: Uint8Array; reason?: undefined }
  | { bytes: null; reason: string };

interface RecordedVersionRow {
  id: string;
  size_bytes: string;
  sha256: string;
  blob_id: string | null;
  purged_at: Date | null;
  content: Uint8Array | null;
}

/**
 * One recorded output, read within the cap a local check reads.
 *
 * The three shapes a version can have each get their own answer: inline bytes
 * are returned, a blob is read through the object store (verified against the
 * version's digest and size), and a version retention has removed says so
 * instead of being reported as too large.
 */
async function readRecordedOutput(
  version: RecordedVersionRow,
  organizationId: string,
  blobStore: OrganizationBlobStore | undefined,
): Promise<RecordedOutput> {
  if (version.purged_at !== null) {
    return {
      bytes: null,
      reason:
        "The recorded output was removed by retention, so it cannot be checked.",
    };
  }
  const size = Number(version.size_bytes);
  if (size > LOCAL_RUN_MAX_INPUT_BYTES) {
    return {
      bytes: null,
      reason: "The recorded output is " + size + " bytes, over the " +
        LOCAL_RUN_MAX_INPUT_BYTES + " a local check reads.",
    };
  }
  if (version.blob_id !== null) {
    if (blobStore === undefined) {
      return {
        bytes: null,
        reason:
          "This server has no object store to read the recorded output from.",
      };
    }
    try {
      return {
        bytes: await readBlobBytes(blobStore, organizationId, {
          size_bytes: size,
          sha256: version.sha256,
        }),
      };
    } catch {
      return {
        bytes: null,
        reason:
          "The recorded output could not be read back from the object store.",
      };
    }
  }
  if (version.content === null) {
    return { bytes: null, reason: "The recorded output has no stored bytes." };
  }
  return { bytes: new Uint8Array(version.content) };
}

// -------------------------------------------------------------- comparison

async function facts(
  tx: PgTransactionClient,
  organizationId: string,
  batchId: string,
) {
  const found = await tx.query<ListedResultRow>(
    `select r.*, c.name as case_name from bakery.evaluation_results as r
       join bakery.evaluation_cases as c
         on c.organization_id = r.organization_id and c.id = r.case_id
      where r.organization_id = $1 and r.batch_id = $2 and r.role = 'candidate'
      order by r.ordinal, r.id limit $3`,
    [organizationId, batchId, MAX_BATCH_RESULTS],
  );
  return found.rows.map((r): ResultFact & { caseName: string } => ({
    caseName: r.case_name,
    role: r.role,
    caseId: r.case_id,
    caseRevision: Number(r.case_revision),
    scorerId: r.scorer_id,
    scorerRevision: Number(r.scorer_revision),
    repetition: Number(r.repetition),
    state: r.state,
    score: r.score === null ? null : Number(r.score),
    required: r.required,
  }));
}

/** Compares the path batch (left) with another batch of the organization. */
export async function compare(
  context: ActionContext,
  input: { other: string },
) {
  const { transaction: tx, organizationId } = requireWorkTransaction(context);
  const read = async (id: string | undefined) => {
    const found = await tx.query<BatchRow & { cases: DatasetRow["cases"] }>(
      `select b.*, d.cases from bakery.evaluation_batches b
         join bakery.evaluation_datasets d
           on d.organization_id = b.organization_id and d.id = b.dataset_id
        where b.organization_id = $1 and b.id = $2`,
      [organizationId, id],
    );
    return found.rows[0] ?? notFound();
  };
  const left = await read(context.params.id);
  const right = await read(input.other);
  const pins = (b: typeof left) => ({
    datasetId: b.dataset_id,
    datasetDigest: b.dataset_digest,
    cases: b.cases,
    scorers: b.scorers.map((s) => ({
      scorerId: s.scorerId,
      scorerRevision: s.scorerRevision,
    })),
  });
  const verdict = compatibility(pins(left), pins(right));
  if (!verdict.compatible) {
    return {
      compatible: false,
      reason: verdict.reason,
      measures: [],
      cases: [],
      onlyLeft: [],
      onlyRight: [],
    };
  }
  const leftFacts = await facts(tx, organizationId, left.id);
  const rightFacts = await facts(tx, organizationId, right.id);
  const named = nameComparison(compareBatches(leftFacts, rightFacts), {
    cases: new Map(
      [...leftFacts, ...rightFacts].map((f) => [f.caseId, f.caseName]),
    ),
    scorers: new Map(
      [...left.scorers, ...right.scorers].map((s) => [s.scorerId, s.slug]),
    ),
  });
  return { compatible: true, reason: null, ...named };
}

export { State as EvaluationResultState };
