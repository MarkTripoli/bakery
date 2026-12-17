import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { realpath } from "node:fs/promises";
import { constants } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { assert, assertEquals } from "../helpers/assert.ts";
import { draftWorkerNodeArgs } from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import {
  reachesOutside,
  WORKER_NETWORK_EXIT_CODE,
} from "../../apps/server/src/modules/knowledge/draft-import-worker.ts";

const workerPath = fileURLToPath(
  new URL(
    "../../apps/server/src/modules/knowledge/draft-import-worker.ts",
    import.meta.url,
  ),
);
const loroPath = await realpath(
  fileURLToPath(
    new URL("../../apps/server/node_modules/loro-crdt", import.meta.url),
  ),
);
const workerArgs = draftWorkerNodeArgs(workerPath, loroPath);

function runWorker(prefix: readonly string[]) {
  const [command, ...rest] = [...prefix, process.execPath, ...workerArgs];
  return spawnSync(command, rest, {
    input: "",
    encoding: "utf8",
    timeout: 20_000,
  });
}

test(
  "a worker that can reach past loopback refuses before it signals ready",
  { skip: !reachesOutside() && "this host has no outside route" },
  () => {
    const result = runWorker([]);
    assertEquals(result.status, WORKER_NETWORK_EXIT_CODE);
    assertEquals(result.stdout, "");
    assert(result.stderr.includes("WORKER_NETWORK_NAMESPACE_MISSING"));
  },
);

function systemError(errno: number): Error {
  return Object.assign(new Error("uv_interface_addresses"), {
    code: "ERR_SYSTEM_ERROR",
    info: { errno, syscall: "uv_interface_addresses" },
  });
}

test("a worker whose address families are restricted to local sockets does not reach outside", () => {
  assertEquals(
    reachesOutside(() => {
      throw systemError(constants.errno.EAFNOSUPPORT);
    }),
    false,
  );
});

test("any other failure to read the interfaces still stops the worker", () => {
  const failure = systemError(constants.errno.EACCES);
  let thrown: unknown;
  try {
    reachesOutside(() => {
      throw failure;
    });
  } catch (error) {
    thrown = error;
  }
  assertEquals(thrown, failure);
});
