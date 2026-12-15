import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { realpath } from "node:fs/promises";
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
