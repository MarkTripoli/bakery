import { assertEquals, assertThrows } from "@std/assert";
import {
  runScript,
  scriptCommand,
} from "../../apps/web/tests/helpers/script-runner.ts";
import { writeFile, rm } from "node:fs/promises";

async function withScript(
  source: string,
  run: (script: string) => void,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "bakery-script-runner-" });
  const script = `${dir}/probe.ts`;
  try {
    await writeFile(script, source);
    run(script);
  } finally {
    await rm(dir, { recursive: true });
  }
}

Deno.test("runScript passes arguments and extra environment to the script", async () => {
  await withScript(
    "console.log(JSON.stringify({ args: process.argv.slice(2), seed: process.env.WEB_SCRIPT_RUNNER_PROBE }));",
    (script) => {
      const output = runScript(script, ["a@example.test", "--flag"], {
        env: { WEB_SCRIPT_RUNNER_PROBE: "set" },
      });
      assertEquals(JSON.parse(output.trim()), {
        args: ["a@example.test", "--flag"],
        seed: "set",
      });
    },
  );
});

Deno.test("runScript throws when the script exits non-zero", async () => {
  await withScript("process.exit(3);", (script) => {
    assertThrows(() => runScript(script));
  });
});

Deno.test("scriptCommand puts the script and its arguments last", () => {
  const command = scriptCommand("seed.ts", ["x"]);
  assertEquals(command.command, "node");
  assertEquals(command.args.slice(-2), ["seed.ts", "x"]);
});
