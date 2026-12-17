import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  evaluateLabels,
  type LabelRule,
} from "../../packages/contracts/src/label-rules.ts";
import {
  appliedLabelsOf,
  labeledEventFields,
} from "../../apps/server/src/modules/work/ticket-sync.ts";
import { triggerLabelWorkflow } from "../../apps/server/src/modules/workflows/label-workflow-trigger.ts";
import {
  applyLabelRules,
  isOlderObservation,
  NO_LABEL_RULE_EFFECTS,
  planLabelRuleActions,
  priorityOrdinal,
  rankByLabelPriority,
  type WorkflowTriggerOutcome,
} from "../../apps/server/src/modules/agents/label-rule-apply.ts";

const PRIORITY = "11111111-1111-4111-8111-111111111111";
const HOLD = "22222222-2222-4222-8222-222222222222";
const GATE = "33333333-3333-4333-8333-333333333333";
const FLOW = "44444444-4444-4444-8444-444444444444";

function rule(
  id: string,
  name: string,
  behaviours: LabelRule["behaviours"],
  trustedActors: string[] = [],
): LabelRule {
  return {
    id,
    name,
    description: "Does something with the labelled item.",
    behaviours,
    trustedActors,
    enabled: true,
  };
}

const RULES: LabelRule[] = [
  rule(PRIORITY, "priority:high", [{ kind: "priority", rank: "top" }]),
  rule(HOLD, "needs-owner-input", [{ kind: "needsOwnerInput" }]),
  rule(GATE, "ready-to-merge", [{ kind: "mergeGate" }], ["maintainer"]),
  rule(FLOW, "deploy", [{ kind: "triggerWorkflow", workflow: "deploy-flow" }]),
];

const member = { kind: "member" } as const;
const outsider = { kind: "external", login: "drive-by" } as const;

test("adding priority:high ranks the item at the top and names the rule (AC 1)", () => {
  const plan = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, [{ name: "Priority:High", appliedBy: outsider }]),
  );
  const ranked = plan.actions.filter(({ action }) => action === "ranked");
  assertEquals(ranked, [{
    ruleId: PRIORITY,
    ruleName: "priority:high",
    label: "Priority:High",
    action: "ranked",
    detail: "top",
  }]);
  assertEquals(plan.effects.priority?.rank, "top");
  const again = planLabelRuleActions(
    plan.effects,
    evaluateLabels(RULES, [{ name: "priority:high", appliedBy: outsider }]),
  );
  assertEquals(again.actions.filter(({ action }) => action === "ranked"), []);
});

test("a ranked item moves ahead of unranked ones, a bottom one behind", () => {
  const ordinals = new Map([
    ["a", priorityOrdinal(null)],
    ["b", priorityOrdinal("top")],
    ["c", priorityOrdinal("bottom")],
  ]);
  assertEquals(
    rankByLabelPriority(["a", "c", "d", "b"], ordinals, (ref) => ref),
    ["b", "a", "d", "c"],
  );
});

test("needs-owner-input holds the item and removing the label resumes it (AC 2)", () => {
  const held = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, [{ name: "needs-owner-input", appliedBy: outsider }]),
  );
  assertEquals(
    held.actions.filter(({ action }) => action === "held").map((entry) =>
      entry.ruleName
    ),
    ["needs-owner-input"],
  );
  assertEquals(held.effects.hold?.ruleId, HOLD);
  const resumed = planLabelRuleActions(held.effects, evaluateLabels(RULES, []));
  assertEquals(
    resumed.actions.filter(({ action }) =>
      action === "resumed" || action === "held"
    ).map(({ action }) => action),
    ["resumed"],
  );
  assertEquals(resumed.effects.hold, null);
});

test("a missing merge-gate label fails the gate with the rule named (AC 3)", () => {
  const missing = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, []),
  );
  assertEquals(
    missing.actions.filter(({ action }) => action === "merge_gate_failed"),
    [{
      ruleId: GATE,
      ruleName: "ready-to-merge",
      label: "ready-to-merge",
      action: "merge_gate_failed",
      detail: "label_missing",
    }],
  );
  const present = planLabelRuleActions(
    missing.effects,
    evaluateLabels(RULES, [{ name: "ready-to-merge", appliedBy: member }]),
  );
  assertEquals(
    present.actions.map(({ action }) => action).includes("merge_gate_passed"),
    true,
  );
});

