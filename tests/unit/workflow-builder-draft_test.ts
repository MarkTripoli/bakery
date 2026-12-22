import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  builderBase,
  builderDefinition,
  type BuilderStep,
  builderStepsOf,
  decodeValue,
  encodeValue,
  freeStepId,
  moveStep,
  newBuilderStep,
  pickableStepsBefore,
  reference,
  stepResultsOf,
  tallyOf,
  text,
  withoutStep,
  withValue,
  workflowProblemsOf,
} from "../../apps/web/src/pages/library/builder-draft.ts";
import { sentenceParts } from "../../apps/web/src/pages/library/builder-copy.ts";

const WORKFLOW = { name: "Release train", description: "Ships a release." };

const approve = (id: string, prompt: string): BuilderStep => ({
  id,
  uses: "human.approval",
  values: { prompt: decodeValue(prompt) },
});

test("a new step gets a free id and the fields its action asks for", () => {
  const first = newBuilderStep("human.approval", []);
  assertEquals(first, {
    id: "approve",
    uses: "human.approval",
    values: { prompt: text("") },
  });
  assertEquals(newBuilderStep("human.approval", [first]).id, "approve_2");
  assertEquals(newBuilderStep("wait", []).values, { duration: text("1m") });
  assertEquals(freeStepId("plan", ["plan", "plan_2"]), "plan_3");
});

test("a picked field is written as a step reference and reads back as one", () => {
  const picked = reference("approve", ["decision"]);
  assertEquals(encodeValue(picked), "$step.approve.decision");
  assertEquals(decodeValue("$step.approve.decision"), picked);
  assertEquals(decodeValue("$step.approve"), reference("approve", []));
  assertEquals(decodeValue("Ship $step.approve.decision?"), {
    kind: "text",
    text: "Ship $step.approve.decision?",
  });
});

test("the draft is a workflow document whose steps carry only what was filled in", () => {
  const base = builderBase({ kind: "fixed", steps: [] }, WORKFLOW);
  const steps = [
    approve("approve", "Ship it?"),
    approve("approve_2", "$step.approve.decision"),
    newBuilderStep("agent.freeform", []),
  ];
  assertEquals(builderDefinition(base, steps), {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "release-train",
    description: "Ships a release.",
    inputs: {},
    steps: [
      { id: "approve", uses: "human.approval", with: { prompt: "Ship it?" } },
      {
        id: "approve_2",
        uses: "human.approval",
        with: { prompt: "$step.approve.decision" },
      },
      { id: "agent", uses: "agent.freeform" },
    ],
  });
});

test("a later step that reads an earlier step's field compiles", async () => {
  const definition = builderDefinition(builderBase(undefined, WORKFLOW), [
    approve("approve", "Ship it?"),
    approve("approve_2", "$step.approve.decision"),
  ]);
  const compiled = await compileWorkflowDocumentDetailed(definition, {
    catalog: defaultWorkflowCompilerCatalog(),
  });
  assertEquals(
    compiled.result.ok
      ? []
      : compiled.result.diagnostics.map((one) => one.code),
    [],
  );
});

test("a version written in the builder's terms opens in it, anything else does not", () => {
  assertEquals(builderStepsOf({ steps: [] }), []);
  assertEquals(builderStepsOf(undefined), []);
  assertEquals(
    builderStepsOf({
      steps: [
        { id: "approve", uses: "human.approval", with: { prompt: "Ok?" } },
        { id: "pause", wait: { duration: "5m" } },
        { id: "brief", uses: "task.brief" },
      ],
    }),
    [
      approve("approve", "Ok?"),
      { id: "pause", uses: "wait", values: { duration: text("5m") } },
      { id: "brief", uses: "task.brief", values: {} },
    ],
  );
  for (
    const node of [
      { id: "approve", uses: "human.approval", with: { audience: ["x"] } },
      { id: "approve", uses: "human.approval", needs: ["x"] },
      { id: "fork", branch: { when: "true", then: [], else: [] } },
      { id: "brief", uses: "task.brief", with: { brief: "$input.brief" } },
    ]
  ) {
    assertEquals(builderStepsOf({ steps: [node] }), null, JSON.stringify(node));
  }
});

