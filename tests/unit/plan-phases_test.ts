import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { implementPrompt } from "../../apps/worker/src/implement-prompt.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  documentPhases,
  withDocumentReadings,
} from "../../packages/contracts/src/artifact-kinds.ts";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { pinWorkflowRuntime } from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import { UNBUILT_PHASE_STOP_SENTENCE } from "../../packages/contracts/src/review-evidence.ts";
import {
  nextPlanStep,
  planRuntimeFromSnapshot,
  PlanStateError,
  type PlanStepRow,
  recordsFromRows,
} from "../../apps/server/src/modules/workflow-adapter/plan-state.ts";

const encoder = new TextEncoder();
const titles = (text: string) =>
  documentPhases(text)?.map((phase) => phase.title);

test("a plan lists its phases by numbered headings, ignoring headings inside code (#429)", () => {
  assertEquals(
    documentPhases(
      "# Plan\n\n## Phase 1: Retry uploads\n\n```md\n## Phase 9: not a phase\n```\n\n## Phase 2: Show retries ##\n",
    ),
    [
      { number: 1, total: 2, title: "Retry uploads" },
      { number: 2, total: 2, title: "Show retries" },
    ],
  );
  assertEquals(titles("## Phase 1: Only"), ["Only"]);
});

test("a title keeps a # that is part of its last word; only a spaced run of # closes the heading (#429)", () => {
  assertEquals(titles("## Phase 1: Port the parser to C#"), [
    "Port the parser to C#",
  ]);
  assertEquals(titles("## Phase 1: Move to F# ##"), ["Move to F#"]);
});

test("a fence line with an info string does not close a code block, so a phase inside it stays out (#429)", () => {
  const text = [
    "## Phase 1: Real",
    "```md",
    "```ts",
    "## Phase 2: Inside the example",
    "```",
    "## Phase 2: After the example",
  ].join("\n");
  assertEquals(titles(text), ["Real", "After the example"]);
});

test("a plan with no, gapped or too many numbered phases lists none (#429)", () => {
  const thirteen = Array.from(
    { length: 13 },
    (_, at) => `## Phase ${at + 1}: Step`,
  ).join("\n");
  for (
    const text of [
      "# Plan\n\nDo it all.",
      "## Phase 2: Starts late",
      "## Phase 1: One\n## Phase 3: Gap",
      thirteen,
      `## Phase 1: ${"x".repeat(201)}`,
    ]
  ) assertEquals(documentPhases(text), null, text.slice(0, 40));
});

test("published phases come from the document, never from what the publisher claims (#429)", () => {
  const claimed = {
    source: "test",
    documentPhases: [{ number: 1, total: 1, title: "Claimed" }],
  };
  const content = encoder.encode("## Phase 1: Real");
  assertEquals(
    withDocumentReadings(
      claimed,
      BUILT_IN_ARTIFACT_KINDS.get("bakery-plan"),
      content,
    ),
    {
      source: "test",
      documentPhases: [{ number: 1, total: 1, title: "Real" }],
    },
  );
  assertEquals(withDocumentReadings(claimed, undefined, content), {
    source: "test",
  });
});

async function snapshot() {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-oneshot"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  return await planRuntimeFromSnapshot(JSON.parse(JSON.stringify({
    schemaVersion: 1,
    inputs: {},
    runtime: {
      pin: await pinWorkflowRuntime(result.document),
      document: result.document,
    },
  })));
}

const planRow = (extra: Partial<PlanStepRow>): PlanStepRow => ({
  stepKey: "plan",
  iteration: 0,
  status: "completed",
  output: {
    artifacts: [{ versionId: "v", facts: { phases: ["claimed"] } }],
  },
  ...extra,
});

test("a step's output carries the phases the server read, and drops any the worker sent (#429)", () => {
  const slots = new Map([["plan", "plan"]]);
  const output = (row: PlanStepRow) => {
    const record = recordsFromRows([row], slots).get("plan");
    assert(record?.status === "completed");
    return (record.output as { outputs: { plan: unknown } }).outputs.plan;
  };
  assertEquals(output(planRow({})), { versionId: "v" });
  assertEquals(output(planRow({ documentPhases: ["read"] })), {
    versionId: "v",
    facts: { phaseCount: 1, phases: ["read"] },
  });
});

