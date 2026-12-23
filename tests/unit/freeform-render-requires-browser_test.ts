import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  FREEFORM_DESIGN_TOOLS,
  FREEFORM_STEP_TOOLS,
  FreeformStepToolsSchema,
} from "../../packages/contracts/src/freeform-tools.ts";

async function requiresOf(allowedTools: readonly string[]) {
  const compiled = await compileWorkflowDocumentDetailed({
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "design",
    steps: [{
      id: "design",
      uses: "agent.freeform",
      with: {
        prompt: "Design the settings page.",
        maxTurns: 20,
        timeout: "30m",
        maxCostUsd: 5,
        allowedTools: [...allowedTools],
      },
    }],
  }, { catalog: defaultWorkflowCompilerCatalog() });
  assert(compiled.result.ok, JSON.stringify(compiled.result));
  const [step] = compiled.result.document.steps as readonly {
    requires?: readonly string[];
  }[];
  return step?.requires ?? [];
}

test("a freeform step that renders mocks is routed only to machines with a browser", async () => {
  assertEquals(
    await requiresOf(["Read", "Write", "RenderMock"]),
    ["browser", "model"],
  );
});

test("a freeform step that only writes files or only reads needs no browser", async () => {
  assertEquals(await requiresOf(["Read", "Write", "Edit"]), ["model"]);
  assertEquals(await requiresOf(["Read", "Glob", "Grep"]), ["model"]);
  assertEquals(await requiresOf(["Read", "WebSearch", "WebFetch"]), ["model"]);
});

test("the step tool schema names every design and web tool and nothing else", () => {
  assertEquals([...FREEFORM_DESIGN_TOOLS], [
    "Read",
    "Glob",
    "Grep",
    "Write",
    "Edit",
    "RenderMock",
  ]);
  assertEquals([...FREEFORM_STEP_TOOLS], [
    "Read",
    "Glob",
    "Grep",
    "WebSearch",
    "WebFetch",
    "Write",
    "Edit",
    "RenderMock",
  ]);
  assert(FreeformStepToolsSchema.safeParse(["Read", "RenderMock"]).success);
  assert(FreeformStepToolsSchema.safeParse(["WebSearch", "WebFetch"]).success);
  assert(!FreeformStepToolsSchema.safeParse(["Bash"]).success);
  assert((FreeformStepToolsSchema.description ?? "").includes("out/"));
});
