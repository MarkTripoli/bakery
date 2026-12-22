import type { ActionContext } from "@bakery/contracts/action-registry";
import { isAcpAgentKey, isAgentKey } from "@bakery/contracts/coding-agents";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  connectivityState,
  type PgTransactionClient,
  spendLimitsEnforced,
} from "@bakery/persistence";
import type { z } from "zod";
import { readableTaskClause } from "./run-activity.ts";
import { requireWorkTransaction } from "./work-transaction.ts";

export type TaskModel = z.infer<typeof contractSchemas.TaskModel>;
export type TaskModelList = z.infer<typeof contractSchemas.TaskModelList>;
export type ModelUnavailableReason = NonNullable<TaskModel["reason"]>;
type ModelHarness = TaskModel["harness"];
type NextAction = NonNullable<TaskModel["nextAction"]>;
type ModelCopy = Readonly<{ nextAction: NextAction; detail: string }>;
type ModelIdentity = Pick<TaskModel, "harness" | "provider" | "model">;
type ModelGroup = { identity: ModelIdentity; routes: ModelRouteSignal[] };

export const CHAT_MODEL_HARNESS = "claude_code" satisfies ModelHarness;
export const MAX_TASK_MODELS = 200;
const MAX_ROUTE_SIGNALS = 2_000;

export const UNAVAILABLE_MODEL = Object.freeze(
  {
    signed_out: {
      nextAction: "sign_in",
      detail:
        "The coding agent or its account is signed out on every machine with this model. Sign in again on the machine.",
    },
    quota_exceeded: {
      nextAction: "wait_for_quota",
      detail:
        "The provider's quota or rate limit for this model is used up. Wait for it to reset or choose another model.",
    },
    no_machine_online: {
      nextAction: "start_machine",
      detail:
        "No machine with this model is online. Start one of them or choose another model.",
    },
    not_billed: {
      nextAction: "set_up_billing",
      detail:
        "This model is paid per use, and while spend limits are on chat runs only on a subscription. Ask an administrator to set up billing or choose another model.",
    },
    chat_unsupported: {
      nextAction: "choose_another_model",
      detail:
        "Chat runs only on Claude Code models. Choose a Claude Code model.",
    },
  } as const satisfies Record<ModelUnavailableReason, ModelCopy>,
);

const REASONS_MOST_TELLING_FIRST: readonly ModelUnavailableReason[] = [
  "quota_exceeded",
  "signed_out",
  "not_billed",
  "no_machine_online",
];

const SIGNED_OUT = "signed_out";
const CREDENTIAL_INVALID = "credential_invalid";
const QUOTA_SPENT_HEALTH_REASONS: readonly string[] = [
  "quota_exhausted",
  "rate_limited",
];
const SUBSCRIPTION_BILLING = "subscription";

export type ModelRouteSignal = Readonly<{
  harness: string;
  provider: string;
  model: string;
  billingRoute: string;
  lastHeartbeatAt: Date | string | null;
  healthReason: string | null;
  bindingSignedOut: boolean;
  agentSignIn: string | null;
  accountAuthState: string | null;
  quotaRemaining: string | null;
}>;

export type ChatModelConditions = Readonly<{
  now: Date;
  spendLimitsEnforced: boolean;
}>;

function builtInHarness(value: string): value is ModelHarness {
  return isAgentKey(value) && !isAcpAgentKey(value);
}

function signedOut(signal: ModelRouteSignal): boolean {
  return signal.bindingSignedOut || signal.agentSignIn === SIGNED_OUT ||
    signal.accountAuthState === SIGNED_OUT ||
    signal.healthReason === CREDENTIAL_INVALID;
}

function quotaSpent(signal: ModelRouteSignal): boolean {
  if (
    signal.healthReason !== null &&
    QUOTA_SPENT_HEALTH_REASONS.includes(signal.healthReason)
  ) return true;
  const remaining = signal.quotaRemaining?.trim() ?? "";
  return remaining !== "" && Number(remaining) <= 0;
}

export function routeUnavailableReason(
  signal: ModelRouteSignal,
  conditions: ChatModelConditions,
): ModelUnavailableReason | null {
  if (connectivityState(signal.lastHeartbeatAt, conditions.now) !== "online") {
    return "no_machine_online";
  }
  if (signedOut(signal)) return "signed_out";
  if (quotaSpent(signal)) return "quota_exceeded";
  if (
    conditions.spendLimitsEnforced &&
    signal.billingRoute !== SUBSCRIPTION_BILLING
  ) return "not_billed";
  return null;
}

function modelUnavailableReason(
  group: ModelGroup,
  conditions: ChatModelConditions,
): ModelUnavailableReason | null {
  if (group.identity.harness !== CHAT_MODEL_HARNESS) return "chat_unsupported";
  const reasons = group.routes.map((route) =>
    routeUnavailableReason(route, conditions)
  );
  if (reasons.includes(null)) return null;
  const telling = REASONS_MOST_TELLING_FIRST.find((reason) =>
    reasons.includes(reason)
  );
  return telling ?? "no_machine_online";
}

