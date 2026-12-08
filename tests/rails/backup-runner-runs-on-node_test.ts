import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFile, rm, writeFile, mkdtemp } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { test } from "node:test";

const runtime = await readFile(
  new URL("../../scripts/deploy/runtime.sh", import.meta.url),
  "utf8",
);

function backupRunnerCase(): string[] {
  const start = runtime.indexOf("\n  backup-runner)\n");
  assert(start >= 0, "runtime.sh has no backup-runner action");
  const end = runtime.indexOf("\n    ;;", start);
  return runtime.slice(start, end).split("\n").map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function execTokens(lines: string[]): string[] {
  const line = lines.find((l) => l.startsWith("exec "));
  assert(line !== undefined, "the backup-runner action execs nothing");
  return line.split(" ").map((token) => token.replace(/^"(.*)"$/, "$1"));
}

test("the backup runner runs on node --permission, not deno", () => {
  const lines = backupRunnerCase();
  const tokens = execTokens(lines);
  assertEquals(tokens.slice(0, 3), ["exec", "node", "--permission"]);
  assertEquals(tokens.at(-1), "../../scripts/deploy/backup-runner.ts");
  assert(!lines.some((line) => /\bdeno\b|DENO_DIR/.test(line)));
});

test("the backup runner reads and writes only what it did under deno", () => {
  const tokens = execTokens(backupRunnerCase());
  const grants = (flag: string) =>
    tokens.filter((t) => t.startsWith(flag + "=")).map((t) =>
      t.slice(flag.length + 1)
    );
  assertEquals(grants("--allow-fs-read"), [
    "$release/scripts/deploy/backup-runner.ts",
    "$release/scripts/deploy/backup-runner",
    "$release/apps/server",
    "$release/node_modules",
    "/var/lib/bakery/backups",
    "/var/lib/bakery/wal-spool",
    "/etc/bakery/backup.env",
  ]);
  assertEquals(grants("--allow-fs-write"), [
    "/var/lib/bakery/backups",
    "/var/lib/bakery/wal-spool",
  ]);
  assert(tokens.includes("--allow-child-process"));
  assert(!tokens.some((t) => t.startsWith("--allow-addons")));
  assert(!tokens.some((t) => t.startsWith("--allow-worker")));
  assert(!tokens.some((t) => t.startsWith("--allow-wasi")));
});

test("the backup runner stops with exit 69 before exec when node is missing", () => {
  const lines = backupRunnerCase();
  const check = lines.findIndex((line) =>
    line ===
      'command -v node > /dev/null || { echo "backup runner needs node" >&2; exit 69; }'
  );
  const exec = lines.findIndex((line) => line.startsWith("exec "));
  assert(check >= 0, "no fail-closed node check");
  assert(check < exec);
});

test("the backup runner resolves the release before granting reads under it", () => {
  const lines = backupRunnerCase();
  const resolved = lines.indexOf('release=$(readlink -f "$root/background")');
  assert(resolved >= 0);
  assert(resolved < lines.findIndex((line) => line.startsWith("exec ")));
  assert(lines.includes('cd "$release/apps/server"'));
});

async function versionGate(nodeMajor: string): Promise<number> {
  const runtime = await readFile("scripts/deploy/runtime.sh", "utf8");
  const gate = runtime.split("\n").map((line) => line.trim()).find((line) =>
    line.includes("backup runner needs node 24 or newer")
  );
  if (!gate) throw new Error("runtime.sh has no Node version gate");
  const bin = await mkdtemp(join(tmpdir(), "bakery-node-gate-"));
  try {
    await writeFile(
      `${bin}/node`,
      `#!/bin/sh\necho ${nodeMajor}\n`,
      { mode: 0o755 },
    );
    const run = await commandOutput("/bin/bash", {
      args: ["-c", gate],
      env: { PATH: `${bin}:/usr/bin:/bin` },
      clearEnv: true,
    });
    return run.code;
  } finally {
    await rm(bin, { recursive: true });
  }
}

test("the backup runner refuses a Node older than 24 with exit 69", async () => {
  assertEquals(await versionGate("22"), 69);
  assertEquals(await versionGate("garbage"), 69);
  assertEquals(await versionGate("24"), 0);
  assertEquals(await versionGate("25"), 0);
});