test("a gating label from an untrusted login is ignored and the reason recorded (AC 5)", () => {
  const plan = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, [
      { name: "deploy", appliedBy: outsider },
      { name: "ready-to-merge", appliedBy: outsider },
    ]),
  );
  assertEquals(
    plan.actions.filter(({ action }) => action === "workflow_triggered"),
    [],
  );
  assertEquals(
    plan.actions.filter(({ action }) => action === "behaviour_ignored").map(
      ({ ruleName, detail }) => [ruleName, detail],
    ),
    [
      ["deploy", "triggerWorkflow:actor_not_trusted"],
      ["ready-to-merge", "mergeGate:actor_not_trusted"],
    ],
  );
  assertEquals(plan.effects.mergeGates[GATE], false);
  const trusted = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, [{ name: "deploy", appliedBy: member }]),
  );
  assertEquals(
    trusted.actions.filter(({ action }) => action === "workflow_triggered")
      .map(({ detail }) => detail),
    ["deploy-flow"],
  );
});

test("a linked label counts as its proven applier, and as an unknown applier without proof", () => {
  assertEquals(
    appliedLabelsOf(["Ready-To-Merge", "bug"], {
      labelProvenance: {
        "ready-to-merge": {
          kind: "applied",
          actorId: "7",
          actorLogin: "maintainer",
          appliedAt: "2026-12-16T00:00:00.000Z",
        },
      },
    }),
    [
      {
        name: "Ready-To-Merge",
        appliedBy: { kind: "external", login: "maintainer" },
      },
      { name: "bug", appliedBy: { kind: "unknown" } },
    ],
  );
});

test("a gating label whose applier is unknown is ignored with that reason, and still ranks", () => {
  const unknown = { kind: "unknown" } as const;
  const plan = planLabelRuleActions(
    NO_LABEL_RULE_EFFECTS,
    evaluateLabels(RULES, [
      { name: "deploy", appliedBy: unknown },
      { name: "ready-to-merge", appliedBy: unknown },
      { name: "priority:high", appliedBy: unknown },
    ]),
  );
  assertEquals(
    plan.actions.filter(({ action }) => action === "workflow_triggered"),
    [],
  );
  assertEquals(
    plan.actions.filter(({ action }) => action === "behaviour_ignored").map(
      ({ ruleName, detail }) => [ruleName, detail],
    ),
    [
      ["deploy", "triggerWorkflow:actor_unknown"],
      ["ready-to-merge", "mergeGate:actor_unknown"],
    ],
  );
  assertEquals(plan.effects.mergeGates[GATE], false);
  assertEquals(plan.effects.priority?.rank, "top");
});

const FRESH_STATE = {
  id: "88888888-8888-4888-8888-888888888888",
  labels: [],
  effects: {},
  version: 1,
  observed_at: null,
};

