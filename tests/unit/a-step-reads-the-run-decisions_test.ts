import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { compileWorkflowDocument } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  nextStep,
  WorkflowInterpreterError,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import { compiled, noop, stateOf } from "../helpers/workflow-interpreter.ts";

const readingDecisions = (from: string) =>
  noop("read", { inputs: [{ name: "decisions", from }] });

async function diagnose(from: string) {
  const result = await compileWorkflowDocument({
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "reads-the-run-record",
    description: "A step reads what the run recorded.",
    steps: [readingDecisions(from)],
  }, { catalog: defaultWorkflowCompilerCatalog() });
  return result.ok ? [] : result.diagnostics.map(({ code }) => code);
}

test("a step may read the run's decisions and nothing else of the run (#429)", async () => {
  assertEquals(await diagnose("$run.decisions"), []);
  assertEquals(await diagnose("$run.requestedBy"), ["reference_field_unknown"]);
});

test("the decisions the host resolved reach the step that reads them (#429)", async () => {
  const document = await compiled([readingDecisions("$run.decisions")], {});
  const snapshot = { versionId: "00000000-0000-4000-8000-0000000000d1" };
  const next = nextStep(document, {
    ...stateOf({ inputs: {} }),
    run: { decisions: snapshot },
  });
  assert(next.kind === "dispatch" && next.step.kind === "action");
  assertEquals(next.step.inputs, [{ slot: "decisions", value: snapshot }]);
});

test("a step that reads the run's decisions never starts without them (#429)", async () => {
  const document = await compiled([readingDecisions("$run.decisions")], {});
  const error = assertThrows(
    () => nextStep(document, stateOf({ inputs: {} })),
    WorkflowInterpreterError,
  );
  assertEquals(error.code, "run_unresolved");
});
