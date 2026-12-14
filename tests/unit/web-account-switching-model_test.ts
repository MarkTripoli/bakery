import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type AccountSwitchingRule,
  AccountSwitchingRuleSchema,
} from "../../packages/contracts/src/behaviour-rules.ts";
import {
  draftOf,
  draftProblems,
  effectOf,
  newDraft,
  RULE_EFFECTS,
  ruleOf,
  sameRules,
  setAside,
  withoutRule,
  withRule,
} from "../../apps/web/src/pages/account-switching/model.ts";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const rule = (
  n: number,
  changes: Partial<AccountSwitchingRule> = {},
): AccountSwitchingRule => ({
  id: id(n),
  behaviour: "accountSwitching",
  scope: { level: "organization" },
  when: ["usage_limit_reached"],
  switchAccount: true,
  switchTo: ["organization_api_key"],
  locked: false,
  ...changes,
});

const stays = { switchAccount: false, switchTo: [] };

test("every effect a person can choose becomes a rule the contract accepts and reads back the same", () => {
  for (const effect of RULE_EFFECTS) {
    const built = ruleOf({ ...newDraft(id(1)), effect });
    assertEquals(AccountSwitchingRuleSchema.safeParse(built).success, true);
    assertEquals(effectOf(built), effect);
    assertEquals(ruleOf(draftOf(built)), built);
  }
});

test("a pipeline rule trims its key, lists conditions in the contract's order and is never locked", () => {
  const built = ruleOf({
    id: id(1),
    level: "pipeline",
    pipeline: "  bug ",
    when: ["rate_limited", "usage_limit_reached"],
    effect: "stay",
    locked: true,
  });
  assertEquals(built, {
    id: id(1),
    behaviour: "accountSwitching",
    scope: { level: "pipeline", pipeline: "bug" },
    when: ["usage_limit_reached", "rate_limited"],
    switchAccount: false,
    switchTo: [],
    locked: false,
  });
  assertEquals(AccountSwitchingRuleSchema.safeParse(built).success, true);
});

test("a draft with no condition or no pipeline key names what is missing", () => {
  assertEquals(draftProblems(newDraft(id(1))), []);
  assertEquals(
    draftProblems({
      ...newDraft(id(1)),
      level: "pipeline",
      pipeline: "  ",
      when: [],
    }),
    ["whenRequired", "pipelineRequired"],
  );
});

test("putting a rule replaces the one with its id or adds it; removing drops it", () => {
  const first = rule(1);
  const second = rule(2);
  const edited = rule(1, { locked: true });
  assertEquals(withRule([first], second), [first, second]);
  assertEquals(withRule([first, second], edited), [edited, second]);
  assertEquals(withoutRule([first, second], id(1)), [second]);
  assertEquals(sameRules([first, second], [first, second]), true);
  assertEquals(sameRules([first, second], [second, first]), false);
});

test("a pipeline rule that disagrees with a locked organization rule is set aside by the lock", () => {
  const lock = rule(1, { locked: true, ...stays });
  const bug = rule(2, {
    scope: { level: "pipeline", pipeline: "bug" },
    when: ["usage_limit_reached", "rate_limited"],
  });
  assertEquals(setAside([lock, bug], bug), {
    by: "lock",
    conditions: ["usage_limit_reached"],
  });
  assertEquals(setAside([lock, bug], lock), null);
});

test("a rule that agrees with the winner, or wins itself, is not set aside", () => {
  const lock = rule(1, { locked: true });
  const bug = rule(2, { scope: { level: "pipeline", pipeline: "bug" } });
  assertEquals(setAside([lock, bug], bug), null);
  const organization = rule(3, stays);
  assertEquals(setAside([organization, bug], bug), null);
  assertEquals(setAside([organization, bug], organization), null);
});

test("of two rules at one level that disagree, the later id is set aside by the other rule", () => {
  const first = rule(1);
  const second = rule(2, stays);
  assertEquals(setAside([second, first], second), {
    by: "otherRule",
    conditions: ["usage_limit_reached"],
  });
  assertEquals(setAside([second, first], first), null);
});
