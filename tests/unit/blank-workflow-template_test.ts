import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { BLANK_WORKFLOW_DEFINITION } from "../../packages/contracts/src/blank-workflow-template.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";

test("the blank workflow compiles as a valid draft with one agent step", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    BLANK_WORKFLOW_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(BLANK_WORKFLOW_DEFINITION.steps.map((step) => step.id), [
    "work",
  ]);
  assertEquals(BLANK_WORKFLOW_DEFINITION.steps[0]?.uses, "harness.implement");
});

test("a workflow with no steps is rejected, so the blank one needs its step", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    { ...BLANK_WORKFLOW_DEFINITION, steps: [] },
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assertEquals(result.ok, false);
});
