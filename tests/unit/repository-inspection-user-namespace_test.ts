import { test } from "node:test";
import { stat } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  hostRootUidIn,
  rootOwnerUids,
  rootOwnerUidsIn,
} from "../../apps/server/src/platform/user-namespace.ts";

const OVERFLOW_UID = 65534;
const HOST_UID_MAP = "         0          0 4294967295\n";
const CHECK_SANDBOX_UID_MAP = "      1000       1000          1\n";
const ROOTLESS_CONTAINER_UID_MAP =
  "         0       1000          1\n         1     100000      65536\n";

test("on the host, root owns its files as uid 0 and nothing else counts as root", () => {
  assertEquals(hostRootUidIn(HOST_UID_MAP, OVERFLOW_UID), 0);
  assertEquals(rootOwnerUidsIn(HOST_UID_MAP, OVERFLOW_UID), [0]);
});

test("inside the check sandbox, host root is unmapped and owns its files as the overflow uid", () => {
  assertEquals(
    hostRootUidIn(CHECK_SANDBOX_UID_MAP, OVERFLOW_UID),
    OVERFLOW_UID,
  );
  assertEquals(rootOwnerUidsIn(CHECK_SANDBOX_UID_MAP, OVERFLOW_UID), [
    0,
    OVERFLOW_UID,
  ]);
});

test("a namespace that maps host root to another id names that id", () => {
  assertEquals(hostRootUidIn("      1000          0          1\n", 7), 1000);
  assertEquals(
    hostRootUidIn(ROOTLESS_CONTAINER_UID_MAP, OVERFLOW_UID),
    OVERFLOW_UID,
  );
});

test("a uid map line that is not three ids is ignored", () => {
  assertEquals(hostRootUidIn("0 0\nroot 0 1\n\n", OVERFLOW_UID), OVERFLOW_UID);
});

test("the owner of / is counted as root wherever the checks run", async () => {
  const owner = (await stat("/")).uid;
  const rootOwners = await rootOwnerUids();
  assert(
    rootOwners.includes(owner),
    `owner ${owner} of / is not one of ${rootOwners.join(", ")}`,
  );
});
