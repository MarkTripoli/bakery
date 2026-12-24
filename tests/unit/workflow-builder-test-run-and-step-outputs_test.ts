import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { noop, type Step, workflow } from "../helpers/workflow-interpreter.ts";
import {
  compileWorkflowDocument,
  declaredStepOutputs,
  literalMatches,
  sampleStepOutput,
  stepIdOfKey,
  stepOutputFields,
  type WorkflowSemanticDocument,
} from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  MAX_TEST_RUN_STEPS,
  testRunCompiledWorkflow,
  WorkflowTestRunOutcome,
  WorkflowTestRunOutputSource,
} from "../../apps/server/src/modules/workflows/test-run.ts";

const catalog = defaultWorkflowCompilerCatalog();
const PERSON = "00000000-0000-4000-8000-0000000000c1";
const APPROVAL = "00000000-0000-4000-8000-0000000000c2";

const ask: Step = {
  id: "ask",
  uses: "human.approval",
  with: { prompt: "Ship it?" },
};

const decide: Step = {
  id: "decide",
  branch: {
    when: '$step.ask.decision == "approve"',
    then: [noop("ship")],
    else: [noop("hold")],
  },
};

const pause: Step = { id: "pause", wait: { duration: "1m" } };

async function compile(
  steps: Step[],
  inputs: Record<string, unknown> = {},
): Promise<WorkflowSemanticDocument> {
  const result = await compileWorkflowDocument(workflow(steps, inputs), {
    catalog,
  });
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result.document;
}

function declared(document: WorkflowSemanticDocument, stepId: string) {
  const found = declaredStepOutputs(document, catalog).find((entry) =>
    entry.stepId === stepId
  );
  assert(found, `${stepId} declares an output`);
  return found;
}

function fieldAt(
  document: WorkflowSemanticDocument,
  stepId: string,
  path: string[],
) {
  const found = stepOutputFields(declared(document, stepId).type).find(
    (field) => field.path.join(".") === path.join("."),
  );
  assert(found, `${stepId} declares ${path.join(".")}`);
  return found;
}

const rejected = {
  decision: "reject",
  decidedBy: PERSON,
  decidedAt: "2026-12-22T09:00:00Z",
  approvalId: APPROVAL,
};

test("an approval step declares its decision as an enumerated string a later step can name", async () => {
  const document = await compile([ask, decide]);
  const fields = stepOutputFields(declared(document, "ask").type);
  assertEquals(fields[0]?.path, []);
  assertEquals(fields[0]?.type, "object");
  assertEquals(fieldAt(document, "ask", ["decision"]), {
    path: ["decision"],
    type: "string",
    itemType: null,
    required: true,
    nullable: false,
    allowedValues: ["approve", "request_changes", "reject"],
    sensitive: false,
  });
  assertEquals(fieldAt(document, "ask", ["note"]).required, false);
  assertEquals(fieldAt(document, "ask", ["approvalId"]).type, "string");
});

test("a wait step declares the outcome it ends with", async () => {
  const document = await compile([pause]);
  assertEquals(declared(document, "pause").node.kind, "wait");
  assertEquals(fieldAt(document, "pause", ["outcome"]).allowedValues, [
    "elapsed",
  ]);
});

test("steps inside a branch are declared under their qualified ids, in authored order", async () => {
  const document = await compile([ask, decide, noop("after")]);
  assertEquals(
    declaredStepOutputs(document, catalog).map((entry) => entry.stepId),
    ["ask", "decide.ship", "decide.hold", "after"],
  );
});

test("a placeholder built from a declared shape satisfies that shape", async () => {
  const document = await compile([ask, pause]);
  for (const stepId of ["ask", "pause"]) {
    const type = declared(document, stepId).type;
    assert(type, `${stepId} has a resolved type`);
    assert(literalMatches(sampleStepOutput(type), type), stepId);
  }
});

test("an output the catalog cannot type is one opaque field a builder cannot open", () => {
  assertEquals(stepOutputFields(undefined), [{
    path: [],
    type: "json",
    itemType: null,
    required: true,
    nullable: false,
    allowedValues: null,
    sensitive: false,
  }]);
});

test("a run key names the step it belongs to without its iterations", () => {
  assertEquals(stepIdOfKey("loop@2.review@1.check"), "loop.review.check");
  assertEquals(stepIdOfKey("ask"), "ask");
});