test("moving and removing steps keep the draft readable", () => {
  const steps = [
    approve("approve", "Ship it?"),
    approve("approve_2", "$step.approve.decision"),
  ];
  assertEquals(
    moveStep(steps, "approve_2", -1).map((step) => step.id),
    ["approve_2", "approve"],
  );
  assertEquals(moveStep(steps, "approve", -1), steps);
  assertEquals(withoutStep(steps, "approve"), [
    { ...steps[1]!, values: { prompt: text("") } },
  ]);
  assertEquals(
    withValue(steps, "approve", "prompt", text("Go?"))[0]?.values.prompt,
    text("Go?"),
  );
});

test("only earlier steps' open fields are offered, by name", () => {
  const steps = [
    approve("approve", "Ship it?"),
    approve("approve_2", ""),
    approve("approve_3", ""),
  ];
  const field = (path: string[], type = "string", sensitive = false) => ({
    path,
    type,
    sensitive,
    allowedValues: null,
  });
  const declared = [
    {
      stepId: "approve",
      fields: [
        field([], "object"),
        field(["decision"]),
        field(["note"]),
        field(["token"], "string", true),
      ],
    },
    { stepId: "approve_2", fields: [field([], "json")] },
    { stepId: "approve_3", fields: [field([], "object"), field(["note"])] },
  ];
  assertEquals(
    pickableStepsBefore(declared, steps, "approve_3").map((one) => ({
      stepId: one.stepId,
      paths: one.fields.map((offered) => offered.path.join(".")),
    })),
    [
      { stepId: "approve", paths: ["decision", "note"] },
      { stepId: "approve_2", paths: [""] },
    ],
  );
  assertEquals(pickableStepsBefore(declared, steps, "approve"), []);
});

test("a test run marks each step passed, failed or not reached", () => {
  const steps = [
    approve("approve", "Ship it?"),
    approve("approve_2", "$step.approve.decision"),
    approve("approve_3", "Done?"),
  ];
  const results = stepResultsOf({
    outcome: "failed",
    validation: { errors: [] },
    steps: [{ stepId: "approve", output: { decision: "approve" } }],
    stoppedAt: "approve_2",
  }, steps);
  assertEquals(results.get("approve"), {
    state: "passed",
    output: { decision: "approve" },
  });
  assertEquals(results.get("approve_2"), {
    state: "failed",
    output: undefined,
    failure: { kind: "outcome", outcome: "failed" },
  });
  assertEquals(results.get("approve_3"), { state: "notReached" });
  assertEquals(tallyOf(results), { passed: 1, failed: 1, notReached: 1 });
});

test("a draft the checks refuse fails at the step the problem names", () => {
  const steps = [approve("approve", ""), approve("approve_2", "Ok?")];
  const run = {
    outcome: "invalid",
    validation: {
      errors: [
        { path: "/steps/0/with/prompt", code: "input_field_missing" },
        { path: "", code: "field_missing" },
      ],
    },
    steps: [],
    stoppedAt: null,
  };
  assertEquals(stepResultsOf(run, steps).get("approve"), {
    state: "failed",
    output: undefined,
    failure: { kind: "problem", code: "input_field_missing" },
  });
  assertEquals(stepResultsOf(run, steps).get("approve_2"), {
    state: "notReached",
  });
  assertEquals(workflowProblemsOf(run, steps), ["field_missing"]);
});

test("a sentence splits into words and the fields shown as chips", () => {
  assertEquals(
    sentenceParts("Ask the workflow's owner: %%prompt%%", ["prompt"]),
    [
      { kind: "words", text: "Ask the workflow's owner: " },
      { kind: "field", name: "prompt" },
    ],
  );
  assertEquals(sentenceParts("Wait", []), [{ kind: "words", text: "Wait" }]);
});
