import { assertEquals } from "@std/assert";
import { isHostProfileMissing } from "../../scripts/ci/native-worker-host-profile.ts";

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
