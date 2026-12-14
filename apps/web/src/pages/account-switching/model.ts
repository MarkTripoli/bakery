import {
  type AccountSwitchingRule,
  BEHAVIOUR_RULE_CONDITIONS,
  type BehaviourRuleCondition,
  evaluateAccountSwitching,
  type SwitchTargetKind,
} from "@bakery/contracts/behaviour-rules";

export const RULE_EFFECTS = Object.freeze(
  [
    "stay",
    "organizationApiKey",
    "requesterSubscription",
    "organizationThenRequester",
    "requesterThenOrganization",
  ] as const,
);
export type RuleEffect = typeof RULE_EFFECTS[number];

const SWITCH_TO: Readonly<Record<RuleEffect, readonly SwitchTargetKind[]>> = {
  stay: [],
  organizationApiKey: ["organization_api_key"],
  requesterSubscription: ["requester_subscription"],
  organizationThenRequester: ["organization_api_key", "requester_subscription"],
  requesterThenOrganization: ["requester_subscription", "organization_api_key"],
};

export type RuleDraft = Readonly<{
  id: string;
  level: "organization" | "pipeline";
  pipeline: string;
  when: readonly BehaviourRuleCondition[];
  effect: RuleEffect;
  locked: boolean;
}>;

export type DraftProblem = "whenRequired" | "pipelineRequired";

export type SetAside = Readonly<{
  by: "lock" | "otherRule";
  conditions: readonly BehaviourRuleCondition[];
}>;

const NO_PIPELINE = "";

export function effectOf(rule: AccountSwitchingRule): RuleEffect {
  return RULE_EFFECTS.find((effect) =>
    SWITCH_TO[effect].join() === rule.switchTo.join()
  ) ?? "stay";
}

export function newDraft(id: string): RuleDraft {
  return {
    id,
    level: "organization",
    pipeline: "",
    when: ["usage_limit_reached"],
    effect: "organizationApiKey",
    locked: false,
  };
}

export function draftOf(rule: AccountSwitchingRule): RuleDraft {
  return {
    id: rule.id,
    level: rule.scope.level,
    pipeline: rule.scope.level === "pipeline" ? rule.scope.pipeline : "",
    when: rule.when,
    effect: effectOf(rule),
    locked: rule.locked,
  };
}

export function draftProblems(draft: RuleDraft): DraftProblem[] {
  return [
    ...(draft.when.length === 0 ? ["whenRequired" as const] : []),
    ...(draft.level === "pipeline" && draft.pipeline.trim() === ""
      ? ["pipelineRequired" as const]
      : []),
  ];
}

export function ruleOf(draft: RuleDraft): AccountSwitchingRule {
  const switchTo = [...SWITCH_TO[draft.effect]];
  return {
    id: draft.id,
    behaviour: "accountSwitching",
    scope: draft.level === "pipeline"
      ? { level: "pipeline", pipeline: draft.pipeline.trim() }
      : { level: "organization" },
    when: BEHAVIOUR_RULE_CONDITIONS.filter((condition) =>
      draft.when.includes(condition)
    ),
    switchAccount: switchTo.length > 0,
    switchTo,
    locked: draft.level === "organization" && draft.locked,
  };
}

export function withRule(
  rules: readonly AccountSwitchingRule[],
  rule: AccountSwitchingRule,
): AccountSwitchingRule[] {
  return rules.some((held) => held.id === rule.id)
    ? rules.map((held) => held.id === rule.id ? rule : held)
    : [...rules, rule];
}

export function withoutRule(
  rules: readonly AccountSwitchingRule[],
  id: string,
): AccountSwitchingRule[] {
  return rules.filter((held) => held.id !== id);
}

export function sameRules(
  a: readonly AccountSwitchingRule[],
  b: readonly AccountSwitchingRule[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function setAside(
  rules: readonly AccountSwitchingRule[],
  rule: AccountSwitchingRule,
): SetAside | null {
  const pipeline = rule.scope.level === "pipeline"
    ? rule.scope.pipeline
    : NO_PIPELINE;
  const lost = rule.when.flatMap((condition) => {
    const decision = evaluateAccountSwitching(rules, { pipeline, condition });
    const winner = decision.appliedRule;
    if (winner === null || winner.id === rule.id) return [];
    const same = decision.switchTo.join() === rule.switchTo.join();
    return same ? [] : [{ condition, locked: winner.locked }];
  });
  if (lost.length === 0) return null;
  const byLock = lost.filter((entry) => entry.locked);
  const chosen = byLock.length > 0 ? byLock : lost;
  return {
    by: byLock.length > 0 ? "lock" : "otherRule",
    conditions: chosen.map((entry) => entry.condition),
  };
}