function fakeTransaction(
  calls: { sql: string; values: unknown[] }[],
  state: Record<string, unknown> = FRESH_STATE,
) {
  return {
    query: (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (/from bakery\.label_rules/.test(sql)) {
        return Promise.resolve({
          rows: RULES.map((entry) => ({
            id: entry.id,
            name: entry.name,
            description: entry.description,
            behaviours: entry.behaviours,
            trusted_actors: entry.trustedActors,
            enabled: true,
          })),
        });
      }
      if (/from bakery\.label_rule_item_states/.test(sql)) {
        return Promise.resolve({ rows: [state] });
      }
      if (/event_clock/.test(sql)) {
        return Promise.resolve({ rows: [{ sequence: "1" }] });
      }
      if (/coalesce\(max\(aggregate_version\)/.test(sql)) {
        return Promise.resolve({ rows: [{ version: 1 }] });
      }
      if (/insert into bakery\.domain_events/.test(sql)) {
        return Promise.resolve({ rows: [{ id: crypto.randomUUID() }] });
      }
      return Promise.resolve({ rows: [] });
    },
  } as unknown as Parameters<typeof applyLabelRules>[0];
}

function applyDeploy(
  calls: { sql: string; values: unknown[] }[],
  outcome: WorkflowTriggerOutcome,
  options: Readonly<{
    state?: Record<string, unknown>;
    asked?: (readonly string[])[];
  }> = {},
) {
  return applyLabelRules(fakeTransaction(calls, options.state), {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item: {
      kind: "linked_issue",
      ref: "66666666-6666-4666-8666-666666666666#13",
      taskId: null,
      repositoryId: "77777777-7777-4777-8777-777777777777",
    },
    labels: [{ name: "deploy", appliedBy: member }],
    traceId: "0123456789abcdef0123456789abcdef",
    triggerWorkflow: (_transaction, request) => {
      options.asked?.push(request.startedStarts);
      return Promise.resolve(outcome);
    },
  });
}

function storedEffects(calls: { sql: string; values: unknown[] }[]) {
  const state = calls.find(({ sql }) =>
    /update bakery\.label_rule_item_states/.test(sql)
  );
  return JSON.parse(String(state?.values[4])) as {
    workflows: string[];
    workflowStarts: string[];
  };
}

function storedWorkflows(calls: { sql: string; values: unknown[] }[]) {
  return storedEffects(calls).workflows;
}

test("a workflow start that fired is recorded with its outcome and remembered", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const applied = await applyDeploy(calls, {
    started: ["on-label"],
    pending: false,
    outcome: "started",
  });
  assertEquals(
    applied.actions.filter(({ action }) => action === "workflow_triggered")
      .map(({ detail }) => detail),
    ["deploy-flow:started"],
  );
  assertEquals(storedWorkflows(calls), [`${FLOW}:deploy-flow`]);
  assertEquals(storedEffects(calls).workflowStarts, [
    `${FLOW}:deploy-flow:on-label`,
  ]);
});

test("one start that started and one that failed: only the started one is remembered, and the workflow is tried again", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const asked: (readonly string[])[] = [];
  const applied = await applyDeploy(calls, {
    started: ["first"],
    pending: true,
    outcome: "started,failed:start_failed",
  }, { asked });
  assertEquals(asked, [[]]);
  assertEquals(
    applied.actions.filter(({ action }) => action === "workflow_triggered")
      .map(({ detail }) => detail),
    ["deploy-flow:started,failed:start_failed"],
  );
  assertEquals(storedWorkflows(calls), []);
  assertEquals(storedEffects(calls).workflowStarts, [
    `${FLOW}:deploy-flow:first`,
  ]);

  const retryCalls: { sql: string; values: unknown[] }[] = [];
  const retryAsked: (readonly string[])[] = [];
  await applyDeploy(retryCalls, {
    started: ["second"],
    pending: false,
    outcome: "started",
  }, {
    asked: retryAsked,
    state: { ...FRESH_STATE, effects: storedEffects(calls) },
  });
  assertEquals(retryAsked, [["first"]]);
  assertEquals(storedWorkflows(retryCalls), [`${FLOW}:deploy-flow`]);
  assertEquals(storedEffects(retryCalls).workflowStarts, [
    `${FLOW}:deploy-flow:first`,
    `${FLOW}:deploy-flow:second`,
  ]);
});

test("a workflow start that was refused records no event and no key, so the next sync tries again", async () => {
  for (const outcome of ["no_live_start", "skipped_rate", "duplicate"]) {
    const calls: { sql: string; values: unknown[] }[] = [];
    const applied = await applyDeploy(calls, {
      started: [],
      pending: true,
      outcome,
    });
    assertEquals(
      applied.actions.filter(({ action }) => action === "workflow_triggered"),
      [],
      outcome,
    );
    assertEquals(storedWorkflows(calls), [], outcome);
  }
});

