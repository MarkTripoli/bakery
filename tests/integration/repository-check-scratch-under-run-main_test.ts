import { assertEquals } from "@std/assert";

const root = new URL("../../", import.meta.url);

async function removedWithin(path: string, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  do {
    try {
      await Deno.lstat(path);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return true;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  return false;
}

async function runMain(layout: string, temporary: string) {
  return await new Deno.Command("bash", {
    args: ["scripts/run-main.sh"],
    cwd: `${layout}/apps/server`,
    clearEnv: true,
    env: {
      PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
      HOME: Deno.env.get("HOME") ?? "/nonexistent",
      TMPDIR: temporary,
      ...(Deno.env.get("DENO_DIR")
        ? { DENO_DIR: Deno.env.get("DENO_DIR")! }
        : {}),
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
}

function withoutChildProcessWarning(stderr: string): string {
  return stderr.split("\n").filter((line) =>
    !line.includes(
      "[PERM0002] SecurityWarning: The flag --allow-child-process",
    ) &&
    !line.startsWith("(Use `node --trace-warnings ...`")
  ).join("\n").trim();
}

async function deadPid(): Promise<number> {
  const child = new Deno.Command("true").spawn();
  await child.status;
  return child.pid;
}

async function copyServerExec(layout: string) {
  for (
    const path of [
      "apps/server/src/platform/server-exec.ts",
      "packages/config/src/process.ts",
    ]
  ) {
    await Deno.mkdir(`${layout}/${path.slice(0, path.lastIndexOf("/"))}`, {
      recursive: true,
    });
    await Deno.copyFile(new URL(path, root), `${layout}/${path}`);
  }
  await Deno.writeTextFile(
    `${layout}/package.json`,
    JSON.stringify({
      name: "@bakery/config",
      type: "module",
      exports: { "./process": "./packages/config/src/process.ts" },
    }),
  );
}

async function copyExecBoundary(layout: string) {
  for (
    const path of [
      "infra/exec-boundary/launch.sh",
      "infra/server-exec/broker.mjs",
    ]
  ) {
    await Deno.mkdir(`${layout}/${path.slice(0, path.lastIndexOf("/"))}`, {
      recursive: true,
    });
    await Deno.copyFile(new URL(path, root), `${layout}/${path}`);
    await Deno.chmod(`${layout}/${path}`, 0o755);
  }
}

Deno.test("run-main.sh removes a check folder left by a server that was killed with its watcher, and keeps one whose server still runs", async () => {
  const layout = await Deno.makeTempDir({ prefix: "bakery-run-main-" });
  const temporary = await Deno.makeTempDir({ prefix: "brm-" });
  try {
    await Deno.mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await Deno.mkdir(`${layout}/apps/server/src`, { recursive: true });
    await Deno.copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await Deno.writeTextFile(
      `${layout}/apps/server/src/main.ts`,
      'import process from "node:process";\nconsole.log(process.env.TMPDIR);\n',
    );
    const base = `${temporary}/bakery-repository-checks-${Deno.uid()}`;
    await Deno.mkdir(base, { mode: 0o700 });
    const killed = `${base}/run-${await deadPid()}.leftover`;
    const live = `${base}/run-${Deno.pid}.running`;
    await Deno.mkdir(`${killed}/bakery-repository-check-x`, {
      recursive: true,
    });
    await Deno.writeTextFile(
      `${killed}/bakery-repository-check-x/config`,
      "probe",
    );
    await Deno.mkdir(live);
    const output = await runMain(layout, temporary);
    const parent = new TextDecoder().decode(output.stdout).trim();
    assertEquals(
      [output.code, parent.startsWith(`${base}/run-`)],
      [0, true],
      new TextDecoder().decode(output.stderr),
    );
    assertEquals(await removedWithin(killed, 0), true);
    assertEquals((await Deno.lstat(live)).isDirectory, true);
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await Deno.remove(layout, { recursive: true });
    await Deno.remove(temporary, { recursive: true });
  }
});

Deno.test("the server started by run-main.sh gets a private, unique repository check folder each run and it is removed when the server stops", async () => {
  const layout = await Deno.makeTempDir({ prefix: "bakery-run-main-" });
  try {
    await Deno.mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await Deno.mkdir(`${layout}/apps/server/src`, { recursive: true });
    await Deno.copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await copyServerExec(layout);
    await Deno.writeTextFile(
      `${layout}/apps/server/src/main.ts`,
      `import { lstat, realpath, rm, writeFile } from "node:fs/promises";
import process from "node:process";
import { makeRepositoryCheckDirectory } from "./platform/server-exec.ts";
const first = await makeRepositoryCheckDirectory();
const second = await makeRepositoryCheckDirectory();
const mode = (await lstat(first)).mode & 0o777;
await writeFile(\`\${first}/config\`, "probe");
await realpath(first);
await rm(first, { recursive: true });
await rm(second, { recursive: true });
console.log(process.env.TMPDIR);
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
    const said = verdict + withoutChildProcessWarning(
      new TextDecoder().decode(output.stderr),
    );
    assertEquals([output.code, said], [0, "private and unique"]);
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await Deno.remove(layout, { recursive: true });
  }
});

Deno.test("the check folder is removed when every process of the server's group is told to stop, as systemctl stop does", async () => {
  const layout = await Deno.makeTempDir({ prefix: "bakery-run-main-" });
  const temporary = await Deno.makeTempDir({ prefix: "brm-" });
  try {
    await Deno.mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await Deno.mkdir(`${layout}/apps/server/src`, { recursive: true });
    await Deno.copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await Deno.writeTextFile(
      `${layout}/apps/server/src/main.ts`,
      'import process from "node:process";\nconsole.log(process.env.TMPDIR);\nawait new Promise(() => setInterval(() => {}, 1000));\n',
    );
    const server = new Deno.Command("setsid", {
      args: ["bash", "scripts/run-main.sh"],
      cwd: `${layout}/apps/server`,
      clearEnv: true,
      env: {
        PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
        HOME: Deno.env.get("HOME") ?? "/nonexistent",
        TMPDIR: temporary,
        ...(Deno.env.get("DENO_DIR")
          ? { DENO_DIR: Deno.env.get("DENO_DIR")! }
          : {}),
      },
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const reader = server.stdout.getReader();
    let printed = "";
    while (!printed.includes("\n")) {
      const next = await reader.read();
      if (next.done) break;
      printed += new TextDecoder().decode(next.value);
    }
    reader.releaseLock();
    const parent = printed.trim();
    assertEquals((await Deno.lstat(parent)).isDirectory, true);
    await new Deno.Command("kill", {
      args: ["-TERM", "--", `-${server.pid}`],
    }).output();
    await server.status;
    await server.stdout.cancel();
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await Deno.remove(layout, { recursive: true });
    await Deno.remove(temporary, { recursive: true });
  }
});
