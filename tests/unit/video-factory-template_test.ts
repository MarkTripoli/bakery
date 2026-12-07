import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  VIDEO_FACTORY_DEFINITION,
  VIDEO_FACTORY_MAX_RECUTS,
  VIDEO_FACTORY_MAX_SCENES,
  VIDEO_FACTORY_STAGES,
  VIDEO_FACTORY_STEP_STAGES,
  VIDEO_FACTORY_TOOL_CAPS_USD,
} from "../../packages/contracts/src/video-factory-template.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { workflowWorstCase } from "../../packages/contracts/src/workflow-compiler/passes/bounds.ts";
import { workflowPresetById } from "../../packages/contracts/src/workflow-presets.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import { deriveRunWorkspaceRequirement } from "../../apps/server/src/modules/work/run-steps.ts";
import { toolCostCeilingMicroUsd } from "../../apps/server/src/modules/work/tool-cost-ceiling.ts";

type Step = Readonly<{
  id: string;
  name?: string;
  description?: string;
  uses?: string;
  limits?: { maxCostUsd?: number };
  forEach?: { steps: readonly Step[] };
  repeat?: { steps: readonly Step[] };
}>;

const stepsOf = (steps: readonly Step[]): Step[] =>
  steps.flatMap((step) => [
    step,
    ...stepsOf(step.forEach?.steps ?? step.repeat?.steps ?? []),
  ]);

const allSteps = stepsOf(VIDEO_FACTORY_DEFINITION.steps as readonly Step[]);

test("the video factory preset's digest is the digest of its definition (#442)", async () => {
  const preset = workflowPresetById("video-factory");
  assert(preset);
  assertEquals(
    preset.digest,
    await sha256Hex(canonicalJson(VIDEO_FACTORY_DEFINITION)),
  );
});

test("the video factory compiles and needs no repository (#442)", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    VIDEO_FACTORY_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(
    deriveRunWorkspaceRequirement(VIDEO_FACTORY_DEFINITION).required,
    false,
  );
});

test("every video factory step after the brief has a name and a description, and each but the stop has one stage (#442)", () => {
  for (
    const step of allSteps.filter((step) =>
      !["brief", "unapproved"].includes(step.id)
    )
  ) {
    assert(step.name && step.description, step.id);
    assert(
      VIDEO_FACTORY_STAGES.includes(VIDEO_FACTORY_STEP_STAGES[step.id]!),
      step.id,
    );
  }
});

test("every media call carries its own cost cap and the worst case is known before the run (#442)", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    VIDEO_FACTORY_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  const calls = allSteps.filter((step) => step.uses === "tool.call");
  assertEquals(calls.map((step) => step.id), [
    "clip",
    "voiceover",
    "render",
    "rerender",
  ]);
  assert(calls.every((step) => (step.limits?.maxCostUsd ?? 0) > 0));
  const worst = VIDEO_FACTORY_TOOL_CAPS_USD.clip * VIDEO_FACTORY_MAX_SCENES +
    VIDEO_FACTORY_TOOL_CAPS_USD.voiceover + VIDEO_FACTORY_TOOL_CAPS_USD.render +
    VIDEO_FACTORY_TOOL_CAPS_USD.render * VIDEO_FACTORY_MAX_RECUTS;
  assertEquals(workflowWorstCase(result.document).costUsd, worst);
  assertEquals(
    toolCostCeilingMicroUsd(result.document),
    BigInt(Math.round(worst * 1e6)),
  );
});

test("each re-cut's editor reads the approver's latest note and the cut it was given (#442)", async () => {
  const recut = (VIDEO_FACTORY_DEFINITION.steps as readonly Readonly<{
    id: string;
    repeat?: {
      seed: { currentCandidate: Record<string, string> };
      outputs: { currentCandidate: Record<string, string> };
      steps: readonly Readonly<{
        id: string;
        inputs?: readonly { name: string; from: string }[];
        with?: Record<string, unknown>;
      }>[];
    };
  }>[]).find((step) => step.id === "recut")!.repeat!;
  assertEquals(recut.seed.currentCandidate.note, "$step.approve.note");
  assertEquals(recut.seed.currentCandidate.cut, "$step.render.outputs.cut");
  assertEquals(
    recut.outputs.currentCandidate.note,
    "$step.recut.reapprove.note",
  );
  assertEquals(
    recut.outputs.currentCandidate.cut,
    "$step.recut.rerender.outputs.cut",
  );
  const edit = recut.steps.find((step) => step.id === "edit")!;
  assertEquals(edit.with?.feedback, "$repeat.currentCandidate.note");
  assert(
    edit.inputs?.some((input) =>
      input.name === "cut" && input.from === "$repeat.currentCandidate.cut"
    ),
    JSON.stringify(edit.inputs),
  );
  const { result } = await compileWorkflowDocumentDetailed(
    VIDEO_FACTORY_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, JSON.stringify(result));
});
