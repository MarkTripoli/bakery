import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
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

function plan(stateDir: string): string[] {
  const output = spawnSync("/usr/bin/bash", [
    "scripts/run-worker.sh",
    "--print-plan",
  ], {
    cwd: workerRoot,
    env: {
      PATH: `${nodeDirectory}:/usr/bin:/bin`,
      HOME: stateDir,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(stateDir, "state"),
      BAKERY_WORKER_CAPABILITIES: "git",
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
