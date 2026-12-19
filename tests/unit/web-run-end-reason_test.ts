import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import { endReasonLine } from "../../apps/web/src/pages/task-run-end-reason.ts";

const messages = english as Record<string, string>;

const t = (key: string, values?: Record<string, string | number>): string =>
  (messages[key] ?? key).replace(
    /\{(\w+)\}/g,
    (_, name: string) => String(values?.[name] ?? ""),
  );

test("a failed run names the step that ended it", () => {
  assertEquals(
    endReasonLine(t, "failed", {
      code: "step_halted",
      stepKey: "build_result.stop_on_a_failed_phase",
    }),
    "Why it failed: the step build_result.stop_on_a_failed_phase ended the run",
  );
});

test("a failed run with only a code still says why", () => {
  assertEquals(
    endReasonLine(t, "failed", { code: "run_failed" }),
    "Why it failed: the run ended with no step named as the cause",
  );
  assertEquals(
    endReasonLine(t, "failed", { code: "limit_reached" }),
    "Why it failed: a repeat reached its limit of tries",
  );
});

test("a canceled run says why it was canceled", () => {
  assertEquals(
    endReasonLine(t, "canceled", { code: "step_halted" }),
    "Why it was canceled: a step ended the run",
  );
});

test("an unknown code is shown as it was recorded", () => {
  assertEquals(
    endReasonLine(t, "failed", { code: "odd_code" }),
    "Why it failed: odd_code",
  );
});

test("no line without a reason or for a run that did not fail", () => {
  assertEquals(endReasonLine(t, "failed", null), null);
  assertEquals(endReasonLine(t, "failed", undefined), null);
  assertEquals(endReasonLine(t, "running", { code: "run_failed" }), null);
});
