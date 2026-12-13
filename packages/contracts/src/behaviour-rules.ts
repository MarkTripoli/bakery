import { z } from "zod";
import type {
  IncidentReason,
  ProviderRouteHealth,
} from "./provider-incidents.ts";

export const BEHAVIOUR_RULE_BEHAVIOURS = Object.freeze(
  ["accountSwitching"] as const,
);
export type BehaviourRuleBehaviour = typeof BEHAVIOUR_RULE_BEHAVIOURS[number];

export const BEHAVIOUR_RULE_CONDITIONS = Object.freeze(
  [
    "usage_limit_reached",
    "rate_limited",
    "credential_invalid",
    "provider_unavailable",
  ] as const,
);
export type BehaviourRuleCondition = typeof BEHAVIOUR_RULE_CONDITIONS[number];

export const SWITCH_TARGET_KINDS = Object.freeze(
  ["organization_api_key", "requester_subscription"] as const,
);
export type SwitchTargetKind = typeof SWITCH_TARGET_KINDS[number];

const MAX_RULES = 200;
const MAX_PIPELINE_KEY_LENGTH = 128;

const ConditionSchema = z.enum(BEHAVIOUR_RULE_CONDITIONS).describe(
  "What has to happen to the account a task runs on for the rule to apply: its usage limit reached, a rate limit, a rejected credential, or the provider not answering.",
);
const TargetKindSchema = z.enum(SWITCH_TARGET_KINDS).describe(
  "Which accounts a switch may move to: an organization API key, or a subscription owned by the person who asked for the task.",
);
const PipelineKeySchema = z.string().trim().min(1).max(
  MAX_PIPELINE_KEY_LENGTH,
).describe(
  "Stable key of the delivery pipeline the rule belongs to, such as a bug or feature pipeline.",
);

export const BehaviourRuleScopeSchema = z.discriminatedUnion("level", [
  z.object({
    level: z.literal("organization").describe(
      "The rule applies to every pipeline in the organization.",
    ),
  }).strict().describe("A rule set by the organization."),
  z.object({
    level: z.literal("pipeline").describe(
      "The rule applies to one pipeline only.",
    ),
    pipeline: PipelineKeySchema,
  }).strict().describe("A rule set on one delivery pipeline."),
]).describe("Where a rule comes from and what it reaches.");
export type BehaviourRuleScope = z.infer<typeof BehaviourRuleScopeSchema>;

export const AccountSwitchingRuleSchema = z.object({
  id: z.string().uuid().describe("Stable identifier of the rule."),
  behaviour: z.literal("accountSwitching").describe(
    "The behaviour this rule sets: whether a task moves to another account.",
  ),
  scope: BehaviourRuleScopeSchema,
  when: z.array(ConditionSchema).min(1).max(
    BEHAVIOUR_RULE_CONDITIONS.length,
  ).refine((conditions) => new Set(conditions).size === conditions.length, {
    message: "Each condition is listed once.",
  }).describe("The conditions that make the rule apply; any one is enough."),
  switchAccount: z.boolean().describe(
    "True moves the task to another allowed account; false keeps it where it is and waits.",
  ),
  switchTo: z.array(TargetKindSchema).max(SWITCH_TARGET_KINDS.length).refine(
    (kinds) => new Set(kinds).size === kinds.length,
    { message: "Each account kind is listed once." },
  ).describe(
    "Accounts a switch may move to, in the order they are tried. Empty when the rule keeps the task in place.",
  ),
  locked: z.boolean().describe(
    "An organization rule that pipelines cannot change. Only organization rules can be locked.",
  ),
}).strict().superRefine((rule, context) => {
  if (rule.locked && rule.scope.level !== "organization") {
    context.addIssue({
      code: "custom",
      path: ["locked"],
      message: "Only an organization rule can be locked.",
    });
  }
  if (rule.switchAccount !== (rule.switchTo.length > 0)) {
    context.addIssue({
      code: "custom",
      path: ["switchTo"],
      message:
        "A rule that switches names at least one account kind; a rule that stays names none.",
    });
  }
}).describe(
  "A rule that decides whether a task moves to another account when the one it runs on cannot serve it.",
);
export type AccountSwitchingRule = z.infer<typeof AccountSwitchingRuleSchema>;

export const AccountSwitchingRulesSchema = z.array(AccountSwitchingRuleSchema)
  .max(MAX_RULES).describe(
    "Every account switching rule an organization and its pipelines have set.",
  );

const AppliedRuleSchema = z.object({
  id: z.string().uuid().describe("The rule that decided."),
  scope: BehaviourRuleScopeSchema,
  locked: z.boolean().describe("Whether the organization locked this rule."),
}).strict().describe("The rule a decision came from.");

