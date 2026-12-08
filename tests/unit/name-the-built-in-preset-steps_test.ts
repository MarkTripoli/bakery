import { test } from "node:test";
import { createTranslator, timelineStepName } from "@bakery/i18n";
import { stepPhrase } from "../../apps/web/src/pages/task-timeline.ts";
import { assertEquals } from "../helpers/assert.ts";

const t = createTranslator({ locale: "en", surface: "server" });

test("the built-in presets read as plain step names (#1472)", () => {
  assertEquals(
    [
      "flow.brief",
      "flow.implement",
      "flow.check",
      "flow.review",
      "repair@1.repair_implement",
      "repair@1.repair_check",
      "repair@2.repair_review",
    ].map((key) => timelineStepName(t, key)),
    [
      "Write task brief",
      "Implement",
      "Check",
      "Review",
      "Fix findings · 1",
      "Check again · 1",
      "Review again · 2",
    ],
  );
});

test("a preset step keeps its plain name inside a sentence (#1472)", () => {
  assertEquals(
    ["flow.implement", "repair@1.repair_check"].map((stepKey) =>
      stepPhrase(t, { stepKey })
    ),
    ["Implement", "Check again · 1"],
  );
});

test("a repair step of any other loop keeps its own name (#1472)", () => {
  assertEquals(
    ["phases@2.repair@1.repair_review", "build.check"].map((key) =>
      timelineStepName(t, key)
    ),
    ["Repair review · 1", "Build check"],
  );
});