test("a test run walks every step on generated output and finishes", async () => {
  const document = await compile([ask, decide, noop("after")]);
  const run = testRunCompiledWorkflow(document, catalog, {});
  assertEquals(run.outcome, WorkflowTestRunOutcome.Finished);
  assertEquals(run.steps.map((step) => step.key), [
    "ask",
    "decide.ship",
    "after",
  ]);
  const first = run.steps[0];
  assert(first);
  assertEquals(first.uses, "human.approval");
  assertEquals(
    (first.input as Record<string, unknown>).prompt,
    "Ship it?",
  );
  assertEquals(first.outputSource, WorkflowTestRunOutputSource.Generated);
  assertEquals(
    (first.output as Record<string, unknown>).decision,
    "approve",
  );
  assertEquals(run.stoppedAt, null);
  assertEquals(run.engineError, null);
  assertEquals(run.sampleErrors, []);
  assertEquals(
    run.declaredOutputs.map((entry) => entry.stepId),
    ["ask", "decide.ship", "decide.hold", "after"],
  );
});

test("a sample output steers the run down the branch it selects", async () => {
  const document = await compile([ask, decide, noop("after")]);
  const run = testRunCompiledWorkflow(document, catalog, {
    stepOutputs: [{ stepKey: "ask", output: rejected }],
  });
  assertEquals(run.outcome, WorkflowTestRunOutcome.Finished);
  assertEquals(run.steps.map((step) => step.key), [
    "ask",
    "decide.hold",
    "after",
  ]);
  assertEquals(run.steps[0]?.output, rejected);
  assertEquals(run.steps[0]?.outputSource, WorkflowTestRunOutputSource.Sample);
});

test("a sample output that does not match the declared shape runs nothing", async () => {
  const document = await compile([ask, decide]);
  const run = testRunCompiledWorkflow(document, catalog, {
    stepOutputs: [{
      stepKey: "ask",
      output: { ...rejected, decision: "maybe" },
    }],
  });
  assertEquals(run.outcome, WorkflowTestRunOutcome.Invalid);
  assertEquals(run.steps, []);
  assertEquals(
    run.sampleErrors.map(({ path, code }) => ({ path, code })),
    [{ path: "/stepOutputs/0/output", code: "test_run_step_output_mismatch" }],
  );
  assertEquals(run.declaredOutputs.length, 3);
});

test("a sample for a step the draft does not have, or a second one for a step, is refused at its key", async () => {
  const document = await compile([ask]);
  const run = testRunCompiledWorkflow(document, catalog, {
    stepOutputs: [
      { stepKey: "nobody", output: {} },
      { stepKey: "ask", output: rejected },
      { stepKey: "ask", output: rejected },
    ],
  });
  assertEquals(run.outcome, WorkflowTestRunOutcome.Invalid);
  assertEquals(
    run.sampleErrors.map(({ path, code }) => ({ path, code })),
    [
      { path: "/stepOutputs/0/stepKey", code: "test_run_step_unknown" },
      {
        path: "/stepOutputs/2/stepKey",
        code: "test_run_step_output_duplicate",
      },
    ],
  );
});

const titled = {
  title: { type: "string", required: true },
};

const byTitle: Step = {
  id: "route",
  branch: {
    when: '$input.title == "go"',
    then: [noop("yes")],
    else: [noop("no")],
  },
};

test("sample inputs are read like real run inputs, and a missing one gets a placeholder", async () => {
  const document = await compile([byTitle], titled);
  const supplied = testRunCompiledWorkflow(document, catalog, {
    inputs: { title: "go" },
  });
  assertEquals(supplied.steps.map((step) => step.key), ["route.yes"]);
  const placeholder = testRunCompiledWorkflow(document, catalog, {});
  assertEquals(placeholder.outcome, WorkflowTestRunOutcome.Finished);
  assertEquals(placeholder.steps.map((step) => step.key), ["route.no"]);
});

test("a sample input of the wrong type, or one the draft does not declare, runs nothing", async () => {
  const document = await compile([byTitle], titled);
  const run = testRunCompiledWorkflow(document, catalog, {
    inputs: { title: 5, extra: "x" },
  });
  assertEquals(run.outcome, WorkflowTestRunOutcome.Invalid);
  assertEquals(
    run.sampleErrors.map(({ path, code }) => ({ path, code })),
    [
      { path: "/inputs/title", code: "test_run_input_mismatch" },
      { path: "/inputs", code: "test_run_input_unknown" },
    ],
  );
  const notObject = testRunCompiledWorkflow(document, catalog, {
    inputs: ["go"],
  });
  assertEquals(
    notObject.sampleErrors.map(({ code }) => code),
    ["test_run_inputs_not_object"],
  );
});

