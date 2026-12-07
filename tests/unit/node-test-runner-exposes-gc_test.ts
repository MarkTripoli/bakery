import { assertEquals } from "@std/assert";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repository = fileURLToPath(new URL("../../", import.meta.url));

async function gcHookWith(flags: string[]): Promise<string> {
  const out = await Deno.makeTempFile({ prefix: "bakery-gc-seen-" });
  await promisify(execFile)("node", [
    "scripts/node-test/run.mjs",
    ...flags,
    "tests/unit/fixtures/exposed-gc.fixture.ts",
  ], {
    cwd: repository,
    env: { ...process.env, BAKERY_FIXTURE_OUT: out },
  });
  return await readFile(out, "utf8");
}

Deno.test("the load lane's flag gives test processes the gc hook", async () => {
  assertEquals(await gcHookWith(["--expose-gc"]), "function");
  assertEquals(await gcHookWith([]), "undefined");
});
