import { assertEquals } from "@std/assert";
import { stepTimeStopReason } from "../../apps/server/src/modules/work/step-time-stop.ts";
import {
  wholeUnitDuration,
  workingTimeStopReason,
} from "../../apps/server/src/modules/work/working-time-stop.ts";

Deno.test("a duration is said in the largest whole unit that holds it", () => {
  assertEquals(wholeUnitDuration(4 * 86_400_000), "4 days");
  assertEquals(wholeUnitDuration(86_400_000), "1 day");
  assertEquals(wholeUnitDuration(12 * 3_600_000), "12 hours");
  assertEquals(wholeUnitDuration(36 * 3_600_000), "36 hours");
  assertEquals(wholeUnitDuration(90 * 60_000), "90 minutes");
  assertEquals(wholeUnitDuration(1_000), "1 second");
});

Deno.test("a step limit is said in hours or less, never days", () => {
  assertEquals(wholeUnitDuration(24 * 3_600_000, "hour"), "24 hours");
  assertEquals(wholeUnitDuration(60 * 60_000, "hour"), "1 hour");
  assertEquals(wholeUnitDuration(30 * 60_000, "hour"), "30 minutes");
});

Deno.test("the step reason says what ran over, in the timeline's plain name", () => {
  assertEquals(
    stepTimeStopReason("repair_check", 60 * 60_000),
    "A step ran past its time limit. Repair check had 1 hour, so Bakery stopped the run. Read the step, then start a new run.",
  );
  assertEquals(
    stepTimeStopReason("build", 2 * 3_600_000),
    "A step ran past its time limit. Build had 2 hours, so Bakery stopped the run. Read the step, then start a new run.",
  );
});

Deno.test("the stored reason names the limit and what did not count", () => {
  assertEquals(
    workingTimeStopReason(4 * 86_400_000),
    "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
  );
});
