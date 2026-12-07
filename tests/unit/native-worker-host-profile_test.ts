import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOST_PROFILE_SKIP_REASON,
  isHostProfileMissing,
  LAUNCH_TESTS_SKIPPED,
  reportSkip,
  skipReport,
} from "../../scripts/ci/native-worker-host-profile.ts";

const refusal =
  "EXEC_BOUNDARY_UNAVAILABLE: trial run failed; this host restricts user namespaces: load the AppArmor profile bakery-server";

test("the native smoke skips only when the launcher reports the missing host profile", () => {
  assertEquals(isHostProfileMissing(70, refusal), true);
});

test("the native smoke still fails on any other worker exit", () => {
  assertEquals(
    isHostProfileMissing(70, "EXEC_BOUNDARY_UNAVAILABLE: trial run failed"),
    false,
  );
  assertEquals(isHostProfileMissing(1, refusal), false);
  assertEquals(isHostProfileMissing(0, ""), false);
});
test("a skipped smoke raises a warning and writes the job summary, so the green job does not read as tested", () => {
  assertEquals(
    skipReport(HOST_PROFILE_SKIP_REASON)[1].startsWith("::warning "),
    true,
  );
  const directory = mkdtempSync(join(tmpdir(), "bakery-smoke-summary-"));
  try {
    const summary = join(directory, "summary.md");
    const printed: string[] = [];
    reportSkip(HOST_PROFILE_SKIP_REASON, {
      summaryPath: summary,
      write: (line) => printed.push(line),
    });
    assertEquals(printed, [...skipReport(HOST_PROFILE_SKIP_REASON)]);
    assertEquals(
      readFileSync(summary, "utf8").includes(
        `Nothing was tested on this runner: ${HOST_PROFILE_SKIP_REASON}`,
      ),
      true,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("skipped launch tests say the other native tests still ran", () => {
  const warning = skipReport(HOST_PROFILE_SKIP_REASON, LAUNCH_TESTS_SKIPPED)[1];
  assertEquals(
    warning,
    `::warning title=Native run-worker launch tests skipped::The two run-worker.sh launch tests did not run on this runner; the other native tests still ran: ${HOST_PROFILE_SKIP_REASON}`,
  );
});
