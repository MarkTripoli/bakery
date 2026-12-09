import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { hostMeetsJobRequirements } from "../../packages/persistence/src/job-platform.ts";

// #52 AC2: the claim rule. A job's required platform must equal the host's
// enrolled OS; free capacity or a superset of capabilities never overrides it.

const linux = {
  id: "00000000-0000-4000-8000-0000000000a1",
  os: "linux",
  capabilities: ["git", "model", "xcode"],
};
const mac = {
  id: "00000000-0000-4000-8000-0000000000a1",
  os: "macos",
  capabilities: ["git", "model"],
};

test("a Linux host cannot take a macOS-only job even with every capability", () => {
  assertEquals(
    hostMeetsJobRequirements(
      { capabilities: ["git"], platform: "macos" },
      linux,
    ),
    false,
  );
});

test("a host on the required platform with the capabilities takes the job", () => {
  assertEquals(
    hostMeetsJobRequirements({ capabilities: ["git"], platform: "macos" }, mac),
    true,
  );
});

test("a job with no platform runs on any host that has its capabilities", () => {
  assertEquals(
    hostMeetsJobRequirements({ capabilities: ["git"] }, linux),
    true,
  );
  assertEquals(hostMeetsJobRequirements({ capabilities: ["git"] }, mac), true);
});

test("the right platform does not excuse a missing capability", () => {
  assertEquals(
    hostMeetsJobRequirements(
      { capabilities: ["xcode"], platform: "macos" },
      mac,
    ),
    false,
  );
});

test("platform match is exact, not a prefix or case fold", () => {
  for (const os of ["MacOS", "mac", "macos ", "darwin"]) {
    assertEquals(
      hostMeetsJobRequirements({ capabilities: [], platform: "macos" }, {
        id: "00000000-0000-4000-8000-0000000000a1",
        os,
        capabilities: [],
      }),
      false,
    );
  }
});
