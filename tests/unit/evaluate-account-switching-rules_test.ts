import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  type AccountSwitchingRule,
  AccountSwitchingDecisionSchema,
  AccountSwitchingRuleSchema,
  chooseSwitchTarget,
  conditionForIncidentReason,
  evaluateAccountSwitching,
  type SwitchCandidate,
} from "../../packages/contracts/src/behaviour-rules.ts";
import { PROVIDER_INCIDENT_REASONS } from "../../packages/contracts/src/provider-incidents.ts";

const ORG_RULE = "11111111-1111-4111-8111-111111111111";
const BUG_RULE = "22222222-2222-4222-8222-222222222222";
const FEATURE_RULE = "33333333-3333-4333-8333-333333333333";
const REQUESTER = "44444444-4444-4444-8444-444444444444";
const SOMEONE_ELSE = "55555555-5555-4555-8555-555555555555";

const rule = (
  id: string,
  fields: Partial<AccountSwitchingRule>,
): AccountSwitchingRule =>
  AccountSwitchingRuleSchema.parse({
    id,
    behaviour: "accountSwitching",
    scope: { level: "organization" },
    when: ["usage_limit_reached"],
    switchAccount: true,
    switchTo: ["organization_api_key"],
    locked: false,
    ...fields,
  });

const bugSwitches = rule(BUG_RULE, {
  scope: { level: "pipeline", pipeline: "bug" },
});

const usageLimit = {
  pipeline: "bug",
  condition: "usage_limit_reached",
} as const;

test("with no rule, Bakery never switches accounts", () => {
  const decision = evaluateAccountSwitching([], usageLimit);
  assertEquals(decision.outcome, "no_rule");
  assertEquals(decision.appliedRule, null);
  assertEquals(decision.switchTo, []);
  AccountSwitchingDecisionSchema.parse(decision);
  assertEquals(
    chooseSwitchTarget(decision, [{
      routeId: "key",
      billingRoute: "api_metered",
      accountOwnerPrincipalId: null,
      health: "healthy",
      priced: true,
    }], REQUESTER),
    null,
  );
});

test("a rule on one pipeline does not affect another pipeline", () => {
  const featureStays = rule(FEATURE_RULE, {
    scope: { level: "pipeline", pipeline: "feature" },
    switchAccount: false,
    switchTo: [],
  });
  const rules = [bugSwitches, featureStays];
  const onBug = evaluateAccountSwitching(rules, usageLimit);
  assertEquals(onBug.outcome, "switch");
  assertEquals(onBug.appliedRule?.id, BUG_RULE);
  const onFeature = evaluateAccountSwitching(rules, {
    pipeline: "feature",
    condition: "usage_limit_reached",
  });
  assertEquals(onFeature.outcome, "stay");
  assertEquals(onFeature.appliedRule?.id, FEATURE_RULE);
  const onDocs = evaluateAccountSwitching(rules, {
    pipeline: "docs",
    condition: "usage_limit_reached",
  });
  assertEquals(onDocs.outcome, "no_rule");
});

test("a rule applies only on the conditions it names", () => {
  const decision = evaluateAccountSwitching([bugSwitches], {
    pipeline: "bug",
    condition: "rate_limited",
  });
  assertEquals(decision.outcome, "no_rule");
});

test("an organization lock wins over a conflicting pipeline rule and says so", () => {
  const lockedStay = rule(ORG_RULE, {
    switchAccount: false,
    switchTo: [],
    locked: true,
  });
  const decision = evaluateAccountSwitching(
    [bugSwitches, lockedStay],
    usageLimit,
  );
  assertEquals(decision.outcome, "stay");
  assertEquals(decision.appliedRule, {
    id: ORG_RULE,
    scope: { level: "organization" },
    locked: true,
  });
  assertEquals(decision.overriddenByLock, [BUG_RULE]);
});

test("a pipeline rule refines an unlocked organization rule", () => {
  const orgStays = rule(ORG_RULE, { switchAccount: false, switchTo: [] });
  const decision = evaluateAccountSwitching(
    [orgStays, bugSwitches],
    usageLimit,
  );
  assertEquals(decision.outcome, "switch");
  assertEquals(decision.appliedRule?.id, BUG_RULE);
  assertEquals(decision.overriddenByLock, []);
  const elsewhere = evaluateAccountSwitching([orgStays, bugSwitches], {
    pipeline: "feature",
    condition: "usage_limit_reached",
  });
  assertEquals(elsewhere.outcome, "stay");
  assertEquals(elsewhere.appliedRule?.id, ORG_RULE);
});

test("a lock that agrees with a pipeline rule overrides nothing", () => {
  const lockedSwitch = rule(ORG_RULE, { locked: true });
  const decision = evaluateAccountSwitching(
    [lockedSwitch, bugSwitches],
    usageLimit,
  );
  assertEquals(decision.appliedRule?.id, ORG_RULE);
  assertEquals(decision.overriddenByLock, []);
});

