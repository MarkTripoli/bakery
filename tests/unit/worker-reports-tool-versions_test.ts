import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { GitChild, GitSpawn } from "../../apps/worker/src/git-process.ts";
import {
  createToolchainInventory,
  installedGitVersion,
  TOOL_VERSION_REFRESH_MS,
  TOOLCHAIN_ADAPTER_VERSION,
} from "../../apps/worker/src/toolchain-inventory.ts";
import { softwareRows } from "../../apps/web/src/pages/machine-software.ts";

const OBSERVED_AT = "2026-12-22T10:00:00.000Z";
const text = (value: string) => new TextEncoder().encode(value);

function gitPrinting(stdout: string, code = 0) {
  const calls: Array<{ executable: string; args: string[] }> = [];
  const spawn: GitSpawn = (executable, options) => {
    calls.push({ executable, args: options.args });
    const child: GitChild = {
      kill: () => undefined,
      output: () =>
        Promise.resolve({ code, stdout: text(stdout), stderr: text("") }),
    };
    return child;
  };
  return { spawn, calls };
}

test("the worker reads its git version from git --version", async () => {
  const { spawn, calls } = gitPrinting("git version 2.34.1\n");
  assertEquals(await installedGitVersion(spawn, "/usr/bin/git"), "2.34.1");
  assertEquals(calls, [{ executable: "/usr/bin/git", args: ["--version"] }]);
});

test("a git that fails or cannot start reports no version", async () => {
  assertEquals(
    await installedGitVersion(gitPrinting("", 127).spawn, "/usr/bin/git"),
    null,
  );
  const missing: GitSpawn = () => {
    throw new Error("ENOENT");
  };
  assertEquals(await installedGitVersion(missing, "/usr/bin/git"), null);
});

test("a machine reports its git version as a toolchain component", async () => {
  const inventory = createToolchainInventory({
    readGitVersion: () => Promise.resolve("2.34.1"),
  });
  assertEquals(await inventory.inventoryComponents(OBSERVED_AT), [{
    componentKey: "git",
    kind: "toolchain",
    actualVersion: "2.34.1",
    installOwner: "external",
    adapterVersion: TOOLCHAIN_ADAPTER_VERSION,
    observedAt: OBSERVED_AT,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
  }]);
});

test("a machine without a readable git reports no toolchain component", async () => {
  const inventory = createToolchainInventory({
    readGitVersion: () => Promise.resolve(null),
  });
  assertEquals(await inventory.inventoryComponents(OBSERVED_AT), []);
});

test("the git version is read again only after the refresh interval", async () => {
  let reads = 0;
  let now = 0;
  const inventory = createToolchainInventory({
    readGitVersion: () => {
      reads += 1;
      return Promise.resolve(reads === 1 ? "2.34.1" : "2.55.0");
    },
    monotonicNow: () => now,
  });
  await inventory.inventoryComponents(OBSERVED_AT);
  now = TOOL_VERSION_REFRESH_MS - 1;
  const cached = await inventory.inventoryComponents(OBSERVED_AT);
  assertEquals(cached[0]?.actualVersion, "2.34.1");
  now = TOOL_VERSION_REFRESH_MS;
  const refreshed = await inventory.inventoryComponents(OBSERVED_AT);
  assertEquals(refreshed[0]?.actualVersion, "2.55.0");
  assertEquals(reads, 2);
});

test("the machine page lists the tool versions the machine reported", async () => {
  const inventory = createToolchainInventory({
    readGitVersion: () => Promise.resolve("2.34.1"),
  });
  const rows = softwareRows(await inventory.inventoryComponents(OBSERVED_AT));
  assertEquals(rows.map((row) => [row.name, row.kind, row.version]), [
    ["git", "toolchain", "2.34.1"],
  ]);
});
