import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import { FIX_LOOP_MAX_TRIES } from "../../packages/contracts/src/deliver-templates.ts";
import {
  groupsOfTree,
  stepsOfTree,
  type TreeGroup,
  type TreeNode,
  treeOf,
} from "../../apps/web/src/pages/library/workflow-tree.ts";
import {
  stepGlyph,
  stepLine,
  stepName,
} from "../../apps/web/src/pages/library/workflow-state.ts";

const preset = (id: string) => {
  const found = WORKFLOW_PRESETS.find((candidate) => candidate.id === id);
  assert(found, id);
  return found.spec as unknown;
};

const translate = (key: never) => `t:${key}`;

test("a preset's repair loop is drawn as one Fix until it passes block with its limit", () => {
  const tree = treeOf(preset("fixed-coding-reviewed"));
  assertEquals(
    tree.nodes.map((node) =>
      node.kind === "group" ? [node.label, node.max] : node.uses
    ),
    [
      "task.brief",
      "harness.implement",
      "quality.check",
      "review.independent",
      ["fix", 2],
    ],
  );
  assertEquals(tree.stepCount, 7);
});

test("a Deliver template draws its phase loop by name, and its repair block as rounds of a phase (#429)", () => {
  const groups = (nodes: readonly TreeNode[]): TreeGroup[] =>
    nodes.flatMap((node) =>
      node.kind === "group" ? [node, ...groups(node.children)] : []
    );
  const drawn = groups(treeOf(preset("deliver-lean")).nodes)
    .filter((group) => group.perPhase);
  assertEquals(
    drawn.map((group) => [group.label, group.named, group.max]),
    [["each", "Build each phase", 12], ["fix", undefined, FIX_LOOP_MAX_TRIES]],
  );
  assertEquals(
    stepsOfTree({ ...treeOf(preset("deliver-lean")), nodes: [drawn[0]] })
      .map((step) => step.name),
    [
      "Build the phase",
      "Check the phase",
      "Review the phase",
      "Fix the review findings",
      "Check the fix",
      "Review the fix",
      "Check the review result",
    ],
  );
  const coding = groups(treeOf(preset("fixed-coding-reviewed")).nodes);
  assertEquals(coding.some((group) => group.perPhase), false);
});

test("a flat preset is the same straight line it always was", () => {
  const tree = treeOf(preset("fixed-coding"));
  assertEquals(tree.nodes.map((node) => node.kind), [
    "step",
    "step",
    "step",
    "step",
    "step",
    "step",
    "step",
    "step",
    "step",
  ]);
  assertEquals(tree.stepCount, 9);
});

test("every built-in draws every step it runs: none dropped, none unreadable (#429)", () => {
  for (const { id, spec } of WORKFLOW_PRESETS) {
    const tree = treeOf(spec);
    assertEquals(tree.unreadable, false, id);
    for (const step of stepsOfTree(tree)) {
      assertEquals(step.problem, undefined, `${id}: ${step.id}`);
      assert(step.uses !== "", `${id}: ${step.id} has no action`);
    }
  }
});

test("the row counts the cards the diagram draws: the Deliver templates are 27, 30, 33 and 33 (#429, #1985)", () => {
  assertEquals(
    ["deliver-oneshot", "deliver-lean", "deliver-full", "deliver-prd"].map(
      (id) => treeOf(preset(id)).stepCount,
    ),
    [27, 30, 33, 33],
  );
});

test("a plan review's stop is one card with its own name (#429)", () => {
  const check = stepsOfTree(treeOf(preset("deliver-lean"))).find((step) =>
    step.id === "outline_review_verdict"
  );
  assertEquals([check?.uses, check?.name], [
    "workflow.stop",
    "Check the outline review",
  ]);
});

test("the small change's phase check is one offer card with its own name, not a Yes and an Otherwise arm (#429, #2001)", () => {
  const tree = treeOf(preset("deliver-oneshot"));
  const check = stepsOfTree(tree).find((step) => step.id === "plan_size");
  assertEquals([check?.uses, check?.name, check?.end], [
    "human.approval",
    "Offer Deliver: outlined change",
    undefined,
  ]);
  assertEquals(
    groupsOfTree(tree).map((group) => group.label),
    ["repeat", "each", "fix", "fix"],
  );
});

test("the failed-phase check is one card with its own name in every Deliver template (#429)", () => {
  for (
    const id of [
      "deliver-oneshot",
      "deliver-lean",
      "deliver-full",
      "deliver-prd",
    ]
  ) {
    const check = stepsOfTree(treeOf(preset(id))).find((step) =>
      step.id === "build_result"
    );
    assertEquals(
      [check?.uses, check?.name, check?.end],
      ["workflow.stop", "Check every phase was built", undefined],
      id,
    );
  }
});

