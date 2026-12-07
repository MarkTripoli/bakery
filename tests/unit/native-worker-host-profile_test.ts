import { assertEquals } from "@std/assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOST_PROFILE_SKIP_REASON,
  isHostProfileMissing,
  launcherReportsMissingProfile,
  reportSkip,
  skipReport,
} from "../../scripts/ci/native-worker-host-profile.ts";

const refusal =
  "EXEC_BOUNDARY_UNAVAILABLE: trial run failed; this host restricts user namespaces: load the AppArmor profile bakery-server";

Deno.test("the native smoke skips only when the launcher reports the missing host profile", () => {
  assertEquals(isHostProfileMissing(70, refusal), true);
});

Deno.test("the native smoke still fails on any other worker exit", () => {
  assertEquals(
    isHostProfileMissing(70, "EXEC_BOUNDARY_UNAVAILABLE: trial run failed"),
    false,
  );
  assertEquals(isHostProfileMissing(1, refusal), false);
  assertEquals(isHostProfileMissing(0, ""), false);
});
Deno.test("a skipped smoke raises a warning and writes the job summary, so the green job does not read as tested", () => {
  assertEquals(
    skipReport(HOST_PROFILE_SKIP_REASON)[1].startsWith("::warning "),
    true,
  );
  const directory = mkdtempSync(join(tmpdir(), "bakery-smoke-summary-"));
  try {
    const summary = join(directory, "summary.md");
    reportSkip(HOST_PROFILE_SKIP_REASON, summary);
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

const restrictsNamespaces = (() => {
  try {
    return readFileSync(
      "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
      "utf8",
    ).trim() === "1";
  } catch {
    return false;
  }
})();

Deno.test({
  name:
    "on a host that lets the launcher run, the probe does not report a missing profile",
  ignore: restrictsNamespaces,
  fn: () => {
    assertEquals(launcherReportsMissingProfile(), false);
  },
});