export const AccountSwitchingDecisionSchema = z.object({
  outcome: z.enum(["no_rule", "stay", "switch"]).describe(
    "no_rule when nothing applies so Bakery never switches, stay when a rule keeps the account, switch when a rule moves the task.",
  ),
  condition: ConditionSchema,
  appliedRule: AppliedRuleSchema.nullable().describe(
    "The rule that decided, or null when no rule applies.",
  ),
  switchTo: z.array(TargetKindSchema).describe(
    "Accounts the task may move to, in order; empty unless the outcome is switch.",
  ),
  overriddenByLock: z.array(
    z.string().uuid().describe(
      "A pipeline rule that also applied.",
    ),
  ).describe(
    "Pipeline rules that disagreed with a locked organization rule; the lock won.",
  ),
  shadowedRules: z.array(
    z.string().uuid().describe(
      "A rule at the same level as the deciding rule that also applied.",
    ),
  ).describe(
    "Rules at the deciding rule's level that also applied with a different effect; the rule with the lowest id decided, and these were set aside.",
  ),
}).strict().describe(
  "What account switching rules decided for one task, recorded on the task so it says which rule applied and what it did.",
);
export type AccountSwitchingDecision = z.infer<
  typeof AccountSwitchingDecisionSchema
>;

export function conditionForIncidentReason(
  reason: IncidentReason,
): BehaviourRuleCondition | null {
  switch (reason) {
    case "quota_exhausted":
      return "usage_limit_reached";
    case "rate_limited":
      return "rate_limited";
    case "credential_invalid":
      return "credential_invalid";
    case "transport_failure":
    case "provider_error":
    case "timeout":
      return "provider_unavailable";
    case "reachable_inference_unverified":
      return null;
  }
}

function applied(rule: AccountSwitchingRule) {
  return { id: rule.id, scope: rule.scope, locked: rule.locked };
}

function sameEffect(a: AccountSwitchingRule, b: AccountSwitchingRule) {
  return a.switchAccount === b.switchAccount &&
    a.switchTo.length === b.switchTo.length &&
    a.switchTo.every((kind, index) => kind === b.switchTo[index]);
}

function decide(
  rule: AccountSwitchingRule,
  condition: BehaviourRuleCondition,
  overriddenByLock: string[],
  peers: readonly AccountSwitchingRule[],
): AccountSwitchingDecision {
  const shadowedRules = peers.filter((peer) =>
    peer.id !== rule.id && !sameEffect(peer, rule)
  ).map((peer) => peer.id);
  return {
    outcome: rule.switchAccount ? "switch" : "stay",
    condition,
    appliedRule: applied(rule),
    switchTo: rule.switchAccount ? [...rule.switchTo] : [],
    overriddenByLock,
    shadowedRules,
  };
}

export function evaluateAccountSwitching(
  rules: readonly AccountSwitchingRule[],
  task: { pipeline: string; condition: BehaviourRuleCondition },
): AccountSwitchingDecision {
  const matching = rules.filter((rule) =>
    rule.when.includes(task.condition) &&
    (rule.scope.level === "organization" ||
      rule.scope.pipeline === task.pipeline)
  );
  const byId = (a: AccountSwitchingRule, b: AccountSwitchingRule) =>
    a.id.localeCompare(b.id);
  const organization = matching.filter((rule) =>
    rule.scope.level === "organization"
  ).sort(byId);
  const pipeline = matching.filter((rule) => rule.scope.level === "pipeline")
    .sort(byId);
  const locks = organization.filter((rule) => rule.locked);
  const lock = locks[0];
  if (lock) {
    const conflicting = pipeline.filter((rule) => !sameEffect(rule, lock))
      .map((rule) => rule.id);
    return decide(lock, task.condition, conflicting, locks);
  }
  const tier = pipeline.length > 0 ? pipeline : organization;
  const chosen = tier[0];
  if (!chosen) {
    return {
      outcome: "no_rule",
      condition: task.condition,
      appliedRule: null,
      switchTo: [],
      overriddenByLock: [],
      shadowedRules: [],
    };
  }
  return decide(chosen, task.condition, [], tier);
}

export type SwitchCandidate = {
  readonly routeId: string;
  readonly billingRoute: "api_metered" | "subscription" | "local";
  readonly accountOwnerPrincipalId: string | null;
  readonly health: ProviderRouteHealth;
  readonly priced: boolean;
};

function kindOf(
  candidate: SwitchCandidate,
  requesterPrincipalId: string | null,
): SwitchTargetKind | null {
  if (candidate.billingRoute === "api_metered") return "organization_api_key";
  if (
    candidate.billingRoute === "subscription" &&
    requesterPrincipalId !== null &&
    candidate.accountOwnerPrincipalId === requesterPrincipalId
  ) {
    return "requester_subscription";
  }
  return null;
}

export function chooseSwitchTarget(
  decision: AccountSwitchingDecision,
  candidates: readonly SwitchCandidate[],
  requesterPrincipalId: string | null,
): SwitchCandidate | null {
  if (decision.outcome !== "switch") return null;
  const usable = candidates.filter((candidate) =>
    candidate.priced && candidate.health !== "open"
  );
  for (const kind of decision.switchTo) {
    const found = usable.find((candidate) =>
      kindOf(candidate, requesterPrincipalId) === kind
    );
    if (found) return found;
  }
  return null;
}
