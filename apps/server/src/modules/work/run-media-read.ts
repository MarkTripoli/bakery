import type { z } from "zod";
import { contractSchemas } from "@bakery/contracts/contracts";
import {
  type PresetMediaRead,
  WORKFLOW_PRESETS,
  type WorkflowPresetDefinition,
} from "@bakery/contracts/workflow-presets";
import type { PgTransactionClient } from "../../platform/database.ts";
import { StandardError } from "@bakery/contracts/http";
import {
  formatMicroUsd,
  parseMicroUsd,
  readRunBudgetSummary,
} from "./budget.ts";
import { EFFECT_FAILURE_CODES } from "../effects/schema.ts";
import { MCP_TOOL_CALL_FAILURES } from "../mcp/tool-transport.ts";
import { TOOL_CALL_FAILURES } from "../tool-call/tool-call-step.ts";

type RunMedia = z.output<typeof contractSchemas.RunMedia>;
type StageState = RunMedia["stages"][number]["state"];
type SceneState = RunMedia["scenes"][number]["state"];

type StepRow = Readonly<{
  id: string;
  step_key: string;
  status: string;
  input: unknown;
  output: unknown;
  error: unknown;
  started_at: Date | null;
  cost_usd: string | null;
  clip_duration_ms: string | null;
  document_phases: unknown;
}>;

type StepStatus = Readonly<{ step_key: string; status: string }>;

export function baseStepKey(stepKey: string): string {
  return (stepKey.split(".").at(-1) ?? stepKey).replace(/@\d+$/, "");
}

const UNDERWAY_STEP_STATUSES: readonly string[] = [
  "pending",
  "queued",
  "running",
  "waiting",
];

function isUnderway(status: string): boolean {
  return UNDERWAY_STEP_STATUSES.includes(status);
}

const CAP_STOP_CODES: readonly string[] = [
  "BUDGET_CAP_EXCEEDED",
  "PLAN_BUDGET_CAP_EXCEEDED",
];

export function stageState(
  statuses: readonly string[],
  runFinished: boolean,
): StageState {
  if (statuses.includes("failed")) return "failed";
  if (statuses.some(isUnderway)) return "running";
  const settled = statuses.filter((status) => status !== "skipped");
  if (settled.length > 0 && settled.every((status) => status === "completed")) {
    return "done";
  }
  if (statuses.length > 0 && settled.length === 0) return "skipped";
  return runFinished ? "skipped" : "waiting";
}

export function sceneState(status: string): SceneState {
  if (status === "completed") return "ready";
  if (status === "failed" || status === "canceled") return "failed";
  if (isUnderway(status)) return "rendering";
  return "waiting";
}

export type WorkflowOrigin = Readonly<{
  kind: string | null;
  catalogKey: string | null;
}>;

function presetFor(
  origin: WorkflowOrigin,
  presets: readonly WorkflowPresetDefinition[],
): WorkflowPresetDefinition | null {
  if (origin.kind !== "catalog" || origin.catalogKey === null) return null;
  return presets.find((candidate) => candidate.id === origin.catalogKey) ??
    null;
}

export function mediaReadFor(
  origin: WorkflowOrigin,
  presets: readonly WorkflowPresetDefinition[] = WORKFLOW_PRESETS,
): PresetMediaRead | null {
  const media = presetFor(origin, presets)?.media;
  return media !== undefined && media.stages.length > 0 ? media : null;
}

function approvalGatesOf(steps: unknown, gates: Map<string, string>): void {
  if (!Array.isArray(steps)) return;
  for (const step of steps) {
    const id = field(step, ["id"]);
    const needs = field(step, ["needs"]);
    if (
      field(step, ["uses"]) === "human.approval" && typeof id === "string" &&
      Array.isArray(needs) && needs.length === 1 &&
      typeof needs[0] === "string"
    ) {
      gates.set(id, needs[0]);
    }
    approvalGatesOf(field(step, ["repeat", "steps"]), gates);
    approvalGatesOf(field(step, ["forEach", "steps"]), gates);
  }
}

export function approvalGates(spec: unknown): ReadonlyMap<string, string> {
  const gates = new Map<string, string>();
  approvalGatesOf(field(spec, ["steps"]), gates);
  return gates;
}

