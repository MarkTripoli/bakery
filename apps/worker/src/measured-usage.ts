import { AsyncLocalStorage } from "node:async_hooks";
import { COORDINATOR_TURN_ACTION } from "@bakery/contracts/coordinator-turn";
import { requestedJobHarness } from "./harness-dispatch.ts";
import type { ExecutionOutcome } from "./executor.ts";
import type { JobAssignment, UsageReceipt } from "./types.ts";

export type ProviderRunFigures = Readonly<{
  provider?: string | undefined;
  model?: string | undefined;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}>;

const HARNESS_PROVIDERS: Readonly<Record<string, string>> = {
  claude_code: "anthropic",
  codex: "openai",
};

const providerRuns = new AsyncLocalStorage<ProviderRunFigures[]>();

export function recordProviderRun(figures: ProviderRunFigures): void {
  providerRuns.getStore()?.push(figures);
}

export type ClaudeCallUsage = Readonly<{
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}>;

export function isTokenCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function addTokens(
  total: number | null,
  values: readonly unknown[],
  accepts: (value: number) => boolean = Number.isFinite,
): number | null {
  return values.reduce<number | null>(
    (sum, value) =>
      typeof value === "number" && accepts(value) ? (sum ?? 0) + value : sum,
    total,
  );
}

function count(value: unknown): number | null {
  return typeof value === "number" && isTokenCount(value) ? value : null;
}

export function claudeCallUsage(
  record: Readonly<Record<string, unknown>>,
  costUsd: number | null,
): ClaudeCallUsage {
  const usage = record.usage;
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
    return { inputTokens: null, outputTokens: null, costUsd };
  }
  const fields = usage as Record<string, unknown>;
  const input = count(fields.input_tokens);
  return {
    inputTokens: input === null ? null : input +
      (count(fields.cache_creation_input_tokens) ?? 0) +
      (count(fields.cache_read_input_tokens) ?? 0),
    outputTokens: count(fields.output_tokens),
    costUsd,
  };
}

export function recordClaudeRun(
  state: Readonly<{
    resultRecord?: Readonly<Record<string, unknown>>;
    totalCostUsd: number | null;
    model?: string;
  }>,
  configured: string | undefined,
): void {
  recordProviderRun({
    provider: "anthropic",
    model: state.model ?? configured,
    ...claudeCallUsage(state.resultRecord ?? {}, state.totalCostUsd),
  });
}

function pinnedModel(assignment: JobAssignment): string | undefined {
  const input: unknown = assignment.input;
  if (input === null || typeof input !== "object") return undefined;
  const model = (input as Record<string, unknown>).model;
  return typeof model === "string" && model !== "" ? model : undefined;
}

function unbilledIdentity(
  assignment: JobAssignment,
  figures: ProviderRunFigures,
) {
  const model = figures.model || pinnedModel(assignment) || "unreported";
  const harness = requestedJobHarness(assignment) ?? "unreported";
  const [prefix, ...rest] = model.split("/");
  return {
    provider: figures.provider || (HARNESS_PROVIDERS[harness] ??
      (rest.length > 0 && prefix ? prefix : harness)),
    billingAccountId: "unbilled",
    model: model.slice(0, 200),
    billingRoute: "subscription" as const,
    pricingMetadataSnapshot: "unpriced",
  };
}

export function usageReceipt(
  assignment: JobAssignment,
  figures: ProviderRunFigures,
  providerCallId: string,
  occurredAt: Date,
): UsageReceipt {
  const billing = assignment.billing;
  const identity = billing
    ? {
      provider: billing.provider,
      billingAccountId: billing.billingAccountId,
      model: billing.model,
      billingRoute: billing.billingRoute,
      pricingMetadataSnapshot: billing.pricingMetadataSnapshot,
    }
    : unbilledIdentity(assignment, figures);
  const cost = identity.billingRoute === "api" && figures.costUsd !== null
    ? figures.costUsd.toFixed(6)
    : null;
  return {
    usageFactId: `${assignment.action}:${assignment.attemptId}`,
    providerCallId,
    ...identity,
    ...(figures.inputTokens === null
      ? {}
      : { inputTokens: String(figures.inputTokens) }),
    ...(figures.outputTokens === null
      ? {}
      : { outputTokens: String(figures.outputTokens) }),
    ...(cost === null
      ? { measurement: "unknown" as const }
      : { costUsd: cost, measurement: "reported" as const }),
    occurredAt: occurredAt.toISOString(),
  };
}

function total(values: readonly (number | null)[]): number | null {
  return values.reduce<number | null>(
    (sum, value) => sum === null || value === null ? null : sum + value,
    0,
  );
}

function isQuotaStop(outcome: ExecutionOutcome): boolean {
  if (outcome.status !== "failed") return false;
  const fault = outcome.fault;
  return typeof fault === "object" && fault !== null && !Array.isArray(fault) &&
    fault.code === "quota_exceeded";
}

export function createProviderRunMeter() {
  const runs: ProviderRunFigures[] = [];
  return {
    run<T>(execute: () => Promise<T>): Promise<T> {
      return providerRuns.run(runs, execute);
    },
    attach(
      assignment: JobAssignment,
      outcome: ExecutionOutcome,
      reported: UsageReceipt | undefined,
    ): ExecutionOutcome {
      if (
        (assignment.installationReservationId && !isQuotaStop(outcome)) ||
        assignment.action === COORDINATOR_TURN_ACTION
      ) return outcome;
      const usage = reported ?? (runs.length === 0 ? undefined : usageReceipt(
        assignment,
        {
          provider: runs.findLast((run) => run.provider)?.provider,
          model: runs.findLast((run) => run.model)?.model,
          inputTokens: total(runs.map((run) => run.inputTokens)),
          outputTokens: total(runs.map((run) => run.outputTokens)),
          costUsd: total(runs.map((run) => run.costUsd)),
        },
        `${assignment.action}:${assignment.attemptId}`,
        new Date(),
      ));
      return usage === undefined ? outcome : { ...outcome, usage };
    },
  };
}
