import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  readWorkerLaunchPermissions,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../../apps/worker/src/config.ts";
import { readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
  "utf8",
);

const allowlist = new Set(
  /^worker_environment_names='([^']*)'$/m.exec(script)?.[1]?.split(",") ?? [],
);

test("every worker runtime variable passes the launch env allowlist", () => {
  assert(allowlist.size > 0, "run-worker.sh has no worker_environment_names");
  for (const name of WORKER_RUNTIME_ENVIRONMENT_NAMES) {
    assert(allowlist.has(name), `run-worker.sh omits ${name}`);
  }
});

test("a linked worker may read its starter and its pinned build key", {
  skip: process.platform !== "linux",
}, () => {
  const grants = readWorkerLaunchPermissions({
    BAKERY_ENV: "production",
    BAKERY_SERVER_URL: "https://bakery.example.test",
    BAKERY_WORKER_STATE_DIR: "/var/lib/bakery-worker/state",
    BAKERY_WORKER_START: "/usr/lib/bakery-worker/bakery-worker-start",
    BAKERY_WORKER_BUILD_TRUST: "/etc/bakery-worker/build-trust.json",
  }, "/workspace");
  assertEquals(
    [
      "/var/lib/bakery-worker",
      "/usr/lib/bakery-worker/bakery-worker-start",
      "/etc/bakery-worker/build-trust.json",
    ].filter((path) => !grants.read.includes(path)),
    [],
  );
});

test(
  "a worker not started by the starter gets no grant on its state folder's parent",
  {
    skip: process.platform !== "linux",
  },
  () => {
    const grants = readWorkerLaunchPermissions({
      BAKERY_ENV: "production",
      BAKERY_SERVER_URL: "https://bakery.example.test",
      BAKERY_WORKER_STATE_DIR: "/home/ana/state",
    }, "/workspace");
    assert(!grants.read.includes("/home/ana"));
    assert(!grants.write.includes("/home/ana/staging"));
  },
);