test("applying records one history event per action with the rule and label", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (/from bakery\.label_rules/.test(sql)) {
        return Promise.resolve({
          rows: RULES.map((entry) => ({
            id: entry.id,
            name: entry.name,
            description: entry.description,
            behaviours: entry.behaviours,
            trusted_actors: entry.trustedActors,
            enabled: true,
          })),
        });
      }
      if (/from bakery\.label_rule_item_states/.test(sql)) {
        return Promise.resolve({ rows: [FRESH_STATE] });
      }
      if (/event_clock/.test(sql)) {
        return Promise.resolve({ rows: [{ sequence: "1" }] });
      }
      if (/coalesce\(max\(aggregate_version\)/.test(sql)) {
        return Promise.resolve({ rows: [{ version: 1 }] });
      }
      if (/insert into bakery\.domain_events/.test(sql)) {
        return Promise.resolve({ rows: [{ id: crypto.randomUUID() }] });
      }
      return Promise.resolve({ rows: [] });
    },
  };
  const triggered: string[] = [];
  const applied = await applyLabelRules(
    transaction as unknown as Parameters<typeof applyLabelRules>[0],
    {
      organizationId: "55555555-5555-4555-8555-555555555555",
      item: {
        kind: "linked_issue",
        ref: "66666666-6666-4666-8666-666666666666#12",
        taskId: null,
        repositoryId: "77777777-7777-4777-8777-777777777777",
      },
      labels: [
        { name: "priority:high", appliedBy: outsider },
        { name: "deploy", appliedBy: { kind: "external", login: "x" } },
        { name: "needs-owner-input", appliedBy: outsider },
      ],
      traceId: "0123456789abcdef0123456789abcdef",
      triggerWorkflow: (_transaction, request) => {
        triggered.push(request.workflow);
        return Promise.resolve({
          started: ["on-label"],
          pending: false,
          outcome: "started",
        });
      },
    },
  );
  assertEquals(triggered, []);
  assertEquals(applied.held, true);
  assertEquals(
    applied.actions.map(({ action, ruleName }) => [action, ruleName]),
    [
      ["ranked", "priority:high"],
      ["held", "needs-owner-input"],
      ["merge_gate_failed", "ready-to-merge"],
      ["behaviour_ignored", "deploy"],
    ],
  );
  const events = calls.filter(({ sql }) =>
    /insert into bakery\.domain_events/.test(sql)
  );
  assertEquals(events.length, 4);
  assertEquals(
    events.every(({ values }) => values[2] === "labelRule.applied"),
    true,
  );
  const state = calls.find(({ sql }) =>
    /update bakery\.label_rule_item_states/.test(sql)
  );
  assertEquals(state?.values.slice(5, 7), [0, true]);
});

test("a first application claims the item's row before it reads and plans under the lock", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  await applyDeploy(calls, {
    started: ["on-label"],
    pending: false,
    outcome: "started",
  });
  const order = calls.map(({ sql }) =>
    /insert into bakery\.label_rule_item_states[\s\S]*on conflict[\s\S]*do nothing/
        .test(sql)
      ? "claim"
      : /from bakery\.label_rule_item_states[\s\S]*for update/.test(sql)
      ? "lock"
      : /update bakery\.label_rule_item_states/.test(sql)
      ? "write"
      : null
  ).filter((step) => step !== null);
  assertEquals(order, ["claim", "lock", "write"]);
});

test("an observation older than the stored one is stale; a missing or equal one is not", () => {
  const stored = new Date("2026-08-02T00:00:00.000Z");
  assertEquals(isOlderObservation("2026-08-01T00:00:00.000Z", stored), true);
  assertEquals(isOlderObservation("2026-08-02T00:00:00.000Z", stored), false);
  assertEquals(isOlderObservation("2026-08-03T00:00:00.000Z", stored), false);
  assertEquals(isOlderObservation(null, stored), false);
  assertEquals(isOlderObservation("2026-08-01T00:00:00.000Z", null), false);
});

test("a stale answer writes nothing and records no action", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const base = fakeTransaction(calls);
  const transaction = {
    query: (sql: string, values: unknown[] = []) =>
      /select id, labels, effects, version, observed_at/.test(sql)
        ? (calls.push({ sql, values }),
          Promise.resolve({
            rows: [{
              ...FRESH_STATE,
              labels: [{ name: "needs-owner-input", appliedBy: member }],
              effects: {
                hold: {
                  ruleId: HOLD,
                  ruleName: "needs-owner-input",
                  label: "needs-owner-input",
                },
              },
              observed_at: new Date("2026-08-02T00:00:00.000Z"),
            }],
          }))
        : base.query(sql, values),
  } as unknown as Parameters<typeof applyLabelRules>[0];
  const applied = await applyLabelRules(transaction, {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item: {
      kind: "linked_issue",
      ref: "66666666-6666-4666-8666-666666666666#14",
      taskId: null,
      repositoryId: null,
    },
    labels: [],
    traceId: "0123456789abcdef0123456789abcdef",
    observedAt: "2026-08-01T00:00:00.000Z",
  });
  assertEquals(applied.actions, []);
  assertEquals(applied.held, true);
  assertEquals(
    calls.some(({ sql }) => /update bakery\.label_rule_item_states/.test(sql)),
    false,
  );
});

