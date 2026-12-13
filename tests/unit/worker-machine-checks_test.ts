import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  dfFreeBytes,
  MACHINE_CHECK_IDS,
  MACHINE_CHECK_VERSION,
  MACHINE_DISK_MIN_FREE_BYTES,
  type MachineCheckFacts,
  type MachineCheckProbes,
  machineChecks,
  parseDfAvailableBytes,
} from "../../apps/worker/src/machine-checks.ts";
import type { WorkerInventoryCheck } from "../../apps/worker/src/types.ts";
import {
  chmod,
  rm,
  writeFile,
  readdir,
  mkdir,
  mkdtemp,
} from "node:fs/promises";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Issue 70: the worker reports the five machine checks the server requires,
 * each from a real local probe, each with a path-free reason.
 */

const NOW = new Date("2026-11-21T14:00:00.000Z");

function probes(free: number | null): MachineCheckProbes {
  return { freeBytes: () => Promise.resolve(free), now: () => NOW };
}

async function withState<T>(
  work: (facts: MachineCheckFacts, directory: string) => Promise<T>,
  mode = 0o700,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-machine-check-"));
  try {
    await chmod(directory, mode);
    return await work({
      stateDir: directory,
      spoolPath: `${directory}/spool.json`,
      stopping: false,
      homeDir: null,
      uid: process.getuid?.() ?? null,
    }, directory);
  } finally {
    await chmod(directory, 0o700).catch(() => undefined);
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

const byId = (checks: readonly WorkerInventoryCheck[]) =>
  Object.fromEntries(checks.map((check) => [check.checkId, check]));

test("a healthy machine reports all five checks as passing, in the server's order", () =>
  withState(async (facts) => {
    const checks = await machineChecks(facts, probes(10 * 1024 ** 3));
    assertEquals(checks.map((c) => c.checkId), [...MACHINE_CHECK_IDS]);
    for (const check of checks) {
      assertEquals(check.status, "pass", check.checkId);
      assertEquals(check.checkVersion, MACHINE_CHECK_VERSION);
      assertEquals(check.observedAt, NOW.toISOString());
      assertEquals("reason" in check, false, "a pass carries no reason");
    }
  }));

test("free disk at the minimum passes, one byte below fails, and an unreadable disk is unknown", () =>
  withState(async (facts) => {
    const at = byId(
      await machineChecks(facts, probes(MACHINE_DISK_MIN_FREE_BYTES)),
    );
    assertEquals(at.disk_threshold.status, "pass");
    const below = byId(
      await machineChecks(facts, probes(MACHINE_DISK_MIN_FREE_BYTES - 1)),
    );
    assertEquals(below.disk_threshold.status, "fail");
    assertEquals(below.disk_threshold.reason, "disk_space_low");
    const unknown = byId(await machineChecks(facts, probes(null)));
    assertEquals(unknown.disk_threshold.status, "unknown");
    assertEquals(unknown.disk_threshold.reason, "disk_probe_failed");
    // The other four are unaffected by the disk.
    for (const id of MACHINE_CHECK_IDS) {
      if (id !== "disk_threshold") assertEquals(unknown[id].status, "pass", id);
    }
  }));

test("a state directory open to other users fails credential isolation", () =>
  withState(async (facts) => {
    const checks = byId(await machineChecks(facts, probes(2 ** 40)));
    assertEquals(checks.credential_isolation.status, "pass");
  }).then(() =>
    withState(async (facts) => {
      const checks = byId(await machineChecks(facts, probes(2 ** 40)));
      assertEquals(checks.credential_isolation.status, "fail");
      assertEquals(
        checks.credential_isolation.reason,
        "state_dir_not_private",
      );
      assertFalse(
        (checks.credential_isolation.reason ?? "").includes(facts.stateDir),
      );
    }, 0o750)
  ));

test("a state directory that is the user's home fails credential isolation", () =>
  withState(async (facts, directory) => {
    const checks = byId(
      await machineChecks({ ...facts, homeDir: directory }, probes(2 ** 40)),
    );
    assertEquals(checks.credential_isolation.status, "fail");
    assertEquals(checks.credential_isolation.reason, "state_dir_is_home");
  }));

test("a state directory owned by another user fails credential isolation", () =>
  withState(async (facts) => {
    const owner = facts.uid;
    if (owner === null) return;
    const checks = byId(
      await machineChecks({ ...facts, uid: owner + 1 }, probes(2 ** 40)),
    );
    assertEquals(checks.credential_isolation.status, "fail");
    assertEquals(checks.credential_isolation.reason, "state_dir_not_owned");
    // A platform with no user id cannot say who owns it: ownership is skipped.
    const unknownUser = byId(
      await machineChecks({ ...facts, uid: null }, probes(2 ** 40)),
    );
    assertEquals(unknownUser.credential_isolation.status, "pass");
  }));

test("a missing state directory fails credential isolation with a fixed reason", () =>
  withState(async (facts) => {
    const checks = byId(
      await machineChecks(
        { ...facts, stateDir: `${facts.stateDir}/absent` },
        probes(2 ** 40),
      ),
    );
    assertEquals(checks.credential_isolation.status, "fail");
    assertEquals(checks.credential_isolation.reason, "state_dir_unreadable");
  }));

test("spool access probes a real write, leaves nothing behind and uses an existing spool file", () =>
  withState(async (facts, directory) => {
    await writeFile(facts.spoolPath, "[]");
    const checks = byId(await machineChecks(facts, probes(2 ** 40)));
    assertEquals(checks.spool_access.status, "pass");
    const left = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      left.push(entry.name);
    }
    assertEquals(left, ["spool.json"], "the probe file is removed");
  }));

test("spool access fails when the spool directory cannot be written, or the spool is not a file", async () => {
  if (process.getuid?.() !== 0) {
    await withState(async (facts, directory) => {
      await chmod(directory, 0o500);
      const checks = byId(await machineChecks(facts, probes(2 ** 40)));
      assertEquals(checks.spool_access.status, "fail");
      assertEquals(checks.spool_access.reason, "spool_not_writable");
      assertFalse((checks.spool_access.reason ?? "").includes(directory));
    });
  }
  await withState(async (facts) => {
    await mkdir(facts.spoolPath);
    const checks = byId(await machineChecks(facts, probes(2 ** 40)));
    assertEquals(checks.spool_access.status, "fail");
    assertEquals(checks.spool_access.reason, "spool_not_a_file");
  });
});

test("a stopping supervisor reports itself unhealthy", () =>
  withState(async (facts) => {
    const checks = byId(
      await machineChecks({ ...facts, stopping: true }, probes(2 ** 40)),
    );
    assertEquals(checks.supervisor_health.status, "fail");
    assertEquals(checks.supervisor_health.reason, "supervisor_stopping");
  }));

test("df output is read as available kibibytes, and anything else is refused", () => {
  const output =
    "Filesystem     1024-blocks      Used Available Capacity Mounted on\n" +
    "/dev/sda1        102400000  50000000  52400000      49% /\n";
  assertEquals(parseDfAvailableBytes(output), 52_400_000 * 1024);
  assertEquals(parseDfAvailableBytes(""), null);
  assertEquals(parseDfAvailableBytes("only one line"), null);
  assertEquals(
    parseDfAvailableBytes("h\n/dev/x 1 2 notanumber 49% /"),
    null,
  );
  assertEquals(parseDfAvailableBytes("h\n/dev/x 1 2 -5 49% /"), null);
  // A device name with a space still yields the Available column, not Used.
  assertEquals(
    parseDfAvailableBytes("h\n//srv/my share 1000 600 400 60% /mnt"),
    400 * 1024,
  );
  // So does a mount point with a space.
  assertEquals(
    parseDfAvailableBytes("h\n/dev/x 1000 600 400 60% /mnt/my disk"),
    400 * 1024,
  );
});

function mayStart(program: string): boolean {
  try {
    spawnSync(program, ["-Pk", "--", process.cwd()], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("df is read when it may run, and an unavailable df makes the check unknown rather than throwing", async () => {
  const mayRun = mayStart("/usr/bin/df");
  const free = await dfFreeBytes(process.cwd());
  if (mayRun) {
    // Lanes that may spawn it read the host's real free space.
    assert(free !== null && free > 0, "the host has some free space");
    assertEquals(await dfFreeBytes("/nonexistent/bakery-df-probe"), null);
  } else {
    // The unit lane names what it may spawn and does not list df: the probe
    // answers null, which the disk check reports as unknown.
    assertEquals(free, null);
  }
});
