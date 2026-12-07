import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createTranslator, timelineStepName } from "@bakery/i18n";
import {
  isDeliverStopSentence,
  stepTimeStopSentence,
  wholeUnitDuration,
  workingTimeStopSentence,
} from "../../packages/contracts/src/review-evidence.ts";

test("a duration is said in the largest whole unit that holds it", () => {
  assertEquals(wholeUnitDuration(4 * 86_400_000), "4 days");
  assertEquals(wholeUnitDuration(86_400_000), "1 day");
  assertEquals(wholeUnitDuration(12 * 3_600_000), "12 hours");
  assertEquals(wholeUnitDuration(36 * 3_600_000), "36 hours");
  assertEquals(wholeUnitDuration(90 * 60_000), "90 minutes");
  assertEquals(wholeUnitDuration(1_000), "1 second");
});

test("a step limit is said in hours or less, never days", () => {
  assertEquals(wholeUnitDuration(24 * 3_600_000, "hour"), "24 hours");
  assertEquals(wholeUnitDuration(60 * 60_000, "hour"), "1 hour");
  assertEquals(wholeUnitDuration(30 * 60_000, "hour"), "30 minutes");
});

test("the step reason says what ran over, in the timeline's plain name", () => {
  assertEquals(
    stepTimeStopSentence("Repair check", 60 * 60_000),
    "A step ran past its time limit. Repair check had 1 hour, so Bakery stopped the run. Read the step, then start a new run.",
  );
  assertEquals(
    stepTimeStopSentence("Build", 2 * 3_600_000),
    "A step ran past its time limit. Build had 2 hours, so Bakery stopped the run. Read the step, then start a new run.",
  );
});

test("the stored reason names the limit and what did not count", () => {
  assertEquals(
    workingTimeStopSentence(4 * 86_400_000),
    "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
  );
});

test("the inbox announces both time stops and nothing close to them", () => {
  assert(isDeliverStopSentence(workingTimeStopSentence(12 * 3_600_000)));
  assert(isDeliverStopSentence(stepTimeStopSentence("Build", 90 * 60_000)));
  assert(!isDeliverStopSentence("The run ran out of working time."));
  assert(
    !isDeliverStopSentence(
      "A step ran past its time limit. Build had soon, so Bakery stopped the run. Read the step, then start a new run.",
    ),
  );
});

test("the stored step name is the one the timeline shows", () => {
  const t = createTranslator({ locale: "en" });
  assertEquals(timelineStepName(t, "build_result.build"), "Build result build");
  assertEquals(
    timelineStepName(t, "plan_size.stop_before_building"),
    "Check the plan has one phase",
  );
  assertEquals(timelineStepName(t, "review@0.review"), "Review");
  assertEquals(timelineStepName(t, "review@2.review"), "Review · 2");
  assertEquals(timelineStepName(t, "plan_signoff.approve"), "Approve the plan");
});