const WORKFLOW = "99999999-9999-4999-8999-999999999999";
const VERSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function workflowTransaction(locked: unknown[][]) {
  return {
    query: (sql: string, values: unknown[] = []) => {
      if (/from bakery\.workflow_definitions definition/.test(sql)) {
        return Promise.resolve({
          rows: [{
            workflow_id: WORKFLOW,
            version_id: VERSION,
            starts: [
              {
                id: "any-label",
                on: {
                  kind: "event",
                  eventKind: "work_item.labeled",
                  filter: {},
                },
              },
              {
                id: "this-issue",
                on: {
                  kind: "event",
                  eventKind: "work_item.labeled",
                  filter: { number: 13, repositoryId: 4242 },
                },
              },
              {
                id: "other-issue",
                on: {
                  kind: "event",
                  eventKind: "work_item.labeled",
                  filter: { number: 14 },
                },
              },
            ],
          }],
        });
      }
      if (/from bakery\.workflow_definitions[\s\S]*for update/.test(sql)) {
        locked.push(values);
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [] });
    },
  } as unknown as Parameters<typeof triggerLabelWorkflow>[0];
}

test("a label workflow tries every live start whose filter matches the item, and no other", async () => {
  const locked: unknown[][] = [];
  const outcome = await triggerLabelWorkflow(workflowTransaction(locked), {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item: {
      kind: "linked_issue",
      ref: "66666666-6666-4666-8666-666666666666#13",
      taskId: null,
      repositoryId: "77777777-7777-4777-8777-777777777777",
      eventFields: labeledEventFields({ externalRepositoryId: "4242" }, 13),
    },
    workflow: WORKFLOW,
    startedStarts: [],
  });
  assertEquals(locked.length, 2);
  assertEquals(outcome, {
    started: [],
    pending: true,
    outcome: "superseded",
  });
});

test("a label workflow skips the starts that already started and tries only the rest", async () => {
  const item = {
    kind: "linked_issue" as const,
    ref: "66666666-6666-4666-8666-666666666666#13",
    taskId: null,
    repositoryId: "77777777-7777-4777-8777-777777777777",
    eventFields: labeledEventFields({ externalRepositoryId: "4242" }, 13),
  };
  const locked: unknown[][] = [];
  const retried = await triggerLabelWorkflow(workflowTransaction(locked), {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item,
    workflow: WORKFLOW,
    startedStarts: [`${VERSION}/any-label`],
  });
  assertEquals(locked.length, 1);
  assertEquals(retried.pending, true);

  const none: unknown[][] = [];
  const done = await triggerLabelWorkflow(workflowTransaction(none), {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item,
    workflow: WORKFLOW,
    startedStarts: [`${VERSION}/any-label`, `${VERSION}/this-issue`],
  });
  assertEquals(none.length, 0);
  assertEquals(done, {
    started: [],
    pending: false,
    outcome: "already_started",
  });
});

test("a start recorded under an earlier workflow version fires again under the active version", async () => {
  const locked: unknown[][] = [];
  const outcome = await triggerLabelWorkflow(workflowTransaction(locked), {
    organizationId: "55555555-5555-4555-8555-555555555555",
    item: {
      kind: "linked_issue",
      ref: "66666666-6666-4666-8666-666666666666#13",
      taskId: null,
      repositoryId: "77777777-7777-4777-8777-777777777777",
      eventFields: labeledEventFields({ externalRepositoryId: "4242" }, 13),
    },
    workflow: WORKFLOW,
    startedStarts: [
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/any-label",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/this-issue",
      "any-label",
    ],
  });
  assertEquals(locked.length, 2);
  assertEquals(outcome.pending, true);
});

test("the labelled event carries the issue number and the provider repository id when it is numeric", () => {
  assertEquals(labeledEventFields({ externalRepositoryId: "4242" }, 13), {
    number: 13,
    repositoryId: 4242,
  });
  assertEquals(labeledEventFields({ externalRepositoryId: "owner/repo" }, 13), {
    number: 13,
  });
});