test("a sign-off on gates: plan is one approval card, and the run's last stop is the End marker (#429)", () => {
  for (
    const id of [
      "deliver-oneshot",
      "deliver-lean",
      "deliver-full",
      "deliver-prd",
    ]
  ) {
    const tree = treeOf(preset(id));
    const steps = stepsOfTree(tree);
    const approvals = steps.filter((step) =>
      step.uses === "human.approval" && step.id !== "plan_size"
    );
    assert(approvals.length >= 1, id);
    for (const approval of approvals) {
      assert(approval.name?.startsWith("Approve "), `${id}: ${approval.id}`);
      assert(approval.description?.includes("Skipped if"), id);
    }
    assertEquals(
      groupsOfTree(tree).map((group) => group.label),
      ["repeat", "each", "fix", "fix"],
      id,
    );
    const last = steps[steps.length - 1]!;
    assertEquals([last.uses, last.end], ["workflow.stop", true], id);
  }
});

test("a branch that is not that exact sign-off keeps its Yes and Otherwise arms", () => {
  const tree = treeOf({
    steps: [
      {
        id: "pick",
        branch: {
          when: "$input.fast",
          then: [{ id: "a", uses: "task.brief" }],
          else: [{ id: "b", uses: "task.brief" }],
        },
      },
      {
        id: "other",
        branch: {
          when: '$input.gates == "plan"',
          then: [{ id: "a2", uses: "task.brief" }],
          else: [],
        },
      },
    ],
  });
  assertEquals(groupsOfTree(tree).map((group) => group.label), [
    "yes",
    "otherwise",
    "yes",
    "otherwise",
  ]);
});

test("a stop in the middle is a card and is counted; only the last one is the End marker", () => {
  const tree = treeOf({
    steps: [
      { id: "a", uses: "task.brief" },
      { id: "halt", uses: "workflow.stop" },
      { id: "b", uses: "task.brief" },
      { id: "end", uses: "workflow.stop" },
    ],
  });
  const steps = stepsOfTree(tree);
  assertEquals(steps.map((step) => step.end), [
    undefined,
    undefined,
    undefined,
    true,
  ]);
  assertEquals(tree.stepCount, 3);
});

test("no Deliver writer is left as a Custom agent task: each has its own name and line (#429)", () => {
  for (
    const id of [
      "deliver-oneshot",
      "deliver-lean",
      "deliver-full",
      "deliver-prd",
    ]
  ) {
    const writers = stepsOfTree(treeOf(preset(id))).filter((step) =>
      step.uses === "agent.freeform"
    );
    assert(writers.length >= 2, id);
    const names = writers.map((step) => stepName(step, translate));
    for (const step of writers) {
      assert(
        step.name !== undefined && step.description !== undefined,
        `${id}: ${step.id}`,
      );
    }
    assertEquals(new Set(names).size, names.length, `${id}: names repeat`);
  }
});

test("a card's name and line are the step's own, else its action's; a reviewer is a shield", () => {
  const [own, plain, reviewer] = stepsOfTree(treeOf({
    steps: [
      {
        id: "a",
        uses: "agent.freeform",
        name: "Write it",
        description: "Says it.",
      },
      { id: "b", uses: "agent.freeform" },
      { id: "c", uses: "agent.freeform", role: "reviewer" },
    ],
  }));
  assertEquals(stepName(own!, translate), "Write it");
  assertEquals(stepLine(own!, translate), "Says it.");
  assertEquals(
    stepName(plain!, translate),
    "t:library.workflow.action.agentFreeform",
  );
  assertEquals(
    stepLine(plain!, translate),
    "t:library.workflow.actionLine.agentFreeform",
  );
  assertEquals(stepGlyph(plain!), "document");
  assertEquals(stepGlyph(reviewer!), "shield");
});

test("a document with no list of steps stays unreadable, and an unknown node is kept as a step", () => {
  assertEquals(treeOf(undefined).unreadable, true);
  assertEquals(treeOf({ steps: "nope" }).unreadable, true);
  const kept = treeOf({ steps: [{ id: "odd", somethingNew: {} }] });
  assertEquals(kept.stepCount, 1);
  assertEquals(stepsOfTree(kept)[0]!.id, "odd");
});

test("every step a built-in runs has a glyph, so no step shows an empty box (#442)", () => {
  for (const builtIn of WORKFLOW_PRESETS) {
    for (const step of stepsOfTree(treeOf(builtIn.spec as unknown))) {
      assert(stepGlyph(step), `${builtIn.id} ${step.uses}`);
    }
  }
});