export function gatedStepKey(
  approvalStepKey: string,
  gates: ReadonlyMap<string, string>,
): string | null {
  const base = baseStepKey(approvalStepKey);
  const gated = gates.get(base);
  if (gated === undefined) return null;
  const dot = approvalStepKey.lastIndexOf(".");
  return dot === -1 ? gated : approvalStepKey.slice(0, dot + 1) + gated;
}

type CutRow = Readonly<{ id: string; step_key: string; created_at: Date }>;

type DecisionRow = Readonly<{
  step_key: string | null;
  decision: "approve" | "request_changes" | "reject";
  decided_by: string | null;
  decided_at: Date;
  decision_comment: string | null;
}>;

export function decisionsByCut(
  cuts: readonly CutRow[],
  decisions: readonly DecisionRow[],
  gates: ReadonlyMap<string, string>,
): ReadonlyMap<string, DecisionRow> {
  const byCut = new Map<string, DecisionRow>();
  for (const decision of decisions) {
    if (decision.step_key === null) continue;
    const gated = gatedStepKey(decision.step_key, gates);
    const cut = cuts.filter((candidate) =>
      candidate.step_key === gated &&
      candidate.created_at.getTime() <= decision.decided_at.getTime()
    ).at(-1);
    if (cut !== undefined) byCut.set(cut.id, decision);
  }
  return byCut;
}

export function mediaStages(
  media: PresetMediaRead,
  steps: readonly StepStatus[],
  runFinished: boolean,
): RunMedia["stages"] {
  const byStage = new Map<string, string[]>();
  for (const step of steps) {
    const stage = media.stepStages[baseStepKey(step.step_key)];
    if (stage === undefined) continue;
    byStage.set(stage, [...(byStage.get(stage) ?? []), step.status]);
  }
  return media.stages.map((key) => ({
    key,
    state: stageState(byStage.get(key) ?? [], runFinished),
  }));
}

export function repeatedItems<Step extends StepStatus>(
  media: PresetMediaRead,
  steps: readonly Step[],
): { number: number; step: Step }[] {
  const repeated = media.repeated;
  if (repeated === null) return [];
  const prefix = repeated.group + "@";
  const suffix = "." + repeated.step;
  return steps.flatMap((step) => {
    const key = step.step_key;
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) return [];
    const digits = key.slice(prefix.length, key.length - suffix.length);
    return /^\d+$/.test(digits) ? [{ number: Number(digits), step }] : [];
  }).sort((left, right) => left.number - right.number);
}

