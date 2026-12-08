import { assert, assertEquals } from "../helpers/assert.ts";
import process from "node:process";
import { test } from "node:test";

// #229: scripts/run-tests.ts hands the test process the PATH the lane started
// with and its --allow-run grant, so a refused spawn can say how they differ
// from what it sees (tests/helpers/spawn-capability-report.ts). Only the lane
// runner can set them, so this runs when the rails test
// tests/rails/refused-spawn-report_test.ts starts the real runner over this one
// file with BAKERY_TEST_LANE_PROBE=1 and BAKERY_TEST_EXPECT_PATH set to the PATH
// it gives the runner, and is ignored in an ordinary lane run.

test(
  "the lane hands the test process its startup PATH and its --allow-run grant",
  { skip: process.env.BAKERY_TEST_LANE_PROBE !== "1" },
  () => {
    assertEquals(
      process.env.BAKERY_TEST_STARTUP_PATH,
      process.env.BAKERY_TEST_EXPECT_PATH,
      "the startup PATH is the PATH the runner itself had",
    );
    const grant = (process.env.BAKERY_TEST_ALLOW_RUN ?? "").split(",");
    for (const entry of ["git", "/usr/bin/git"]) {
      assert(grant.includes(entry), `the unit lane's grant names ${entry}`);
    }
  },
);
