import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  isLocalIpc,
  netRefusal,
  permissionState,
} from "../../scripts/node-test/lane-grants.mjs";

const RESTRICTED = {
  BAKERY_TEST_ALLOW_RUN: "git,/usr/bin/git",
  BAKERY_TEST_ALLOW_NET: "(none)",
};

test("a lane without a net grant refuses the network and reports it as not granted", () => {
  assert(netRefusal(RESTRICTED)?.startsWith("Requires net access"));
  assertEquals(permissionState({ name: "net" }, RESTRICTED), "prompt");
  assertEquals(netRefusal({ BAKERY_TEST_ALLOW_NET: "(all)" }), undefined);
  assertEquals(netRefusal({}), undefined);
});

test("a listed lane holds no blanket run access, only its listed binaries", () => {
  assertEquals(permissionState({ name: "run" }, RESTRICTED), "prompt");
  assertEquals(
    permissionState({ name: "run", command: "git" }, RESTRICTED),
    "granted",
  );
  assertEquals(
    permissionState({ name: "run", command: "sh" }, RESTRICTED),
    "prompt",
  );
  assertEquals(permissionState({ name: "run" }, {}), "granted");
});

test("a unix socket path is local, a port is the network", () => {
  assert(isLocalIpc(["/tmp/a.sock"]));
  assert(isLocalIpc([{ path: "/tmp/a.sock" }]));
  assert(isLocalIpc([[{ path: "/tmp/a.sock" }, null]]));
  assert(!isLocalIpc([443, "example.test"]));
  assert(!isLocalIpc(["443"]));
  assert(!isLocalIpc([[{ port: 443, host: "example.test" }, null]]));
  assert(!isLocalIpc([[{ port: 80, host: "example.test", path: null }, null]]));
});