function toTaskModel(
  identity: ModelIdentity,
  reason: ModelUnavailableReason | null,
): TaskModel {
  if (reason === null) {
    return {
      ...identity,
      availability: "available",
      reason: null,
      detail: null,
      nextAction: null,
    };
  }
  return {
    ...identity,
    availability: "unavailable",
    reason,
    detail: UNAVAILABLE_MODEL[reason].detail,
    nextAction: UNAVAILABLE_MODEL[reason].nextAction,
  };
}

function byHarnessModelProvider(left: TaskModel, right: TaskModel): number {
  for (const key of ["harness", "model", "provider"] as const) {
    if (left[key] < right[key]) return -1;
    if (left[key] > right[key]) return 1;
  }
  return 0;
}

function groupByModel(signals: readonly ModelRouteSignal[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const signal of signals) {
    const harness = signal.harness;
    if (!builtInHarness(harness)) continue;
    const key = JSON.stringify([harness, signal.provider, signal.model]);
    const group: ModelGroup = groups.get(key) ?? {
      identity: { harness, provider: signal.provider, model: signal.model },
      routes: [],
    };
    group.routes.push(signal);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function classifyTaskModels(
  signals: readonly ModelRouteSignal[],
  conditions: ChatModelConditions,
): TaskModel[] {
  const models = groupByModel(signals).map((group) =>
    toTaskModel(group.identity, modelUnavailableReason(group, conditions))
  );
  return models.sort(byHarnessModelProvider).slice(0, MAX_TASK_MODELS);
}

type RouteSignalRow = {
  harness: string;
  provider: string;
  model: string;
  billing_route: string;
  last_heartbeat_at: Date | string | null;
  health_reason: string | null;
  binding_signed_out: boolean;
  sign_in_state: string | null;
  auth_state: string | null;
  quota_remaining: string | null;
};

export async function readModelRouteSignals(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<ModelRouteSignal[]> {
  const result = await transaction.query<RouteSignalRow>(
    `select route.harness, route.provider, route.model, route.billing_route,
            host.last_heartbeat_at, health.reason as health_reason,
            coalesce(binding.signed_out_at is not null, false)
              as binding_signed_out,
            component.sign_in_state, account.auth_state,
            account.quota_remaining
       from bakery.provider_routes route
       left join bakery.worker_provider_bindings binding
         on binding.organization_id = route.organization_id
        and binding.id = route.worker_binding_id
       left join bakery.worker_hosts host
         on host.organization_id = binding.organization_id
        and host.id = binding.worker_host_id
        and host.archived_at is null
        and host.status <> 'revoked'
       left join bakery.worker_components component
         on component.organization_id = binding.organization_id
        and component.worker_host_id = binding.worker_host_id
        and component.component_key = binding.component_key
       left join bakery.model_provider_accounts account
         on account.organization_id = binding.organization_id
        and account.id = binding.model_provider_account_id
       left join bakery.provider_route_health health
         on health.organization_id = route.organization_id
        and health.route_id = route.id
      where route.organization_id = $1
      order by route.harness, route.model, route.provider, route.id
      limit ${MAX_ROUTE_SIGNALS}`,
    [organizationId],
  );
  return result.rows.map((row) => ({
    harness: row.harness,
    provider: row.provider,
    model: row.model,
    billingRoute: row.billing_route,
    lastHeartbeatAt: row.last_heartbeat_at,
    healthReason: row.health_reason,
    bindingSignedOut: row.binding_signed_out,
    agentSignIn: row.sign_in_state,
    accountAuthState: row.auth_state,
    quotaRemaining: row.quota_remaining,
  }));
}

export async function chatModelRoutable(
  transaction: PgTransactionClient,
  organizationId: string,
  model: string,
): Promise<boolean> {
  const found = await transaction.query(
    `select 1 from bakery.provider_routes
      where organization_id = $1 and model = $2 and harness = $3
      limit 1`,
    [organizationId, model, CHAT_MODEL_HARNESS],
  );
  return found.rows.length > 0;
}

export async function listTaskModels(
  context: ActionContext,
  input: z.output<typeof contractSchemas.IdPath>,
): Promise<TaskModelList> {
  const { transaction, organizationId, actor } = requireWorkTransaction(
    context,
  );
  const reach = readableTaskClause(actor, 3);
  const task = await transaction.query<{ chat_model: string | null }>(
    `select task.chat_model from bakery.tasks task
      where task.organization_id = $1 and task.id = $2 and ${reach.sql}`,
    [organizationId, input.id, ...reach.values],
  );
  const row = task.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const conditions: ChatModelConditions = {
    now: new Date(),
    spendLimitsEnforced: await spendLimitsEnforced(
      transaction,
      organizationId,
    ),
  };
  const signals = await readModelRouteSignals(transaction, organizationId);
  return contractSchemas.TaskModelList.parse({
    items: classifyTaskModels(signals, conditions),
    selectedModel: row.chat_model,
  });
}
