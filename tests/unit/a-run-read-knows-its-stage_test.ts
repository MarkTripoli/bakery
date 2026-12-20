import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { buildWorkflowPlan } from "@bakery/contracts/workflow-compiler";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  planSignoffOf,
  runStageOf,
} from "../../apps/server/src/modules/workflow-adapter/run-stage.ts";
import {
  stageEnding,
  stageHold,
  stageWait,
} from "../../apps/web/src/pages/task-conversation/model.ts";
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

test("a run read without a stage shows no ending", () => {
  assertEquals(stageEnding({ status: "failed" }), undefined);
  assertEquals(stageEnding({ status: "needs_human" }), undefined);
  assertEquals(stageEnding({ status: "canceled" }), undefined);
  assertEquals(stageEnding({ status: "failed", stage: "plan" }), "failed");
});

test("a stopped task's run reads Stopped, and a person's cancel does not", () => {
  const ending = (status: "failed" | "canceled", stopped?: boolean) =>
    stageEnding({ status, stage: "plan" }, stopped);
  assertEquals(ending("canceled", true), "stopped");
  assertEquals(ending("failed", true), "stopped");
  assertEquals(ending("canceled", false), "canceled");
  assertEquals(ending("canceled"), "canceled");
  assertEquals(ending("failed", false), "failed");
});

test("a run with no step yet is planning", async () => {
  const { stage } = await deliver();
  assertEquals(stage(), "plan");
});

test("a run stopped before building stays on plan", async () => {
  const { stage, keyOf } = await deliver();
  assertEquals(
    stage(keyOf("workflow.stop"), keyOf("agent.freeform")),
    "plan",
  );
});

test("the newest build, fix or review step decides the stage", async () => {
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

test("a plan that builds no code has no stage", async () => {
  const document = await compiled([noop("seed")] as never, {});
  assertEquals(runStageOf({ runtime: { document } }, ["seed"]), undefined);
});

test("a snapshot without a readable plan has no stage", () => {
  assertEquals(runStageOf(null, []), undefined);
  assertEquals(runStageOf({ runtime: { document: 4 } }, []), undefined);
});

const signoffRun = async (
  template: "deliver-oneshot" | "deliver-full",
  gates: "plan" | "none",
) => {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition(template),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  const snapshot = {
    inputs: { gates },
    runtime: { document: result.document },
  };
  return (...newestFirst: [string, string, string?][]) =>
    planSignoffOf(
      snapshot,
      newestFirst.map(([stepKey, status, decision]) => ({
        stepKey,
        status,
        decision: decision ?? null,
      })),
    );
};

const PLAN = "plan_signoff.approve";
const DESIGN = "design_signoff.approve";
const BUILD = "phases@1.build_the_phase";

test("a run that will ask for the plan sign-off says it is needed", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  assertEquals(signoff(), "needed");
  assertEquals(signoff(["plan", "running"]), "needed");
  assertEquals(signoff([PLAN, "waiting"]), "needed");
});

test("an approved plan sign-off reads approved, then through the build", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  assertEquals(signoff([PLAN, "completed", "approve"]), "approved");
  assertEquals(
    signoff([BUILD, "running"], [PLAN, "completed", "approve"]),
    "approved",
  );
});

test("the outlined-change offer is not a plan sign-off (#2001)", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  const OFFER = "plan_size.offer_outlined_change";
  assertEquals(signoff([PLAN, "completed", "approve"]), "approved");
  assertEquals(
    signoff([PLAN, "completed", "approve"], [OFFER, "completed", "approve"]),
    "approved",
  );
  assertEquals(signoff([OFFER, "waiting"]), "needed");
});

test("a sign-off sent back for changes is still needed", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  assertEquals(signoff([PLAN, "completed", "request_changes"]), "needed");
});

test("a plan sent back and approved the second time reads approved (#1985)", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  const again = "plan_signoff.revise@1.approve_again";
  assertEquals(
    signoff(
      ["plan_signoff.revise@1.rewrite", "completed"],
      [PLAN, "completed", "request_changes"],
    ),
    "needed",
  );
  assertEquals(
    signoff(
      [again, "waiting"],
      ["plan_signoff.revise@1.rewrite", "completed"],
      [PLAN, "completed", "request_changes"],
    ),
    "needed",
  );
  assertEquals(
    signoff(
      [again, "completed", "approve"],
      ["plan_signoff.revise@1.rewrite", "completed"],
      [PLAN, "completed", "request_changes"],
    ),
    "approved",
  );
  assertEquals(
    signoff([BUILD, "running"], [PLAN, "completed", "approve"]),
    "approved",
  );
});