function field(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function findNumber(value: unknown, key: string, depth = 0): number | null {
  if (typeof value !== "object" || value === null || depth > 5) return null;
  const own = (value as Record<string, unknown>)[key];
  if (typeof own === "number" && Number.isInteger(own) && own >= 0) return own;
  for (const child of Object.values(value)) {
    const found = findNumber(child, key, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

function sceneField(input: unknown, key: string): unknown {
  return field(input, ["arguments", "scene", key]) ??
    field(input, ["with", "arguments", "scene", key]) ??
    field(input, ["scene", key]);
}

function sceneTitle(input: unknown): string | null {
  const title = sceneField(input, "title");
  return typeof title === "string" && title.trim().length > 0
    ? title.trim().slice(0, 200)
    : null;
}

function sceneTotal(input: unknown): number | null {
  const total = sceneField(input, "total");
  return typeof total === "number" && Number.isInteger(total) && total > 0
    ? total
    : null;
}

export function sceneRows<Step extends StepStatus>(
  clips: readonly { number: number; step: Step }[],
  totalOf: (step: Step) => number | null,
): { number: number; step: Step | null }[] {
  const total = clips.reduce(
    (most, clip) => Math.max(most, totalOf(clip.step) ?? 0, clip.number),
    0,
  );
  const byNumber = new Map(clips.map((clip) => [clip.number, clip.step]));
  return Array.from({ length: total }, (_, index) => ({
    number: index + 1,
    step: byNumber.get(index + 1) ?? null,
  }));
}

export function clipDurationMs(
  step: Readonly<{ output: unknown; clip_duration_ms: string | null }>,
): number | null {
  return step.clip_duration_ms === null
    ? findNumber(step.output, "durationMs")
    : Number(step.clip_duration_ms);
}

export function stoppedAtCap(
  runFinished: boolean,
  steps: readonly Readonly<{ error: unknown }>[],
): boolean {
  return runFinished &&
    steps.some((step) => {
      const code = field(step.error, ["code"]);
      return typeof code === "string" && CAP_STOP_CODES.includes(code);
    });
}

export function plainReason(message: string): string | null {
  const plain = message
    .replace(
      /^([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*):\s*/,
      (whole, code: string) => isOwnCode(code) ? "" : whole,
    )
    .replace(
      /\s*\(([A-Za-z0-9]+_[A-Za-z0-9_]+)\)(?=[.!?]?\s*$)/,
      (whole, code: string) => isOwnCode(code) ? "" : whole,
    )
    .trim();
  return plain.length === 0 || isOwnCode(plain) ? null : plain.slice(0, 2000);
}

const OWN_CODES: ReadonlySet<string> = new Set([
  ...EFFECT_FAILURE_CODES,
  ...MCP_TOOL_CALL_FAILURES,
  ...MCP_TOOL_CALL_FAILURES.map((reason) => "tool_call_mcp_" + reason),
  ...TOOL_CALL_FAILURES.map((code) => code.toLowerCase()),
  "tool_call_effect_failed",
]);

function isOwnCode(text: string): boolean {
  const lower = text.toLowerCase();
  return OWN_CODES.has(lower) ||
    TOOL_CALL_FAILURES.some((code) =>
      lower.startsWith(code.toLowerCase() + "_")
    );
}

export const CREDENTIAL_REVOKED_SCENE_REASON =
  "The media connection's credential was revoked, so this scene was not sent.";

function failureReason(error: unknown): string | null {
  if (field(error, ["code"]) === "TOOL_CALL_MCP_CREDENTIAL_REVOKED") {
    return CREDENTIAL_REVOKED_SCENE_REASON;
  }
  const message = field(error, ["message"]);
  return typeof message === "string" ? plainReason(message) : null;
}

export function storyboardTitles(
  steps: readonly Readonly<{ step_key: string; document_phases: unknown }>[],
): readonly (string | null)[] {
  const phases = steps.find((step) => step.step_key === "storyboard")
    ?.document_phases;
  if (!Array.isArray(phases)) return [];
  return phases.map((phase) => {
    const title = field(phase, ["title"]);
    return typeof title === "string" && title.trim().length > 0
      ? title.trim().slice(0, 200)
      : null;
  });
}

export async function readRunMedia(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunMedia> {
  const run = (await transaction.query<{
    status: string;
    budget_limit_usd: string;
    origin_kind: string | null;
    origin_catalog_key: string | null;
    spec: unknown;
  }>(
    `select run.status, run.budget_limit_usd::text as budget_limit_usd,
            definition.origin_kind, definition.origin_catalog_key,
            version.normalized_spec as spec
       from bakery.workflow_runs run
       left join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
       left join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where run.organization_id = $1 and run.id = $2`,
    [organizationId, runId],
  )).rows[0];
  if (!run) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const media = mediaReadFor({
    kind: run.origin_kind,
    catalogKey: run.origin_catalog_key,
  });
  if (media === null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "run_has_no_media_stages" },
    });
  }
  const steps = (await transaction.query<StepRow>(
    `select distinct on (step.step_key)
            step.id, step.step_key, step.status, step.input, step.output,
            step.error, step.started_at,
            (select sum(step_cost.amount)::text
               from (
                 select coalesce(r.settled_usd, r.reserved_usd) as amount
                   from bakery.budget_reservations r
                   join bakery.budget_accounts account
                     on account.id = r.budget_account_id
                    and account.scope = 'run'
                  where r.organization_id = step.organization_id
                    and r.run_step_id = step.id
                    and (r.settled_usd is not null or r.status = 'held')
                 union all
                 select usage.cost_usd as amount
                   from bakery.usage_records usage
                  where usage.organization_id = step.organization_id
                    and usage.run_step_id = step.id
                    and usage.budget_reservation_id is null
                    and usage.cost_usd is not null
               ) step_cost)
              as cost_usd,
            (select probe.duration_ms::text
               from bakery.artifact_versions version
               join bakery.artifacts artifact
                 on artifact.organization_id = version.organization_id
                and artifact.id = version.artifact_id
                and artifact.artifact_type = 'video'
               join bakery.blob_probes probe
                 on probe.organization_id = version.organization_id
                and probe.artifact_version_id = version.id
              where version.organization_id = step.organization_id
                and version.run_step_id = step.id
                and probe.duration_ms is not null
              order by version.created_at desc, version.id desc
              limit 1) as clip_duration_ms,
            (select version.metadata -> 'documentPhases'
               from bakery.artifact_versions version
              where version.organization_id = step.organization_id
                and version.id::text = step.output #>> '{artifacts,0,versionId}')
              as document_phases
       from bakery.run_steps step
      where step.organization_id = $1 and step.run_id = $2
      order by step.step_key, step.iteration desc, step.created_at desc`,
    [organizationId, runId],
  )).rows;
  const budget = (await readRunBudgetSummary(transaction, {
    organizationId,
    runId,
    limitUsd: run.budget_limit_usd,
  })).run;
  const spent = formatMicroUsd(
    parseMicroUsd(budget.settledUsd, "run_settled") +
      parseMicroUsd(budget.reservedUsd, "run_reserved"),
  );
  const finished = ["completed", "failed", "canceled"].includes(run.status);
  const scenes = sceneRows(
    repeatedItems(media, steps),
    (step) => sceneTotal(step.input),
  );
  const cuts = (await transaction.query<{
    id: string;
    step_key: string;
    artifact_id: string;
    publication_status: string;
    duration_ms: string | null;
    size_bytes: string;
    media_type: string | null;
    created_at: Date;
  }>(
    `select version.id, step.step_key, version.artifact_id,
            version.publication_status,
            probe.duration_ms::text as duration_ms,
            version.size_bytes::text as size_bytes, version.media_type,
            version.created_at
       from bakery.artifact_versions version
       join bakery.artifacts artifact
         on artifact.organization_id = version.organization_id
        and artifact.id = version.artifact_id
       left join bakery.blob_probes probe
         on probe.organization_id = version.organization_id
        and probe.artifact_version_id = version.id
       join bakery.run_steps step
         on step.organization_id = version.organization_id
        and step.id = version.run_step_id
      where version.organization_id = $1 and step.run_id = $2
        and artifact.artifact_type = 'video'
        and version.publication_status in ('current', 'staged', 'refused')
      order by version.created_at, version.id`,
    [organizationId, runId],
  )).rows;
  const decisions = (await transaction.query<DecisionRow>(
    `select question.step_key, question.decision, question.decided_by,
            question.decided_at, question.decision_comment
       from bakery.questions question
      where question.organization_id = $1 and question.run_id = $2
        and question.kind = 'approval'
        and question.subject_type = 'run_step'
        and question.decision is not null
        and question.decided_at is not null
      order by question.decided_at, question.id`,
    [organizationId, runId],
  )).rows;
  const titles = storyboardTitles(steps);
  const decided = decisionsByCut(cuts, decisions, approvalGates(run.spec));
  return contractSchemas.RunMedia.parse({
    runId,
    capUsd: run.budget_limit_usd,
    spentUsd: spent,
    recutLimit: media.recutLimit,
    stoppedAtCap: stoppedAtCap(finished, steps),
    stages: mediaStages(media, steps, finished),
    scenes: scenes.map(({ number, step }) => {
      if (step === null) {
        return {
          number,
          shows: titles[number - 1] ?? null,
          state: "waiting" as const,
          startedAt: null,
          reason: null,
          durationMs: null,
          costUsd: null,
        };
      }
      const state = sceneState(step.status);
      return {
        number,
        shows: sceneTitle(step.input) ?? titles[number - 1] ?? null,
        state,
        startedAt: step.started_at?.toISOString() ?? null,
        reason: state === "failed" ? failureReason(step.error) : null,
        durationMs: state === "ready" ? clipDurationMs(step) : null,
        costUsd: step.cost_usd,
      };
    }),
    cuts: cuts.map((cut, index) => {
      const decision = decided.get(cut.id);
      return {
        number: index + 1,
        artifactId: cut.artifact_id,
        artifactVersionId: cut.id,
        publicationStatus: cut.publication_status,
        durationMs: cut.duration_ms === null ? null : Number(cut.duration_ms),
        sizeBytes: Number(cut.size_bytes),
        mediaType: cut.media_type,
        createdAt: cut.created_at.toISOString(),
        decision: decision?.decision ?? null,
        decidedBy: decision?.decided_by ?? null,
        decidedAt: decision?.decided_at.toISOString() ?? null,
        decisionNote: decision?.decision_comment || null,
      };
    }).reverse(),
  });
}
