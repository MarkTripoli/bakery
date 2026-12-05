import { assert, assertEquals } from "@std/assert";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { buildWorkflowPlan } from "@bakery/contracts/workflow-compiler";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { runStageOf } from "../../apps/server/src/modules/workflow-adapter/run-stage.ts";
import { stageEnding } from "../../apps/web/src/pages/task-conversation/model.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";

const deliver = async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-oneshot"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  const { document } = result;
  const steps = buildWorkflowPlan(document).steps;
  const keyOf = (action: string) => {
    const step = steps.find((candidate) => candidate.action === action);
    if (step === undefined) throw new Error(`NO_STEP:${action}`);
    return step.qualifiedId;
  };
  return {
    stage: (...newestFirst: string[]) =>
      runStageOf({ runtime: { document } }, newestFirst),
    keyOf,
  };
};

Deno.test("a run read without a stage shows no ending", () => {
  assertEquals(stageEnding({ status: "failed" }), undefined);
  assertEquals(stageEnding({ status: "needs_human" }), undefined);
  assertEquals(stageEnding({ status: "canceled" }), undefined);
  assertEquals(stageEnding({ status: "failed", stage: "plan" }), "failed");
});

Deno.test("a stopped task's run reads Stopped, and a person's cancel does not", () => {
  const ending = (status: "failed" | "canceled", stopped?: boolean) =>
    stageEnding({ status, stage: "plan" }, stopped);
  assertEquals(ending("canceled", true), "stopped");
  assertEquals(ending("failed", true), "stopped");
  assertEquals(ending("canceled", false), "canceled");
  assertEquals(ending("canceled"), "canceled");
  assertEquals(ending("failed", false), "failed");
});

Deno.test("a run with no step yet is planning", async () => {
  const { stage } = await deliver();
  assertEquals(stage(), "plan");
});

Deno.test("a run stopped before building stays on plan", async () => {
  const { stage, keyOf } = await deliver();
  assertEquals(
    stage(keyOf("workflow.stop"), keyOf("agent.freeform")),
    "plan",
  );
});

Deno.test("the newest build, fix or review step decides the stage", async () => {
  const { stage, keyOf } = await deliver();
  const build = keyOf("harness.implement");
  const check = keyOf("quality.check");
  const review = keyOf("review.independent");
  const repair = keyOf("harness.repair");
  assertEquals(stage(build), "implement");
  assertEquals(stage(check, build), "implement");
  assertEquals(stage(review, check, build), "review");
  assertEquals(stage(repair, review, check, build), "implement");
  assertEquals(stage(keyOf("workflow.stop"), review, build), "review");
});

Deno.test("a plan that builds no code has no stage", async () => {
  const document = await compiled([noop("seed")] as never, {});
  assertEquals(runStageOf({ runtime: { document } }, ["seed"]), undefined);
});

Deno.test("a snapshot without a readable plan has no stage", () => {
  assertEquals(runStageOf(null, []), undefined);
  assertEquals(runStageOf({ runtime: { document: 4 } }, []), undefined);
});