test("a wait completes on its declared outcome so the steps after it run", async () => {
  const document = await compile([pause, noop("after")]);
  const run = testRunCompiledWorkflow(document, catalog, {});
  assertEquals(run.outcome, WorkflowTestRunOutcome.Finished);
  assertEquals(run.steps[0]?.kind, "wait");
  assertEquals(run.steps[0]?.uses, null);
  assertEquals(run.steps[0]?.input, null);
  assertEquals(run.steps[0]?.output, { outcome: "elapsed" });
  assertEquals(run.steps.map((step) => step.key), ["pause", "after"]);
});

type SemanticNode = WorkflowSemanticDocument["steps"][number];

async function compiledNoops(): Promise<{
  document: WorkflowSemanticDocument;
  first: SemanticNode;
  work: SemanticNode;
}> {
  const document = await compile([noop("first"), noop("work")]);
  const [first, work] = document.steps;
  assert(first && work, "both noops compiled");
  return { document, first, work };
}

function withSteps(
  document: WorkflowSemanticDocument,
  steps: SemanticNode[],
): WorkflowSemanticDocument {
  return { ...document, steps };
}

function endlessRepeat(
  id: string,
  steps: SemanticNode[],
  bounds: { max: number; allow?: number },
): SemanticNode {
  return {
    kind: "repeat",
    id,
    needs: [],
    ...bounds,
    seed: {
      form: "mapping",
      currentCandidate: { kind: "literal", value: {} },
    },
    until: { kind: "literal", value: false },
    steps,
    currentCandidate: { kind: "literal", value: {} },
  };
}

test("a loop given more items than its max halts the test run at the loop as failed", async () => {
  const { document, work } = await compiledNoops();
  const run = testRunCompiledWorkflow(
    withSteps(document, [{
      kind: "forEach",
      id: "cases",
      needs: [],
      items: { kind: "literal", value: ["a", "b", "c"] },
      max: 2,
      as: "case",
      steps: [work],
    }]),
    catalog,
    {},
  );
  assertEquals(run.outcome, WorkflowTestRunOutcome.Failed);
  assertEquals(run.stoppedAt, "cases");
  assertEquals(run.steps, []);
  assertEquals(run.engineError, null);
});

test("a repeat that reaches its allowed tries pauses the test run at the repeat", async () => {
  const { document, work } = await compiledNoops();
  const run = testRunCompiledWorkflow(
    withSteps(document, [endlessRepeat("fix", [work], { max: 3, allow: 1 })]),
    catalog,
    {},
  );
  assertEquals(run.outcome, WorkflowTestRunOutcome.Paused);
  assertEquals(run.stoppedAt, "fix");
  assertEquals(run.steps.map((step) => step.key), ["fix@1.work"]);
  assertEquals(run.engineError, null);
});

test("a walk longer than the test-run step cap stops at the cap", async () => {
  const { document, work } = await compiledNoops();
  const nested = ["d", "c", "b", "a"].reduce<SemanticNode>(
    (inner, id) => endlessRepeat(id, [inner], { max: 8 }),
    work,
  );
  const run = testRunCompiledWorkflow(
    withSteps(document, [nested]),
    catalog,
    {},
  );
  assertEquals(run.outcome, WorkflowTestRunOutcome.StepLimitReached);
  assertEquals(run.steps.length, MAX_TEST_RUN_STEPS);
  assertEquals(
    new Set(run.steps.map((step) => step.key)).size,
    MAX_TEST_RUN_STEPS,
  );
  assert(run.steps.every((step) => step.stepId === "a.b.c.d.work"));
  assertEquals(run.stoppedAt, null);
  assertEquals(run.engineError, null);
});

test("an engine refusal ends the test run as engine_error and keeps the steps walked before it", async () => {
  const { document, first, work } = await compiledNoops();
  const run = testRunCompiledWorkflow(
    withSteps(document, [first, {
      ...work,
      if: { kind: "literal", value: 1 },
    }]),
    catalog,
    {},
  );
  assertEquals(run.outcome, WorkflowTestRunOutcome.EngineError);
  assertEquals(run.steps.map((step) => step.key), ["first"]);
  assertEquals(run.stoppedAt, null);
  assertEquals(run.engineError?.code, "condition_not_boolean");
  assertEquals(run.engineError?.path, "");
  assertEquals(run.sampleErrors, []);
});
