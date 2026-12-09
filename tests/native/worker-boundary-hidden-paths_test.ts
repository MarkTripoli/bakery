import { test } from "node:test";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
} from "../helpers/assert.ts";
import { nodeDirectory } from "../helpers/node-directory.ts";

const workerRoot = new URL("../../apps/worker/", import.meta.url).pathname;

const classes: Record<string, string[]> = {
  "home and credential folders": ["/home", "/root"],
  "host secret and env folders": [
    "/etc/bakery",
    "/run/secrets",
    "/run/user",
  ],
  "other services' data and release staging": [
    "/var/lib/bakery",
    "/opt/bakery",
    "/var/lib/docker",
    "/var/lib/containers",
    "/var/lib/postgresql",
  ],
  "control sockets": [
    "/run",
    "/var/run",
    "/run/docker.sock",
    "/run/bakery-caddy",
  ],
  "scratch left by other runs and mounted media": [
    "/var/tmp",
    "/mnt",
    "/media",
    "/srv",
  ],
};

function plan(
  stateDir: string,
  path = `${nodeDirectory}:/usr/bin:/bin`,
): string[] {
  const output = spawnSync("/usr/bin/bash", [
    "scripts/run-worker.sh",
    "--print-plan",
  ], {
    cwd: workerRoot,
    env: {
      PATH: path,
      HOME: stateDir,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(stateDir, "state"),
      BAKERY_WORKER_CAPABILITIES: "git",
      BAKERY_WORKER_AGENT_WORKSPACE: join(stateDir, "workspace"),
    },
    encoding: "utf8",
  });
  assertEquals(output.status, 0, output.stderr);
  return output.stdout.trimEnd().split("\n").slice(2);
}

function visibleInside(argv: string[], path: string): string[] {
  const separator = argv.indexOf("--");
  const [launcher, ...flags] = argv.slice(0, separator);
  const run = spawnSync(
    launcher!,
    [...flags, "--", "/usr/bin/find", path, "-mindepth", "1", "-maxdepth", "1"],
    { env: {}, encoding: "utf8" },
  );
  return run.stdout.split("\n").filter((line) => line !== "");
}

for (const [name, paths] of Object.entries(classes)) {
  test(`the worker boundary hides ${name}`, () => {
    const scratch = mkdtempSync(join(tmpdir(), "bakery-hidden-"));
    try {
      const argv = plan(scratch);
      const hidden = argv.flatMap((argument, index) =>
        argv[index - 1] === "--hide" ? [argument] : []
      );
      const granted = argv.flatMap((argument, index) =>
        argv[index - 1] === "--ro" || argv[index - 1] === "--rw"
          ? [argument]
          : []
      );
      for (const path of paths) {
        assert(hidden.includes(path), `${path} is not hidden`);
        if (!existsSync(path)) continue;
        const unexplained = visibleInside(argv, path).filter((entry) =>
          !hidden.includes(entry) &&
          !granted.some((mount) =>
            mount === entry || mount.startsWith(`${entry}/`)
          )
        );
        assertEquals(
          unexplained,
          [],
          `${path} still lists entries nobody bound`,
        );
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

test("the worker boundary shows the worker a fixed host name, not the host's", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-hostname-"));
  try {
    const argv = plan(scratch);
    const separator = argv.indexOf("--");
    const [launcher, ...flags] = argv.slice(0, separator);
    const run = spawnSync(
      launcher!,
      [...flags, "--", "/usr/bin/cat", "/proc/sys/kernel/hostname"],
      { env: {}, encoding: "utf8" },
    );
    assertEquals(run.status, 0, run.stderr);
    assertEquals(run.stdout.trim(), "bakery-worker");
    assertNotEquals(run.stdout.trim(), hostname());
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

function nodeUnderHiddenFolder(scratch: string): string {
  const bin = join(scratch, "node-24", "bin");
  const modules = join(scratch, "node-24", "lib", "node_modules");
  mkdirSync(bin, { recursive: true });
  copyFileSync(process.execPath, join(bin, "node"));
  cpSync(
    join(dirname(dirname(process.execPath)), "lib", "node_modules", "corepack"),
    join(modules, "corepack"),
    { recursive: true },
  );
  symlinkSync(
    "../lib/node_modules/corepack/dist/corepack.js",
    join(bin, "corepack"),
  );
  mkdirSync(join(modules, "agent"), { recursive: true });
  writeFileSync(join(modules, "agent", "cli.js"), "#!/usr/bin/env node\n", {
    mode: 0o755,
  });
  symlinkSync("../lib/node_modules/agent/cli.js", join(bin, "claude"));
  writeFileSync(join(bin, "private-notes"), "not a package tool\n");
  mkdirSync(join(scratch, "workspace"));
  symlinkSync(join(scratch, "node-24"), join(scratch, "current"));
  return bin;
}

function runInside(
  scratch: string,
  bin: string,
  script: string,
): SpawnSyncReturns<string> {
  const argv = plan(
    scratch,
    `${join(scratch, "current", "bin")}:/usr/bin:/bin`,
  );
  const separator = argv.indexOf("--");
  assertEquals(argv[separator + 1], join(bin, "node"));
  const [launcher, ...flags] = argv.slice(0, separator);
  return spawnSync(launcher!, [...flags, "--", "/bin/sh", "-c", script], {
    env: { PATH: `${bin}:/usr/bin:/bin` },
    encoding: "utf8",
  });
}

test("a node under a hidden folder still brings its package tools along", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-node-tools-"));
  try {
    const bin = nodeUnderHiddenFolder(scratch);
    const run = runInside(
      scratch,
      bin,
      `corepack --version && ${join(bin, "claude")} && test ! -e ${
        join(bin, "private-notes")
      }`,
    );
    assertEquals(run.status, 0, run.stderr);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a script that calls pnpm finds it through corepack beside node", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-nested-pnpm-"));
  try {
    const bin = nodeUnderHiddenFolder(scratch);
    const run = runInside(
      scratch,
      bin,
      "command -v pnpm; corepack --version; pnpm --version 2>&1; true",
    );
    assertEquals(run.status, 0, run.stderr);
    const [found, corepackVersion, ...pnpmOutput] = run.stdout.trim().split(
      "\n",
    );
    assertEquals(found, join(bin, "pnpm"));
    assertNotEquals(pnpmOutput[0], corepackVersion);
    assertMatch(pnpmOutput.join("\n"), /pnpm|^\d+\.\d+\.\d+/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
