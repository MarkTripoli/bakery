import { assert, assertEquals } from "@std/assert";

Deno.test("a skipped test in a passing file is printed with its name and file", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(
      `${dir}/skips_test.mjs`,
      [
        'import { test } from "node:test";',
        'test("passes", () => {});',
        'test("not run, HOST_LACKS_THING (the probe said no)", { skip: true }, () => {});',
        "",
      ].join("\n"),
    );
    const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
      .pathname;
    const result = await new Deno.Command("node", {
      args: [runner, "*_test.mjs"],
      cwd: dir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(result.stdout);
    assertEquals(result.code, 0, text);
    assert(
      /skipped in skips_test\.mjs: .*not run, HOST_LACKS_THING \(the probe said no\).*# SKIP/
        .test(text),
      text,
    );
    assert(text.includes("skipped 1"), text);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