test("overlapping pipeline rules report the rules they set aside", () => {
  const otherBug = rule(FEATURE_RULE, {
    scope: { level: "pipeline", pipeline: "bug" },
    switchAccount: false,
    switchTo: [],
  });
  const agreeing = rule("66666666-6666-4666-8666-666666666666", {
    scope: { level: "pipeline", pipeline: "bug" },
  });
  const decision = evaluateAccountSwitching(
    [otherBug, agreeing, bugSwitches],
    usageLimit,
  );
  assertEquals(decision.appliedRule?.id, BUG_RULE);
  assertEquals(decision.shadowedRules, [FEATURE_RULE]);
  AccountSwitchingDecisionSchema.parse(decision);
});

test("overlapping locked organization rules report the rules they set aside", () => {
  const lockedStay = rule(BUG_RULE, {
    switchAccount: false,
    switchTo: [],
    locked: true,
  });
  const lockedSwitch = rule(ORG_RULE, { locked: true });
  const decision = evaluateAccountSwitching(
    [lockedStay, lockedSwitch],
    usageLimit,
  );
  assertEquals(decision.appliedRule?.id, ORG_RULE);
  assertEquals(decision.shadowedRules, [BUG_RULE]);
});

test("a lock with the same targets in another order still disagrees", () => {
  const lockedOrder = rule(ORG_RULE, {
    locked: true,
    switchTo: ["organization_api_key", "requester_subscription"],
  });
  const bugOrder = rule(BUG_RULE, {
    scope: { level: "pipeline", pipeline: "bug" },
    switchTo: ["requester_subscription", "organization_api_key"],
  });
  const decision = evaluateAccountSwitching(
    [lockedOrder, bugOrder],
    usageLimit,
  );
  assertEquals(decision.overriddenByLock, [BUG_RULE]);
});

test("the rule schema refuses a locked pipeline rule and a switch with no target", () => {
  assert(
    !AccountSwitchingRuleSchema.safeParse({
      ...bugSwitches,
      locked: true,
    }).success,
  );
  assert(
    !AccountSwitchingRuleSchema.safeParse({ ...bugSwitches, switchTo: [] })
      .success,
  );
  assert(
    !AccountSwitchingRuleSchema.safeParse({
      ...bugSwitches,
      when: ["rate_limited", "rate_limited"],
    }).success,
  );
});

test("a usage limit incident is the usage_limit_reached condition", () => {
  assertEquals(
    conditionForIncidentReason("quota_exhausted"),
    "usage_limit_reached",
  );
  assertEquals(conditionForIncidentReason("timeout"), "provider_unavailable");
  assertEquals(
    conditionForIncidentReason("reachable_inference_unverified"),
    null,
  );
  const unmapped = PROVIDER_INCIDENT_REASONS.filter((reason) =>
    conditionForIncidentReason(reason) === null
  );
  assertEquals(unmapped, ["reachable_inference_unverified"]);
});

const candidate = (
  routeId: string,
  fields: Partial<SwitchCandidate>,
): SwitchCandidate => ({
  routeId,
  billingRoute: "subscription",
  accountOwnerPrincipalId: REQUESTER,
  health: "healthy",
  priced: true,
  ...fields,
});

test("a switch picks the first allowed account in the rule's order", () => {
  const both = rule(BUG_RULE, {
    scope: { level: "pipeline", pipeline: "bug" },
    switchTo: ["requester_subscription", "organization_api_key"],
  });
  const decision = evaluateAccountSwitching([both], usageLimit);
  const candidates = [
    candidate("key", {
      billingRoute: "api_metered",
      accountOwnerPrincipalId: null,
    }),
    candidate("mine", {}),
  ];
  assertEquals(
    chooseSwitchTarget(decision, candidates, REQUESTER)?.routeId,
    "mine",
  );
});

test("a personal subscription serves only its owner's tasks", () => {
  const subscriptionOnly = rule(BUG_RULE, {
    scope: { level: "pipeline", pipeline: "bug" },
    switchTo: ["requester_subscription"],
  });
  const decision = evaluateAccountSwitching([subscriptionOnly], usageLimit);
  const theirs = [
    candidate("theirs", { accountOwnerPrincipalId: SOMEONE_ELSE }),
  ];
  assertEquals(chooseSwitchTarget(decision, theirs, REQUESTER), null);
  assertEquals(
    chooseSwitchTarget(decision, [candidate("mine", {})], null),
    null,
  );
});

test("a switch skips accounts that are paused or cannot be priced", () => {
  const decision = evaluateAccountSwitching([bugSwitches], usageLimit);
  const candidates = [
    candidate("open", { billingRoute: "api_metered", health: "open" }),
    candidate("unpriced", { billingRoute: "api_metered", priced: false }),
    candidate("ready", { billingRoute: "api_metered" }),
  ];
  assertEquals(
    chooseSwitchTarget(decision, candidates, REQUESTER)?.routeId,
    "ready",
  );
});
