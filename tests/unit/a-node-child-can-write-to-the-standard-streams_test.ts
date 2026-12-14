import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import { nodeEvalArgs } from "../helpers/node-child.ts";

const relayUrl = new URL("../e2e/helpers/relay.ts", import.meta.url).href;

function evaluate(source: string) {
  const result = spawnSync("node", nodeEvalArgs(source), { encoding: "utf8" });
  assert(result.status === 0, result.stderr);
  return result;
}

test("relay prints a child stream and keeps a copy", () => {
  const result = evaluate(`
    import { relay } from "${relayUrl}";
    const copy = await relay(new Blob(["relayed\\n"]).stream());
    process.stderr.write("copy:" + copy);
  `);
  assertEquals(result.stdout, "relayed\n");
  assertEquals(result.stderr, "copy:relayed\n");
});

test("a stream pipes into stdout and stderr more than once", () => {
  const result = evaluate(`
    import { Writable } from "node:stream";
    for (const line of ["first\\n", "second\\n"]) {
      for (const sink of [Writable.toWeb(process.stdout), Writable.toWeb(process.stderr)]) {
        await new Blob([line]).stream().pipeTo(sink, { preventClose: true });
      }
    }
  `);
  assertEquals(result.stdout, "first\nsecond\n");
  assertEquals(result.stderr, "first\nsecond\n");
});