test("a plan being written again after a request for changes is planning (#1985)", async () => {
  const { stage } = await deliver();
  assertEquals(
    stage("plan_signoff.revise@1.rewrite", "plan_signoff.approve", "plan"),
    "plan",
  );
});

test("one of two plan sign-offs approved is still needed", async () => {
  const signoff = await signoffRun("deliver-full", "plan");
  assertEquals(signoff([DESIGN, "completed", "approve"]), "needed");
  assertEquals(
    signoff(
      [PLAN, "completed", "approve"],
      [DESIGN, "completed", "approve"],
    ),
    "approved",
  );
});

test("a run started without waiting for approval has no plan sign-off", async () => {
  const signoff = await signoffRun("deliver-oneshot", "none");
  assertEquals(signoff(), undefined);
  assertEquals(signoff([BUILD, "running"], [PLAN, "skipped"]), undefined);
});

test("a sign-off the run passed by is not waited for", async () => {
  const signoff = await signoffRun("deliver-oneshot", "plan");
  assertEquals(signoff([BUILD, "running"]), undefined);
  assertEquals(signoff([PLAN, "skipped"]), undefined);
});

test("a plan that builds no code has no plan sign-off", async () => {
  const document = await compiled([noop("seed")] as never, {});
  assertEquals(planSignoffOf({ runtime: { document } }, []), undefined);
});

type WaitTask = Parameters<typeof stageWait>[0];
type OpenQuestion = Parameters<typeof stageHold>[1][number];

const waitTask = (
  approvalPolicy: unknown,
  currentRunId: string | null = null,
) => ({ approvalPolicy, currentRunId }) as unknown as WaitTask;

const asked = (over: Partial<OpenQuestion> = {}): OpenQuestion => ({
  kind: "approval",
  status: "open",
  runId: "run-1",
  expiresAt: null,
  ...over,
});

const NOW = Date.parse("2026-12-05T12:00:00Z");

test("the plan stage says a chosen or built-in sign-off is needed", () => {
  const chose = waitTask({ plan: "automatic", gates: "plan" });
  assertEquals(stageWait(chose, "plan"), "needs_approval");
  assertEquals(
    stageWait(waitTask({ plan: "human_approval" }), "plan"),
    "needs_approval",
  );
  assertEquals(
    stageWait(waitTask({}, "run-1"), "plan", {
      stage: "plan",
      planSignoff: "needed",
    }),
    "needs_approval",
  );
});

test("the plan stage reads approved once the sign-off was given", () => {
  assertEquals(
    stageWait(waitTask({}, "run-1"), "plan", {
      stage: "implement",
      planSignoff: "approved",
    }),
    "approved",
  );
  assertEquals(
    stageWait(waitTask({ plan: "human_approval" }), "plan", undefined, true),
    "approved",
  );
});

test("the plan stage is automatic only when no sign-off applies", () => {
  assertEquals(stageWait(waitTask({}), "plan"), "automatic");
  assertEquals(stageWait(waitTask({}), "plan", undefined, true), "automatic");
  assertEquals(
    stageWait(waitTask({ gates: "plan" }, "run-1"), "plan", { stage: "plan" }),
    "automatic",
  );
});

test("an open sign-off on the current run holds the stage for approval", () => {
  const task = waitTask({}, "run-1");
  assertEquals(stageHold(task, [asked()], NOW), "approval");
  assertEquals(
    stageHold(task, [asked({ kind: "question" }), asked()], NOW),
    "approval",
  );
  assertEquals(stageHold(task, [asked({ runId: null })], NOW), "approval");
});

test("an open question holds the stage for an answer", () => {
  assertEquals(
    stageHold(waitTask({}, "run-1"), [asked({ kind: "question" })], NOW),
    "answer",
  );
});

test("a closed, lapsed or earlier-run request holds nothing", () => {
  const task = waitTask({}, "run-1");
  assertEquals(
    stageHold(task, [asked({ status: "answered" })], NOW),
    undefined,
  );
  assertEquals(
    stageHold(task, [asked({ expiresAt: "2026-12-05T11:59:00Z" })], NOW),
    undefined,
  );
  assertEquals(stageHold(task, [asked({ runId: "run-0" })], NOW), undefined);
});
