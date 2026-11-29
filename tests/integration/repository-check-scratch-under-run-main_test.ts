import { assertEquals } from "@std/assert";

const root = new URL("../../", import.meta.url);
const serverExec =
  new URL("apps/server/src/platform/server-exec.ts", root).href;

Deno.test("the server started by run-main.sh can make and remove a repository check folder", async () => {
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
const directory = await makeRepositoryCheckDirectory();
await Deno.writeTextFile(\`\${directory}/config\`, "probe");
await Deno.realPath(directory);
await Deno.remove(directory, { recursive: true });
console.log("made and removed");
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
    assertEquals([output.code, said], [0, "made and removed"]);
  } finally {
    await Deno.remove(layout, { recursive: true });
  }
});
