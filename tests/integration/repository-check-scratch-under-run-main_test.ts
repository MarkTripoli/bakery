import { assertEquals } from "@std/assert";

const root = new URL("../../", import.meta.url);
const serverExec =
  new URL("apps/server/src/platform/server-exec.ts", root).href;

async function removedWithin(path: string, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    try {
      await Deno.lstat(path);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return true;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

Deno.test("the server started by run-main.sh gets a private, unique repository check folder each run and it is removed when the server stops", async () => {
  const layout = await Deno.makeTempDir({ prefix: "bakery-run-main-" });
  try {
    await Deno.mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await Deno.mkdir(`${layout}/apps/server/src`, { recursive: true });
    await Deno.copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await Deno.writeTextFile(
      `${layout}/apps/server/src/main.ts`,
      `import { makeRepositoryCheckDirectory } from "${serverExec}";
const first = await makeRepositoryCheckDirectory();
const second = await makeRepositoryCheckDirectory();
const mode = ((await Deno.lstat(first)).mode ?? 0) & 0o777;
await Deno.writeTextFile(\`\${first}/config\`, "probe");
await Deno.realPath(first);
await Deno.remove(first, { recursive: true });
await Deno.remove(second, { recursive: true });
console.log(Deno.env.get("TMPDIR"));
console.log(first !== second && mode === 0o700 ? "private and unique" : "shared or open");
`,
    );
    const output = await new Deno.Command("bash", {
      args: ["scripts/run-main.sh"],
      cwd: `${layout}/apps/server`,
      clearEnv: true,
      env: {
        PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
        HOME: Deno.env.get("HOME") ?? "/nonexistent",
        ...(Deno.env.get("DENO_DIR")
          ? { DENO_DIR: Deno.env.get("DENO_DIR")! }
          : {}),
      },
      stdout: "piped",
      stderr: "piped",
    }).output();
    const [parent, verdict] = new TextDecoder().decode(output.stdout).trim()
      .split("\n");
    const said = verdict + new TextDecoder().decode(output.stderr).trim();
    assertEquals([output.code, said], [0, "private and unique"]);
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await Deno.remove(layout, { recursive: true });
  }
});
