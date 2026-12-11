import { test } from "node:test";
import { assert, assertThrows } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";
import { RUN_MAIN, runMainStarting } from "../helpers/run-main-boundary.ts";

test("run-main.sh can start a probe module in place of the server", async () => {
  const script = runMainStarting(
    await readFile(RUN_MAIN, "utf8"),
    "/image/probe.ts",
    "/image",
  );
  assert(script.startsWith("cd /image/apps/server\n"));
  assert(script.endsWith(" /image/probe.ts\n"));
  assert(script.includes("/image/apps/server/scripts/run-main.sh"));
  assert(!script.includes("BASH_SOURCE"));
});

test("a run-main.sh that no longer ends in the server entry is refused", () => {
  assertThrows(
    () =>
      runMainStarting(
        'dirname "${BASH_SOURCE[0]}"\nexec node other.ts',
        "p",
        "r",
      ),
    Error,
    "RUN_MAIN_ENTRY_CHANGED",
  );
});
