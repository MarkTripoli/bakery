import { assert, assertEquals } from "@std/assert";
import {
  CHILD_RUN_TERMINAL_STATUSES,
  childRunHandoff,
  childRunOutputs,
  childRunSeatInputOf,
  childRunStopSentence,
  firstSentence,
  resolveChildRunInputs,
} from "../../apps/server/src/modules/workflow-adapter/child-run-seat.ts";
import { runTreeOverBudget } from "../../apps/server/src/modules/work/budget.ts";
import { childStartRefusal } from "../../apps/server/src/modules/work/child-run-admission.ts";
import {
  toParentRun,
  toRunStep,
  toStepChildRun,
} from "../../apps/server/src/modules/work/run-query.ts";
import {
  ENGINE_SETTLED_STEP_ACTIONS,
  WorkflowRuntimeImplementedAction,
} from "../../packages/contracts/src/implemented-actions.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";

const VERSION = "11111111-1111-4111-8111-111111111111";

const visit = (route: Record<string, unknown>, extra = {}) => ({
  version: VERSION,
  with: { topic: { file: "brief.md" }, depth: 2 },
  handoff: ["summary"],
  route,
  ...extra,
});

Deno.test("a workflow seat visit reads its call and the route it stands in", () => {
  const input = childRunSeatInputOf(
    visit({ handsTo: ["editor", "escalate"], fromSummary: "Draft ready." }),
  );
  assert(input !== null);
  assertEquals(input.handsTo, ["editor", "escalate"]);
  assertEquals(input.fromSummary, "Draft ready.");
  assertEquals(childRunSeatInputOf({ with: {} }), null);
});

Deno.test("$handoff.summary resolves to the previous seat's summary, or empty on the first visit", () => {
  const files = new Set(["brief.md"]);
  const later = childRunSeatInputOf(
    visit({ handsTo: ["editor"], fromSummary: "Draft ready." }),
  )!;
  assertEquals(resolveChildRunInputs(later, files), {
    ok: true,
    inputs: { topic: "brief.md", depth: 2, summary: "Draft ready." },
  });
  const first = childRunSeatInputOf(visit({ handsTo: ["editor"] }))!;
  const resolved = resolveChildRunInputs(first, files);
  assert(resolved.ok);
  assertEquals(resolved.inputs["summary"], "");
});

Deno.test("a file the task does not have refuses the visit with a sentence", () => {
  const input = childRunSeatInputOf(visit({ handsTo: ["editor"] }))!;
  assertEquals(resolveChildRunInputs(input, new Set(["other.md"])), {
    ok: false,
    message: "The task has no file named brief.md.",
  });
});

Deno.test("the handoff names the child's to only when it is one of the seat's paths", () => {
  assertEquals(
    childRunHandoff({ to: "editor", summary: "Done." }, ["done", "editor"]),
    { to: "editor", summary: "Done." },
  );
  assertEquals(
    childRunHandoff({ to: "nowhere", summary: "Done." }, ["done", "editor"]),
    { to: "done", summary: "Done." },
  );
  assertEquals(childRunHandoff({ count: 3 }, ["done"]), {
    to: "done",
    summary: '{"count":3}',
  });
  assertEquals(
    childRunHandoff({ summary: "x".repeat(1500) }, ["done"]).summary.length,
    1200,
  );
});

Deno.test("a stopped child fails its seat with the workflow name and the first sentence of why", () => {
  assertEquals(
    childRunStopSentence(
      "Research",
      "failed",
      "The model ran out of budget. It spent $4.",
    ),
    "Research stopped: The model ran out of budget.",
  );
  assertEquals(
    childRunStopSentence("Research", "canceled", null),
    "Research stopped: Its run was canceled.",
  );
  assertEquals(
    childRunStopSentence("Research", "failed", " "),
    "Research stopped: Its run did not finish.",
  );
  assertEquals(firstSentence("no stop here"), "no stop here.");
  assert(CHILD_RUN_TERMINAL_STATUSES.has("canceled"));
  assert(!CHILD_RUN_TERMINAL_STATUSES.has("running"));
});

Deno.test("a finished child's declared outputs read its inputs and completed steps", () => {
  const outputs = childRunOutputs(
    {
      summary: { kind: "ref", root: "step", path: ["write", "text"] },
      topic: { kind: "ref", root: "input", path: ["topic"] },
      missing: { kind: "ref", root: "step", path: ["skipped", "text"] },
    } as unknown as Parameters<typeof childRunOutputs>[0],
    { topic: "Cats" },
    [
      { stepKey: "write", status: "completed", output: { text: "Hello." } },
      { stepKey: "skipped", status: "failed", output: { text: "No." } },
    ],
  );
  assertEquals(outputs, { summary: "Hello.", topic: "Cats", missing: null });
  assertEquals(childRunOutputs(undefined, {}, []), {});
});

Deno.test("a child's spend counts against every ancestor's budget", () => {
  const micro = (usd: number) => BigInt(Math.round(usd * 1_000_000));
  assert(
    !runTreeOverBudget([{ limit: micro(10), spent: micro(6) }], micro(4)),
  );
  assert(runTreeOverBudget([{ limit: micro(10), spent: micro(7) }], micro(4)));
  assert(
    runTreeOverBudget([
      { limit: micro(50), spent: micro(1) },
      { limit: micro(5), spent: micro(3) },
    ], micro(4)),
  );
  assert(!runTreeOverBudget([], micro(4)));
});

Deno.test("the step read carries its child run and the run read its parent", () => {
  const child = toStepChildRun({
    id: VERSION,
    number: "2",
    status: "running",
    workflowName: "Research",
    versionNumber: "3",
    spentUsd: "1.5",
  });
  assertEquals(child, {
    id: VERSION,
    number: 2,
    status: "running",
    workflowName: "Research",
    versionNumber: 3,
    spentUsd: "1.500000",
  });
  assertEquals(toStepChildRun(null), null);
  assertEquals(toParentRun({ id: VERSION, number: "1" }), {
    id: VERSION,
    number: 1,
  });
  assertEquals(toParentRun(null), null);
  const now = new Date("2026-12-06T00:00:00Z");
  const step = toRunStep(
    {
      id: VERSION,
      run_id: VERSION,
      step_key: "team.helper",
      position: 1,
      iteration: 0,
      status: "waiting",
      input: {},
      output: null,
      error: null,
      started_at: now,
      finished_at: null,
      created_at: now,
      updated_at: now,
      version: 1,
      handoff_manifest: null,
      child_run: {
        id: VERSION,
        number: 1,
        status: "queued",
        workflowName: "Research",
        versionNumber: 1,
        spentUsd: "0",
      },
    } as Parameters<typeof toRunStep>[0],
  );
  assertEquals(step.childRun?.workflowName, "Research");
  assert(contractSchemas.RunStep.safeParse(step).success);
});

Deno.test("a workflow seat is settled by the engine, not a worker", () => {
  assert(
    (ENGINE_SETTLED_STEP_ACTIONS as readonly string[]).includes(
      WorkflowRuntimeImplementedAction.ChildRun,
    ),
  );
});

Deno.test("a child run Bakery refuses to start names why in plain words", () => {
  assertEquals(
    childStartRefusal("budget_cap_exceeded"),
    "the parent run's budget can't cover it.",
  );
  assertEquals(
    childStartRefusal("run_input_invalid"),
    "an input it needs is missing or not valid.",
  );
  assertEquals(
    childStartRefusal("workflow_version_unavailable"),
    "its version is no longer published.",
  );
  assertEquals(
    childStartRefusal("STATE_CONFLICT"),
    "Bakery couldn't start its run.",
  );
});
