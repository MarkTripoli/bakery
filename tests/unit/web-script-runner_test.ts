import { assertEquals, assertThrows } from "@std/assert";
import {
  runScript,
  scriptCommand,
} from "../../apps/web/tests/helpers/script-runner.ts";

async function withScript(
  source: string,
  run: (script: string) => void,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "bakery-script-runner-" });
  const script = `${dir}/probe.ts`;
  try {
    await Deno.writeTextFile(script, source);
    run(script);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("runScript passes arguments and extra environment to the script", async () => {
  await withScript(
    'console.log(JSON.stringify({ args: Deno.args, seed: Deno.env.get("WEB_SCRIPT_RUNNER_PROBE") }));',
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
  await withScript("Deno.exit(3);", (script) => {
    assertThrows(() => runScript(script));
  });
});

Deno.test("scriptCommand grants the host name only when asked", () => {
  const plain = scriptCommand("seed.ts", ["x"]);
  const named = scriptCommand("seed.ts", ["x"], { hostname: true });
  assertEquals(plain.args.includes("--allow-sys=hostname"), false);
  assertEquals(named.args.includes("--allow-sys=hostname"), true);
  assertEquals(plain.args.slice(-2), ["seed.ts", "x"]);
});