test("a run whose plan step listed no phases fails instead of skipping the build (#429)", async () => {
  const runtime = await snapshot();
  const error = assertThrows(
    () =>
      nextPlanStep(runtime, {
        inputs: {},
        task: {},
        rows: [planRow({})],
      }),
    PlanStateError,
  );
  assertEquals(error.code, "plan_phases_missing");
});

test("a plan written again after a request for changes that listed no phases fails too (#1985)", async () => {
  const runtime = await snapshot();
  const error = assertThrows(
    () =>
      nextPlanStep(runtime, {
        inputs: {},
        task: {},
        rows: [planRow({ stepKey: "plan_signoff.revise@1.rewrite" })],
      }),
    PlanStateError,
  );
  assertEquals(error.code, "plan_phases_missing");
});

test("a small-change run offers Deliver: outlined change before the build when its plan has more than one phase (#429, #2001)", async () => {
  const runtime = await snapshot();
  const next = (count: number) =>
    JSON.stringify(nextPlanStep(runtime, {
      inputs: { gates: "none", repositoryId: crypto.randomUUID(), brief: {} },
      task: {},
      run: { decisions: { versionId: "decisions" } },
      rows: [
        planRow({
          stepKey: "brief",
          output: { artifact: { versionId: "brief" } },
        }),
        planRow({
          documentPhases: Array.from({ length: count }, (_, at) => ({
            number: at + 1,
            total: count,
            title: `Step ${at + 1}`,
          })),
        }),
      ],
    }));
  assert(next(2).includes('"key":"plan_size.offer_outlined_change"'), next(2));
  assert(next(2).includes('"action":"human.approval"'), next(2));
  assert(next(2).includes("(deliver-lean)"), next(2));
  assert(!next(2).includes('"action":"workflow.stop"'), next(2));
  assert(next(1).includes('"key":"phases@1.build_the_phase"'), next(1));
  assert(!next(1).includes("offer_outlined_change"), next(1));
});

test("a run whose build step failed stops before verification and never completes (#429)", async () => {
  const runtime = await snapshot();
  const next = JSON.stringify(nextPlanStep(runtime, {
    inputs: { gates: "none", repositoryId: crypto.randomUUID(), brief: {} },
    task: {},
    run: { decisions: { versionId: "decisions" } },
    delivery: { headSha: "a".repeat(40) },
    rows: [
      planRow({
        stepKey: "brief",
        output: { artifact: { versionId: "brief" } },
      }),
      planRow({ documentPhases: [{ number: 1, total: 1, title: "Step 1" }] }),
      planRow({
        stepKey: "phases@1.build_the_phase",
        status: "failed",
        output: null,
      }),
    ],
  }));
  assert(next.includes('"key":"build_result.stop_on_a_failed_phase"'), next);
  assert(next.includes('"action":"workflow.stop"'), next);
  assert(next.includes(UNBUILT_PHASE_STOP_SENTENCE), next);
});

test("the coding prompt names the one phase to build (#429)", () => {
  const middle = implementPrompt("artifact-1", {
    phase: { number: 2, total: 3, title: "Show retries" },
    instructions: "Keep it small.",
  });
  assert(
    middle.includes('Build only phase 2 of 3 of that plan: "Show retries".'),
  );
  assert(
    middle.includes("Earlier phases are already committed on this branch."),
  );
  assert(middle.includes("Leave later phases for later steps."));
  assert(middle.endsWith("Task instructions:\nKeep it small."));
  const only = implementPrompt("artifact-1", {
    phase: { number: 1, total: 1, title: "All of it" },
  });
  assert(!only.includes("Earlier phases") && !only.includes("later phases"));
  assert(!implementPrompt("artifact-1", {}).includes("Build only phase"));
});

test("the coding prompt says whether the agent has a shell", () => {
  const input = { instructions: "Run the tests and open a PR." };
  const withShell = implementPrompt("artifact-1", input);
  const explicitShell = implementPrompt("artifact-1", input, { shell: true });
  const noShell = implementPrompt("artifact-1", input, { shell: false });
  assertEquals(explicitShell, withShell);
  assert(!withShell.includes("cannot run commands"));
  assert(noShell.includes("You have file tools only and cannot run commands."));
  assert(noShell.includes("sends any failures back to you"));
  assert(noShell.includes("opens the pull request"));
  assert(noShell.includes("handled by Bakery."));
  assert(noShell.endsWith("Task instructions:\nRun the tests and open a PR."));
});
