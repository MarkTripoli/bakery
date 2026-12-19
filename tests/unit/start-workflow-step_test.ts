import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  definitionOf,
  editorReducer,
  editorStateOf,
  type EditorStep,
} from "../../apps/web/src/pages/library/editor-state.ts";
import {
  NEW_START_WORKFLOW,
  sameStartWorkflow,
  START_WORKFLOW_ACTION,
  startWorkflowInput,
  startWorkflowOfNode,
  startWorkflowProblems,
  typedInputValue,
  withInputValue,
  withWorkflow,
} from "../../apps/web/src/pages/library/start-workflow-step.ts";

const TARGET = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

const step = (startWorkflow = NEW_START_WORKFLOW): EditorStep => ({
  id: "follow_up",
  uses: START_WORKFLOW_ACTION,
  agentVersionId: null,
  skills: [],
  startWorkflow,
});

test("a new step reads as empty and writes no workflow", () => {
  assertEquals(startWorkflowOfNode(undefined), NEW_START_WORKFLOW);
  assertEquals(startWorkflowInput(NEW_START_WORKFLOW), {});
});

test("a node round trips: the workflow and its inputs come back unchanged", () => {
  const node = {
    id: "follow_up",
    uses: START_WORKFLOW_ACTION,
    with: { workflow: TARGET, with: { topic: "launch", count: 3, loud: true } },
  };
  const fields = startWorkflowOfNode(node);
  assertEquals(fields, {
    workflow: TARGET,
    inputs: { topic: "launch", count: 3, loud: true },
  });
  assertEquals(startWorkflowInput(fields!), node.with);
});

test("a value that starts with a dollar sign is written as a literal and read back", () => {
  const fields = withInputValue(
    withWorkflow(NEW_START_WORKFLOW, TARGET),
    "note",
    "$100 budget",
  );
  const written = startWorkflowInput(fields);
  assertEquals(written, {
    workflow: TARGET,
    with: { note: { $literal: "$100 budget" } },
  });
  assertEquals(startWorkflowOfNode({ with: written }), fields);
});

test("a node the editor cannot show is left to code", () => {
  assertEquals(
    startWorkflowOfNode({ with: { workflow: TARGET, wait: true } }),
    null,
  );
  assertEquals(startWorkflowOfNode({ with: { workflow: "not-an-id" } }), null);
  assertEquals(startWorkflowOfNode({ with: { workflow: 7 } }), null);
  assertEquals(
    startWorkflowOfNode({
      with: { workflow: TARGET, with: { topic: "$step.a.output" } },
    }),
    null,
  );
  assertEquals(
    startWorkflowOfNode({ with: { workflow: TARGET, with: { topic: [1] } } }),
    null,
  );
  assertEquals(startWorkflowOfNode({ with: "text" }), null);
});

test("choosing another workflow drops the inputs of the first", () => {
  const first = withInputValue(
    withWorkflow(NEW_START_WORKFLOW, TARGET),
    "topic",
    "launch",
  );
  assertEquals(withWorkflow(first, TARGET), first);
  assertEquals(withWorkflow(first, OTHER), { workflow: OTHER, inputs: {} });
  assertEquals(withInputValue(first, "topic", undefined).inputs, {});
});

test("typed text becomes the value the input's type asks for", () => {
  assertEquals(typedInputValue("4", "integer"), 4);
  assertEquals(typedInputValue("4x", "integer"), "4x");
  assertEquals(typedInputValue("true", "boolean"), true);
  assertEquals(typedInputValue("true", "string"), "true");
});

test("no workflow chosen is a problem, and so is a required input left empty", () => {
  assertEquals(startWorkflowProblems(NEW_START_WORKFLOW, null), [
    { field: "workflow", kind: "workflow", name: "" },
  ]);
  const declared = [
    { name: "topic", type: "string", required: true },
    { name: "count", type: "integer", required: false },
  ];
  const chosen = withWorkflow(NEW_START_WORKFLOW, TARGET);
  assertEquals(startWorkflowProblems(chosen, declared), [
    { field: "input", kind: "input", name: "topic" },
  ]);
  assertEquals(
    startWorkflowProblems(withInputValue(chosen, "topic", "  "), declared),
    [{ field: "input", kind: "input", name: "topic" }],
  );
  assertEquals(
    startWorkflowProblems(withInputValue(chosen, "topic", "launch"), declared),
    [],
  );
  assertEquals(startWorkflowProblems(chosen, null), []);
});

test("editing the step saves it into the definition and an untouched step is kept as authored", () => {
  const authored = {
    id: "follow_up",
    uses: START_WORKFLOW_ACTION,
    retry: { maxAttempts: 1 },
    with: { workflow: TARGET, with: { topic: "launch" } },
  };
  const spec = { steps: [authored] };
  const held = startWorkflowOfNode(authored)!;
  assertEquals(definitionOf(spec, [step(held)]).steps, [authored]);

  const state = editorReducer(
    editorStateOf([step(held)]),
    {
      kind: "startWorkflow",
      id: "follow_up",
      startWorkflow: withInputValue(held, "topic", "retro"),
    },
  );
  assertEquals(state.past.length, 1);
  assertEquals(definitionOf(spec, state.steps).steps, [{
    id: "follow_up",
    uses: START_WORKFLOW_ACTION,
    retry: { maxAttempts: 1 },
    with: { workflow: TARGET, with: { topic: "retro" } },
  }]);
});

test("an edit that changes nothing leaves no undo step", () => {
  const held = withWorkflow(NEW_START_WORKFLOW, TARGET);
  const state = editorStateOf([step(held)]);
  assertEquals(
    editorReducer(state, {
      kind: "startWorkflow",
      id: "follow_up",
      startWorkflow: { ...held },
    }),
    state,
  );
  assertEquals(sameStartWorkflow(held, { ...held }), true);
});

test("a new step saved with a workflow is read back from the definition", () => {
  const chosen = withInputValue(
    withWorkflow(NEW_START_WORKFLOW, TARGET),
    "topic",
    "launch",
  );
  const saved = definitionOf({ steps: [] }, [step(chosen)]);
  const nodes = saved.steps as readonly Record<string, unknown>[];
  assertEquals(nodes[0].uses, START_WORKFLOW_ACTION);
  assertEquals(startWorkflowOfNode(nodes[0]), chosen);
});
