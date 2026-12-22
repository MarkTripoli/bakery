import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { sitesTakingChosenAgent } from "../../apps/server/src/modules/work/default-agents.ts";
import { workflow } from "../helpers/workflow-interpreter.ts";

const FABLE_AGENT_VERSION = "00000000-0000-4000-8000-0000000000f1";
const SONNET_AGENT_VERSION = "00000000-0000-4000-8000-0000000000e1";
const INPUTS = { repo: { type: "uuid", required: true } };

const implement = (id: string, extra: object = {}) => ({
  id,
  uses: "harness.implement",
  with: { repositoryId: "$input.repo", planArtifact: "p" },
  ...extra,
});

async function sitesFor(
  steps: object[],
  extra: { agents?: Record<string, string> } = {},
) {
  const { result, actionSites } = await compileWorkflowDocumentDetailed(
    { ...workflow(steps as never, INPUTS), ...extra },
    {},
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return sitesTakingChosenAgent(result.document, actionSites);
}

test("a step that names an agent keeps it when the run chooses another", async () => {
  const taking = await sitesFor([
    implement("design", { agentVersionId: FABLE_AGENT_VERSION }),
    implement("build", { needs: ["design"] }),
  ]);
  assertEquals(taking, ["build"]);
});

test("a step the workflow binds to an agent keeps it when the run chooses another", async () => {
  const taking = await sitesFor(
    [implement("build")],
    { agents: { "harness.implement": SONNET_AGENT_VERSION } },
  );
  assertEquals(taking, []);
});

test("steps that name no agent all take the run's chosen agent", async () => {
  const taking = await sitesFor([
    implement("design"),
    implement("build", { needs: ["design"] }),
  ]);
  assertEquals(taking, ["design", "build"]);
});
