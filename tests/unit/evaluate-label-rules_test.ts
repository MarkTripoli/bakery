import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type AppliedLabel,
  checkLabelMergeGates,
  evaluateLabels,
  type LabelRule,
  LabelRuleSchema,
} from "../../packages/contracts/src/label-rules.ts";

const member = { kind: "member" } as const;
const stranger = { kind: "external", login: "drive-by" } as const;
const maintainer = { kind: "external", login: "Maintainer" } as const;

function rule(
  overrides: Partial<LabelRule> & Pick<LabelRule, "name" | "behaviours">,
): LabelRule {
  return {
    id: crypto.randomUUID(),
    description: "Does what the label says.",
    trustedActors: ["maintainer"],
    enabled: true,
    ...overrides,
  };
}

const highPriority = rule({
  name: "priority:high",
  behaviours: [{ kind: "priority", rank: "top" }],
});
const ownerInput = rule({
  name: "needs-owner-input",
  behaviours: [{ kind: "needsOwnerInput" }],
});
const readyToMerge = rule({
  name: "ready-to-merge",
  behaviours: [{ kind: "mergeGate" }],
});
const deploy = rule({
  name: "deploy",
  behaviours: [{ kind: "triggerWorkflow", workflow: "deploy-preview" }],
});

function labels(
  ...entries: [string, AppliedLabel["appliedBy"]][]
): AppliedLabel[] {
  return entries.map(([name, appliedBy]) => ({ name, appliedBy }));
}

test("a priority label from GitHub puts the item at the top and names its rule", () => {
  const result = evaluateLabels(
    [highPriority],
    labels(["Priority:High", maintainer]),
  );
  assertEquals(result.priority, {
    ruleId: highPriority.id,
    ruleName: "priority:high",
    label: "Priority:High",
    rank: "top",
  });
});

test("the needs-owner-input label holds the item and removing it resumes the item", () => {
  const held = evaluateLabels(
    [ownerInput],
    labels(["needs-owner-input", stranger]),
  );
  assertEquals(held.hold?.ruleId, ownerInput.id);
  assertEquals(evaluateLabels([ownerInput], []).hold, null);
});

test("a missing merge-gate label fails the merge check with the rule named", () => {
  const check = checkLabelMergeGates(evaluateLabels([readyToMerge], []));
  assertEquals(check, {
    passed: false,
    failures: [{
      ruleId: readyToMerge.id,
      ruleName: "ready-to-merge",
      label: "ready-to-merge",
      reason: "label_missing",
    }],
  });
  assertEquals(
    checkLabelMergeGates(
      evaluateLabels([readyToMerge], labels(["ready-to-merge", member])),
    ).passed,
    true,
  );
});

test("a gating label from an untrusted login is ignored and the reason recorded", () => {
  const result = evaluateLabels(
    [readyToMerge, deploy],
    labels(["ready-to-merge", stranger], ["deploy", stranger]),
  );
  assertEquals(checkLabelMergeGates(result).passed, false);
  assertEquals(result.workflows, []);
  assertEquals(
    result.ignored.map(({ ruleName, behaviour, reason }) => ({
      ruleName,
      behaviour,
      reason,
    })),
    [
      {
        ruleName: "deploy",
        behaviour: "triggerWorkflow",
        reason: "actor_not_trusted",
      },
      {
        ruleName: "ready-to-merge",
        behaviour: "mergeGate",
        reason: "actor_not_trusted",
      },
    ],
  );
});

test("a trusted login starts the workflow", () => {
  const result = evaluateLabels([deploy], labels(["deploy", maintainer]));
  assertEquals(result.workflows.map(({ workflow }) => workflow), [
    "deploy-preview",
  ]);
  assertEquals(result.ignored, []);
});

test("a disabled rule does nothing", () => {
  const off = { ...highPriority, enabled: false };
  assertEquals(
    evaluateLabels([off], labels(["priority:high", member])).priority,
    null,
  );
});

test("the strongest priority wins and the first rule by name routes", () => {
  const low = rule({
    name: "a-low",
    behaviours: [{ kind: "priority", rank: "low" }, {
      kind: "route",
      to: "team-a",
    }],
  });
  const top = rule({
    name: "b-top",
    behaviours: [{ kind: "priority", rank: "top" }, {
      kind: "route",
      to: "team-b",
    }],
  });
  const result = evaluateLabels(
    [top, low],
    labels(["a-low", member], ["b-top", member]),
  );
  assertEquals(result.priority?.rank, "top");
  assertEquals(result.route?.to, "team-a");
});

test("the rule schema refuses a repeated behaviour kind, no behaviour and an unknown kind", () => {
  const valid = { ...highPriority };
  assertEquals(LabelRuleSchema.safeParse(valid).success, true);
  for (
    const behaviours of [
      [],
      [{ kind: "priority", rank: "top" }, { kind: "priority", rank: "low" }],
      [{ kind: "close" }],
    ]
  ) {
    assertEquals(
      LabelRuleSchema.safeParse({ ...valid, behaviours }).success,
      false,
    );
  }
});
