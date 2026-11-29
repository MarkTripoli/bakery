import { assertEquals } from "@std/assert";

const root = new URL("../../", import.meta.url);
const serverExec =
  new URL("apps/server/src/platform/server-exec.ts", root).href;

Deno.test("the server started by run-main.sh gets a private, unique repository check folder each run", async () => {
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
    const said = new TextDecoder().decode(output.stdout).trim() +
      new TextDecoder().decode(output.stderr).trim();
    assertEquals([output.code, said], [0, "private and unique"]);
  } finally {
    await Deno.remove(layout, { recursive: true });
  }
});
