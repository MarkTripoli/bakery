import {
  type BillingConfig,
  BillingConfigSchema,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  buildWorkflowPlan,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import {
  selectFallbackAgentVersion,
  workflowActionCapabilities,
} from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  type FrozenStepAgent,
  type FrozenStepAgents,
  resolveAgentVersionSelections,
} from "./agent-run-admission.ts";

export type FallbackPin = Readonly<{
  agentVersionId: string;
  harness: string;
  billing: BillingConfig;
}>;

export type FallbackPins = Readonly<Record<string, FallbackPin>>;

export const PLAN_FALLBACKS_SNAPSHOT_KEY = "planFallbacks";

export function parseFallbackPin(value: unknown): FallbackPin | null {
  if (value === null || typeof value !== "object") return null;
  const { agentVersionId, harness, billing } = value as Record<string, unknown>;
  const parsed = BillingConfigSchema.safeParse(billing);
  if (
    typeof agentVersionId !== "string" || typeof harness !== "string" ||
    !parsed.success
  ) return null;
  return { agentVersionId, harness, billing: parsed.data };
}

export function fallbackPinForStep(
  snapshot: unknown,
  stepKey: string,
): FallbackPin | null {
  if (snapshot === null || typeof snapshot !== "object") return null;
  const pins = (snapshot as Record<string, unknown>)[
    PLAN_FALLBACKS_SNAPSHOT_KEY
  ];
  if (pins === null || typeof pins !== "object") return null;
  const qualifiedId = stepKey.replace(/@[0-9]+/g, "");
  return Object.hasOwn(pins, qualifiedId)
    ? parseFallbackPin((pins as Record<string, unknown>)[qualifiedId])
    : null;
}

export async function resolveFallbackAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  options: {
    agentVersionId: string;
    primary: FrozenStepAgent | undefined;
    required: readonly string[];
  },
): Promise<FallbackPin> {
  const resolved = await resolveAgentVersionSelections(
    transaction,
    organizationId,
    [{
      stepKey: "fallback",
      agentVersionId: options.agentVersionId,
      required: options.required,
    }],
  );
  const { config } = resolved["fallback"]!;
  const refuse = (reason: string) =>
    new StandardError({ code: "STATE_CONFLICT", params: { reason } });
  if (
    options.primary !== undefined &&
    options.primary.config.harness !== config.harness
  ) throw refuse("fallback_agent_harness_mismatch");
  if (config.billing === undefined) {
    throw refuse("fallback_agent_model_unset");
  }
  return {
    agentVersionId: options.agentVersionId,
    harness: config.harness,
    billing: config.billing,
  };
}

export async function resolvePlanFallbacks(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    document: WorkflowSemanticDocument;
    stepAgents: FrozenStepAgents;
    sites: readonly Readonly<{
      qualifiedId: string;
      action: string;
      requires: readonly string[];
    }>[];
    profileFallbackAgentBindings:
      | Readonly<Record<string, string>>
      | undefined;
  },
): Promise<FallbackPins> {
  const stepFallbacks = new Map(
    buildWorkflowPlan(options.document).steps.map((
      step,
    ) => [step.qualifiedId, step.fallbackAgentVersionId]),
  );
  const pins: Record<string, FallbackPin> = {};
  for (const site of options.sites) {
    const required = workflowActionCapabilities(site.action, site.requires);
    if (!required.includes("model")) continue;
    const { agentVersionId } = selectFallbackAgentVersion({
      action: site.action,
      stepFallbackAgentVersionId: stepFallbacks.get(site.qualifiedId),
      workflowFallbackAgents: options.document.fallbackAgents,
      profileFallbackAgentBindings: options.profileFallbackAgentBindings,
    });
    if (agentVersionId === null) continue;
    pins[site.qualifiedId] = await resolveFallbackAgent(
      transaction,
      options.organizationId,
      {
        agentVersionId,
        primary: options.stepAgents[site.qualifiedId],
        required,
      },
    );
  }
  return pins;
}
