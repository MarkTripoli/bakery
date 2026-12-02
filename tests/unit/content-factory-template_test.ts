import { assert, assertEquals } from "@std/assert";
import { CONTENT_FACTORY_DEFINITION } from "../../packages/contracts/src/content-factory-template.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { workflowActionBinding } from "../../packages/persistence/src/action-admission.ts";
import { FIXED_CODING_DEFINITION } from "../../packages/contracts/src/workflow-presets.ts";
import { deriveRunWorkspaceRequirement } from "../../apps/server/src/modules/work/run-steps.ts";

const compile = async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    CONTENT_FACTORY_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result;
};

const actionsOf = (): string[] =>
  (CONTENT_FACTORY_DEFINITION.steps as readonly { uses: string }[]).map((
    step,
  ) => step.uses);

Deno.test("the content factory compiles in the published grammar (#442)", async () => {
  const compiled = await compile();
  assertEquals(typeof compiled.digest, "string");
});

Deno.test("the content factory needs no repository, unlike fixed-coding (#442, O23)", () => {
  assertEquals(
    deriveRunWorkspaceRequirement(CONTENT_FACTORY_DEFINITION).required,
    false,
  );
  assertEquals(
    deriveRunWorkspaceRequirement(FIXED_CODING_DEFINITION).required,
    true,
  );
});

Deno.test("the content factory uses only actions a run can admit (#442)", () => {
  assertEquals(actionsOf(), [
    "agent.freeform",
    "agent.freeform",
    "human.approval",
    "artifact.publish",
  ]);
  for (const action of new Set(actionsOf())) {
    workflowActionBinding(action);
  }
});
