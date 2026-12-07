import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { WORKER_RUNTIME_ENVIRONMENT_NAMES } from "../../apps/worker/src/config.ts";
import { readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
  "utf8",
);

test("every worker runtime variable passes the launch env allowlist", () => {
  for (const name of WORKER_RUNTIME_ENVIRONMENT_NAMES) {
    assert(script.includes(name), `run-worker.sh omits ${name}`);
  }
});
