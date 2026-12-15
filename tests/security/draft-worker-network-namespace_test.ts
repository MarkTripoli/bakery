import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { realpath } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { assert } from "../helpers/assert.ts";
import { draftWorkerNodeArgs } from "../../apps/server/src/modules/knowledge/draft-isolation.ts";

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

const unshareWorks =
  spawnSync("unshare", ["-rn", "true"], { stdio: "ignore" }).status === 0;

test(
  "a worker in its own network namespace signals ready",
  { skip: !unshareWorks && "unprivileged network namespaces are unavailable" },
  () => {
    const result = runWorker(["unshare", "-rn"]);
    assert(result.stdout.startsWith("READY\n"), result.stderr);
    assert(!result.stderr.includes("WORKER_NETWORK_NAMESPACE_MISSING"));
  },
);
