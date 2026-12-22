import { test } from "node:test";
import { assertEquals, assertStrictEquals } from "../helpers/assert.ts";
import {
  definitionOf,
  editorReducer,
  editorStateOf,
} from "../../apps/web/src/pages/library/editor-state.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { parseFreeformTimeout } from "../../apps/worker/src/harness-freeform.ts";
import { CLAUDE_FREEFORM_TOOLS } from "../../apps/worker/src/claude-harness.ts";
import { CODEX_FREEFORM_TOOLS } from "../../apps/worker/src/codex-harness.ts";
import { PI_FREEFORM_TOOL_NAMES } from "../../apps/worker/src/pi-harness.ts";
import {
  harnessesWithout,
  NEW_TASK,
  TASK_HARNESS_TOOLS,
  TASK_MINUTES,
  TASK_TOOLS,
  taskInput,
  taskOfNode,
  taskProblems,
} from "../../apps/web/src/pages/library/task-step.ts";

const filled = { ...NEW_TASK, prompt: "Summarise the plan for $5." };

test("what the panel writes reads back, compiles and is bounded for a worker", async () => {
  for (const minutes of TASK_MINUTES) {
    const fields = { ...filled, minutes };
    const input = taskInput(fields);
    assertEquals(taskOfNode({ with: input }), fields);
    assertEquals(parseFreeformTimeout(input.timeout), minutes * 60_000);
    const compiled = await compileWorkflowDocumentDetailed({
      apiVersion: "bakery.dev/v1",
      kind: "workflow",
      name: "task",
      steps: [{ id: "task", uses: "agent.freeform", with: input }],
    }, { catalog: defaultWorkflowCompilerCatalog() });
    assertEquals(compiled.result.ok, true, String(minutes));
  }
});

test("the tools offered are the ones a worker offers", () => {
  assertEquals([...TASK_TOOLS], [...CLAUDE_FREEFORM_TOOLS]);
});

test("a step can be given web search and fetch, and a new step starts without them", () => {
  assertEquals([...NEW_TASK.tools], ["Read", "Glob", "Grep"]);
  const fields = { ...filled, tools: ["Read", "WebSearch", "WebFetch"] };
  const input = taskInput(fields);
  assertEquals(input.allowedTools, ["Read", "WebSearch", "WebFetch"]);
  assertEquals(taskOfNode({ with: input }), fields);
});

test("each harness is credited with exactly the tools its worker runs", () => {
  assertEquals([...TASK_HARNESS_TOOLS.claude], [...CLAUDE_FREEFORM_TOOLS]);
  assertEquals([...TASK_HARNESS_TOOLS.codex], [...CODEX_FREEFORM_TOOLS]);
  assertEquals([...TASK_HARNESS_TOOLS.pi], Object.keys(PI_FREEFORM_TOOL_NAMES));
});

test("the web tools name Codex and Pi as harnesses that cannot run them, and read tools name none", () => {
  for (const tool of ["WebSearch", "WebFetch"]) {
    assertEquals([...harnessesWithout(tool)], ["codex", "pi"]);
  }
  for (const tool of ["Read", "Glob", "Grep"]) {
    assertEquals([...harnessesWithout(tool)], []);
  }
  assertEquals(
    TASK_TOOLS.filter((tool) => harnessesWithout(tool).length === 0),
    [...NEW_TASK.tools],
  );
});

test("missing instructions and out of range limits are problems", () => {
  assertEquals(taskProblems(filled), []);
  assertEquals(
    taskProblems({ ...NEW_TASK, turns: "51", cost: "101" }).map((one) =>
      one.field
    ),
    ["prompt", "cost", "turns"],
  );
  assertEquals(taskProblems({ ...filled, cost: "0.125" }), []);
});

test("a limit or tool list the step does not set is shown as missing, never filled in", () => {
  for (const node of [{}, { with: { prompt: "Summarise." } }]) {
    const fields = taskOfNode(node)!;
    assertEquals([fields.minutes, fields.tools], [null, null]);
    assertEquals(
      taskProblems(fields).map((one) => one.field).filter((field) =>
        field !== "prompt"
      ),
      ["minutes", "cost", "turns", "tools"],
    );
    assertEquals("timeout" in taskInput(fields), false);
    assertEquals("allowedTools" in taskInput(fields), false);
  }
});

test("a task nobody edited keeps its authored node, and an edit saves what the field shows", () => {
  const authored = {
    id: "task",
    uses: "agent.freeform",
    with: { ...taskInput(filled), timeout: "30m" },
  };
  const held = taskOfNode(authored)!;
  const step = {
    id: "task",
    uses: "agent.freeform",
    agentVersionId: null,
    skills: [],
    task: held,
  };
  const spec = { steps: [authored] };
  assertStrictEquals(
    (definitionOf(spec, [step]).steps as unknown[])[0],
    authored,
  );
  const edited = editorReducer(editorStateOf([step]), {
    kind: "task",
    id: "task",
    task: { ...held, turns: "200" },
  });
  const [saved] = definitionOf(spec, edited.steps).steps as {
    with: Record<string, unknown>;
  }[];
  assertEquals(saved.with.maxTurns, 200);
  assertEquals(saved.with.timeout, "PT30M");
});

test("input the panel cannot show is left to code", () => {
  for (
    const extra of [
      { allowedTools: ["Bash"] },
      { timeout: "soon" },
      { maxTurns: "$input.turns" },
    ]
  ) {
    assertEquals(
      taskOfNode({ with: { ...taskInput(filled), ...extra } }),
      null,
    );
  }
});
