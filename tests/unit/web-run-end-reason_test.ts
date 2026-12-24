import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import {
  endReasonLine,
  endReasonStep,
} from "../../apps/web/src/pages/task-run-end-reason.ts";

const messages = english as Record<string, string>;

const t = (key: string, values?: Record<string, string | number>): string =>
  (messages[key] ?? key).replace(
    /\{(\w+)\}/g,
    (_, name: string) => String(values?.[name] ?? ""),
  );

test("a failed run says a step failed, in plain words and without the step key", () => {
  assertEquals(
    endReasonLine(t, "failed", {
      code: "step_halted",
      stepKey: "build_result.stop_on_a_failed_phase",
      stepOutcome: "failed",
    }),
    "Why it failed: a step failed and stopped the run",
  );
});

test("a failed run whose check could not run says the check could not run, not that a phase did not build (#2147)", () => {
  assertEquals(
    endReasonLine(t, "failed", {
      code: "check_not_run",
      stepKey: "phases@1.check_the_phase",
      stepOutcome: "failed",
    }, "Check the phase"),
    "Why it failed: Check the phase could not run, so the run failed and can be retried from that step",
  );
  assertEquals(
    endReasonLine(t, "failed", { code: "check_not_run" }),
    "Why it failed: the check could not run, so the run failed and can be retried from that step",
  );
});

test("a failed run with only a code still says why", () => {
  assertEquals(
    endReasonLine(t, "failed", { code: "run_failed" }),
    "Why it failed: the run stopped with no step named as the cause",
  );
  assertEquals(
    endReasonLine(t, "failed", { code: "limit_reached" }),
    "Why it failed: a repeat reached its limit of tries",
  );
});

test("a canceled run says why it was canceled", () => {
  assertEquals(
    endReasonLine(t, "canceled", {
      code: "step_halted",
      stepKey: "review.ruling",
      stepOutcome: "canceled",
    }),
    "Why it was canceled: a step was canceled, so the run stopped",
  );
  assertEquals(
    endReasonLine(t, "canceled", { code: "step_halted" }),
    "Why it was canceled: a step stopped the run",
  );
  assertEquals(
    endReasonLine(t, "canceled", { code: "dependency_failed" }),
    "Why it was canceled: a task this one waits on failed",
  );
  assertEquals(
    endReasonLine(t, "canceled", { code: "coordination_plan_canceled" }),
    "Why it was canceled: the plan this task belongs to was canceled",
  );
});

test("a run ended by a known step names that step", () => {
  assertEquals(
    endReasonLine(
      t,
      "failed",
      { code: "step_halted", stepKey: "flow.implement", stepOutcome: "failed" },
      "Implement",
    ),
    "Why it failed: Implement failed and stopped the run",
  );
  assertEquals(
    endReasonLine(
      t,
      "canceled",
      { code: "step_halted", stepKey: "brief", stepOutcome: "canceled" },
      "Write task brief",
    ),
    "Why it was canceled: Write task brief was canceled, so the run stopped",
  );
  assertEquals(
    endReasonLine(t, "canceled", { code: "step_halted" }, "Review"),
    "Why it was canceled: Review stopped the run",
  );
});

test("a step name never replaces a reason that is not about a step", () => {
  assertEquals(
    endReasonLine(t, "failed", { code: "limit_reached" }, "Implement"),
    "Why it failed: a repeat reached its limit of tries",
  );
});

test("the step that ended a run is found by key, then by outcome", () => {
  const steps = [
    { stepKey: "brief", status: "completed" },
    { stepKey: "implement", status: "failed" },
    { stepKey: "review", status: "canceled" },
  ];
  assertEquals(
    endReasonStep(
      { code: "step_halted", stepKey: "review", stepOutcome: "failed" },
      steps,
    ),
    steps[2],
  );
  assertEquals(
    endReasonStep(
      {
        code: "step_halted",
        stepKey: "build_result.stop_on_a_failed_phase",
        stepOutcome: "failed",
      },
      steps,
    ),
    steps[1],
  );
  assertEquals(endReasonStep({ code: "step_halted" }, steps), null);
  assertEquals(endReasonStep({ code: "run_failed" }, steps), null);
  assertEquals(endReasonStep(null, steps), null);
});

test("the line names the branch of an unfinished run, with and without a reason (#2383)", () => {
  assertEquals(
    endReasonLine(
      t,
      "failed",
      { code: "limit_reached" },
      null,
      "bakery/run-1",
    ),
    "Why it failed: a repeat reached its limit of tries. Its last commit is on branch bakery/run-1",
  );
  assertEquals(
    endReasonLine(t, "failed", null, null, "bakery/run-1"),
    "Its last commit is on branch bakery/run-1",
  );
  assertEquals(endReasonLine(t, "running", null, null, "bakery/run-1"), null);
});

test("an unknown code is never shown raw", () => {
  assertEquals(
    endReasonLine(t, "failed", { code: "odd_code" }),
    "Why it failed: Bakery recorded a reason it cannot describe yet",
  );
});

test("no line without a reason or for a run that did not fail", () => {
  assertEquals(endReasonLine(t, "failed", null), null);
  assertEquals(endReasonLine(t, "failed", undefined), null);
  assertEquals(endReasonLine(t, "running", { code: "run_failed" }), null);
});
