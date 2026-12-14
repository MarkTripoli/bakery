import { test } from "node:test";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import process from "node:process";
import { commandOutput } from "../helpers/command-output.ts";
import { spawnChild } from "../../scripts/ci/run-command.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertEquals } from "../helpers/assert.ts";

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

const root = new URL("../../", import.meta.url);

async function removedWithin(path: string, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  do {
    try {
      await lstat(path);
    } catch (error) {
      if (isNotFound(error)) return true;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  return false;
}

async function runMain(layout: string, temporary: string) {
  return await commandOutput("bash", {
    args: ["scripts/run-main.sh"],
    cwd: `${layout}/apps/server`,
    clearEnv: true,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "/nonexistent",
      TMPDIR: temporary,
      ...(process.env.DENO_DIR ? { DENO_DIR: process.env.DENO_DIR } : {}),
    },
  });
}

async function deadPid(): Promise<number> {
  const child = spawnChild("true", []);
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
    await mkdir(`${layout}/${path.slice(0, path.lastIndexOf("/"))}`, {
      recursive: true,
    });
    await copyFile(new URL(path, root), `${layout}/${path}`);
  }
  await writeFile(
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
      "infra/server-exec/git.mjs",
      "infra/server-exec/plugin-typecheck.mjs",
      "infra/server-exec/repository-ancestors.mjs",
    ]
  ) {
    await mkdir(`${layout}/${path.slice(0, path.lastIndexOf("/"))}`, {
      recursive: true,
    });
    await copyFile(new URL(path, root), `${layout}/${path}`);
    await chmod(`${layout}/${path}`, 0o755);
  }
}

test("run-main.sh removes a check folder left by a server that was killed with its watcher, and keeps one whose server still runs", async () => {
  const layout = await mkdtemp(join(tmpdir(), "bakery-run-main-"));
  const temporary = await mkdtemp(join(tmpdir(), "brm-"));
  try {
    await mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await mkdir(`${layout}/apps/server/src`, { recursive: true });
    await copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await writeFile(
      `${layout}/apps/server/src/main.ts`,
      'import process from "node:process";\nconsole.log(process.env.TMPDIR);\n',
    );
    const base = `${temporary}/bakery-repository-checks-${process.getuid!()}`;
    await mkdir(base, { mode: 0o700 });
    const killed = `${base}/run-${await deadPid()}.leftover`;
    const live = `${base}/run-${process.pid}.running`;
    await mkdir(`${killed}/bakery-repository-check-x`, {
      recursive: true,
    });
    await writeFile(
      `${killed}/bakery-repository-check-x/config`,
      "probe",
    );
    await mkdir(live);
    const output = await runMain(layout, temporary);
    const parent = new TextDecoder().decode(output.stdout).trim();
    assertEquals(
      [output.code, parent.startsWith(`${base}/run-`)],
      [0, true],
      new TextDecoder().decode(output.stderr),
    );
    assertEquals(await removedWithin(killed, 0), true);
    assertEquals((await lstat(live)).isDirectory(), true);
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await rm(layout, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the server started by run-main.sh gets a private, unique repository check folder each run and it is removed when the server stops", async () => {
  const layout = await mkdtemp(join(tmpdir(), "bakery-run-main-"));
  try {
    await mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await mkdir(`${layout}/apps/server/src`, { recursive: true });
    await copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await copyServerExec(layout);
    await writeFile(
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
    const output = await commandOutput("bash", {
      args: ["scripts/run-main.sh"],
      cwd: `${layout}/apps/server`,
      clearEnv: true,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/nonexistent",
        ...(process.env.DENO_DIR ? { DENO_DIR: process.env.DENO_DIR } : {}),
      },
    });
    const [parent, verdict] = new TextDecoder().decode(output.stdout).trim()
      .split("\n");
    const said = verdict + new TextDecoder().decode(output.stderr).trim();
    assertEquals([output.code, said], [0, "private and unique"]);
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await rm(layout, { recursive: true, force: true });
  }
});

test("the check folder is removed when every process of the server's group is told to stop, as systemctl stop does", async () => {
  const layout = await mkdtemp(join(tmpdir(), "bakery-run-main-"));
  const temporary = await mkdtemp(join(tmpdir(), "brm-"));
  try {
    await mkdir(`${layout}/apps/server/scripts`, { recursive: true });
    await mkdir(`${layout}/apps/server/src`, { recursive: true });
    await copyFile(
      new URL("apps/server/scripts/run-main.sh", root),
      `${layout}/apps/server/scripts/run-main.sh`,
    );
    await copyExecBoundary(layout);
    await writeFile(
      `${layout}/apps/server/src/main.ts`,
      'import process from "node:process";\nconsole.log(process.env.TMPDIR);\nawait new Promise(() => setInterval(() => {}, 1000));\n',
    );
    const server = spawnChild("setsid", ["bash", "scripts/run-main.sh"], {
      cwd: `${layout}/apps/server`,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/nonexistent",
        TMPDIR: temporary,
        ...(process.env.DENO_DIR ? { DENO_DIR: process.env.DENO_DIR } : {}),
      },
      stderr: "ignore",
    });
    let printed = "";
    for await (const chunk of server.stdout ?? []) {
      printed += String(chunk);
      if (printed.includes("\n")) break;
    }
    const parent = printed.trim();
    assertEquals((await lstat(parent)).isDirectory(), true);
    await commandOutput("kill", { args: ["-TERM", "--", `-${server.pid}`] });
    await server.status;
    assertEquals(await removedWithin(parent, 10_000), true);
  } finally {
    await rm(layout, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
});
