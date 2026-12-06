import { assertEquals } from "@std/assert";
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

Deno.test("the stored reason names the limit and what did not count", () => {
  assertEquals(
    workingTimeStopReason(4 * 86_400_000),
    "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
  );
});
