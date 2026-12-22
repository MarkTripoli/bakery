import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  connectivityState,
  pinnedMachineRefusal,
  workerHostStatus,
} from "../../packages/persistence/src/machine-readiness.ts";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const SILENT_SINCE = new Date("2026-12-20T03:15:00.000Z");

test("a machine that stopped checking in reads offline, even though its stored status is online", () => {
  assertEquals(
    workerHostStatus({
      status: "online",
      desiredMode: "accepting",
      connectivity: connectivityState(SILENT_SINCE, NOW),
    }),
    "offline",
  );
  assertEquals(
    workerHostStatus({
      status: "online",
      desiredMode: "accepting",
      connectivity: connectivityState(null, NOW),
    }),
    "offline",
    "a machine that never checked in",
  );
});

test("a machine that checked in recently reads online, and a briefly late one still does", () => {
  assertEquals(
    workerHostStatus({
      status: "online",
      desiredMode: "accepting",
      connectivity: "online",
    }),
    "online",
  );
  assertEquals(
    workerHostStatus({
      status: "online",
      desiredMode: "accepting",
      connectivity: "stale",
    }),
    "online",
  );
});

test("a paused machine reads paused whether or not it is still checking in", () => {
  for (const connectivity of ["online", "stale", "offline"] as const) {
    assertEquals(
      workerHostStatus({
        status: "online",
        desiredMode: "paused",
        connectivity,
      }),
      "paused",
      connectivity,
    );
  }
});

test("retired and draining machines keep their own words", () => {
  assertEquals(
    workerHostStatus({
      status: "revoked",
      desiredMode: "revoked",
      connectivity: "offline",
    }),
    "revoked",
  );
  assertEquals(
    workerHostStatus({
      status: "online",
      desiredMode: "draining",
      connectivity: "offline",
    }),
    "draining",
  );
  assertEquals(
    workerHostStatus({
      status: "offline",
      desiredMode: "accepting",
      connectivity: "online",
    }),
    "offline",
    "a machine that reported itself offline",
  );
});

test("pinning is refused for an offline or paused machine with a reason that names it", () => {
  const offline = pinnedMachineRefusal("linux-desktop", "offline");
  assertEquals(offline?.reason, "machine_offline");
  assertEquals(offline?.message.startsWith("linux-desktop is offline"), true);

  const paused = pinnedMachineRefusal("linux-desktop", "paused");
  assertEquals(paused?.reason, "machine_paused");
  assertEquals(paused?.message.startsWith("linux-desktop is paused"), true);

  assertEquals(pinnedMachineRefusal("linux-desktop", "online"), null);
  assertEquals(pinnedMachineRefusal("linux-desktop", "draining"), null);
});
