import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runningGroupMembers,
  stopAfter,
  terminateProcessGroup,
} from "../e2e/helpers/process-group.ts";

test("owned teardown waits for children after the launcher exits", async () => {
  const signals: string[] = [];
  let pauses = 0;
  await terminateProcessGroup({
    signal: (name) => {
      signals.push(name);
      return Promise.resolve();
    },
    alive: () => Promise.resolve(pauses < 3),
    exited: Promise.resolve({ code: 0 }),
  }, () => {
    pauses++;
    return Promise.resolve();
  });
  assertEquals(signals, ["TERM"]);
  assertEquals(pauses, 3);
});

test("owned teardown escalates lingering children even when the launcher exited", async () => {
  const signals: string[] = [];
  let alive = true;
  let pauses = 0;
  await terminateProcessGroup({
    signal: (name) => {
      signals.push(name);
      if (name === "KILL") alive = false;
      return Promise.resolve();
    },
    alive: () => Promise.resolve(alive),
    exited: Promise.resolve({ code: 0 }),
  }, () => {
    pauses++;
    return Promise.resolve();
  });
  assertEquals(signals, ["TERM", "KILL"]);
  assertEquals(pauses, 100);
});

test("owned teardown fails closed when its process group survives escalation", async () => {
  const signals: string[] = [];
  await assertRejects(
    () =>
      terminateProcessGroup({
        signal: (name) => {
          signals.push(name);
          return Promise.resolve();
        },
        alive: () => Promise.resolve(true),
        members: () => Promise.resolve("42 1 42 Z vite"),
        exited: Promise.resolve({ code: 0 }),
      }, () => Promise.resolve()),
    Error,
    "OWNED_PROCESS_GROUP_NOT_CLEANED\n42 1 42 Z vite",
  );
  assertEquals(signals, ["TERM", "KILL"]);
});

test("a failing cleanup does not replace the test's own error", async () => {
  const stop = () => Promise.reject(new Error("CLEANUP_FAILED"));
  assertEquals(await stopAfter(true, stop), undefined);
  await assertRejects(() => stopAfter(false, stop), Error, "CLEANUP_FAILED");
});

test("owned teardown still awaits the launcher exit after its group drains", async () => {
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  let groupDrained = false;
  let cleanupFinished = false;
  const cleanup = terminateProcessGroup({
    signal: () => Promise.resolve(),
    alive: () => {
      groupDrained = true;
      return Promise.resolve(false);
    },
    exited,
  }).then(() => {
    cleanupFinished = true;
  });
  try {
    // A new event-loop turn drains the helper's already-resolved awaits.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assertEquals(groupDrained, true);
    assertEquals(cleanupFinished, false);
  } finally {
    resolveExit();
    await cleanup;
  }
  assertEquals(cleanupFinished, true);
});
test("a zombie left in the group does not count as running", () => {
  const root = mkdtempSync(join(tmpdir(), "proc-"));
  try {
    const stat = (pid: number, comm: string, state: string, group: number) => {
      mkdirSync(join(root, String(pid)));
      writeFileSync(
        join(root, String(pid), "stat"),
        `${pid} (${comm}) ${state} 1 ${group} ${group} 0 -1`,
      );
    };
    stat(500, "vite (preview)", "Z", 500);
    stat(501, "node", "Z", 500);
    stat(600, "other", "S", 600);
    assertEquals(runningGroupMembers(500, root), 0);
    stat(502, "esbuild", "S", 500);
    assertEquals(runningGroupMembers(500, root), 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("without a proc tree the member count is unknown", () => {
  assertEquals(runningGroupMembers(1, "/nonexistent-proc-root"), undefined);
});
