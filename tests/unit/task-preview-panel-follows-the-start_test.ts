import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  exitCodeOf,
  lastLines,
  pollsWhileStarting,
  previewPanelOf,
  startFailureOf,
} from "../../apps/web/src/pages/task-tools/task-preview-state.ts";

const start = (over: Record<string, unknown> = {}) =>
  ({ status: "starting", failureCode: null, ...over }) as never;

const command = (over: Record<string, unknown> = {}) =>
  ({
    command: null,
    commandSource: "default",
    defaultCommand: "pnpm dev",
    defaultReadable: true,
    defaultObservedAt: "2026-12-01T12:00:00.000Z",
    port: null,
    ...over,
  }) as never;

const reads = (over: Record<string, unknown> = {}) => ({
  hasRepository: true,
  start: null,
  startFailed: false,
  command: command(),
  commandFailed: false,
  ...over,
});

test("a task with no repository has nothing to preview", () => {
  assertEquals(
    previewPanelOf(reads({ hasRepository: false })).kind,
    "noRepository",
  );
});

test("the panel waits for both reads before offering to start", () => {
  assertEquals(previewPanelOf(reads({ start: undefined })).kind, "loading");
  assertEquals(previewPanelOf(reads({ command: undefined })).kind, "loading");
  assertEquals(
    previewPanelOf(reads({ command: undefined, commandFailed: true })).kind,
    "loadFailed",
  );
  assertEquals(
    previewPanelOf(reads({ start: undefined, startFailed: true })).kind,
    "loadFailed",
  );
});

test("with no preview yet the panel offers the command in force", () => {
  assertEquals(previewPanelOf(reads()), { kind: "idle", command: "pnpm dev" });
  assertEquals(
    previewPanelOf(
      reads({
        command: command({ commandSource: "none", defaultCommand: null }),
      }),
    ),
    { kind: "noCommand", defaultRead: "read" },
  );
  assertEquals(
    previewPanelOf(
      reads({
        command: command({
          commandSource: "none",
          defaultCommand: null,
          defaultReadable: false,
        }),
      }),
    ),
    { kind: "noCommand", defaultRead: "unreadable" },
  );
  assertEquals(
    previewPanelOf(
      reads({
        command: command({
          commandSource: "none",
          defaultCommand: null,
          defaultReadable: false,
          defaultObservedAt: null,
        }),
      }),
    ),
    { kind: "noCommand", defaultRead: "unseen" },
  );
});

test("a started preview shows its own state, whatever the command read says", () => {
  assertEquals(
    previewPanelOf(reads({ start: start(), command: undefined })).kind,
    "starting",
  );
  assertEquals(
    previewPanelOf(reads({ start: start({ status: "ready" }) })).kind,
    "ready",
  );
});

test("a failed start is told apart by its failure code", () => {
  const failed = (failureCode: string | null) =>
    previewPanelOf(reads({ start: start({ status: "failed", failureCode }) }))
      .kind;
  assertEquals(failed("machine_offline"), "offline");
  assertEquals(failed("port_not_found"), "portNotFound");
  assertEquals(failed("command_exited"), "exited");
  assertEquals(failed("start_timeout"), "failed");
  assertEquals(failed(null), "failed");
});

test("only a starting preview is polled", () => {
  assertEquals(pollsWhileStarting(start()), true);
  assertEquals(pollsWhileStarting(start({ status: "ready" })), false);
  assertEquals(pollsWhileStarting(start({ status: "failed" })), false);
  assertEquals(pollsWhileStarting(null), false);
  assertEquals(pollsWhileStarting(undefined), false);
});

test("a refused start is named by the reason the server gave", () => {
  assertEquals(
    startFailureOf(409, "preview_machine_offline", false),
    "machineOffline",
  );
  assertEquals(
    startFailureOf(409, "preview_no_machine", false),
    "machineOffline",
  );
  assertEquals(startFailureOf(409, "preview_no_run", false), "notReady");
  assertEquals(startFailureOf(409, "preview_no_commit", false), "notReady");
  assertEquals(startFailureOf(409, "preview_no_repository", false), "notReady");
  assertEquals(startFailureOf(409, "task_archived", false), "archived");
  assertEquals(startFailureOf(403, null, false), "forbidden");
  assertEquals(startFailureOf(500, null, false), "failed");
  assertEquals(startFailureOf(null, null, true), "offline");
});

test("the log shows its last lines without trailing blanks", () => {
  assertEquals(lastLines("a\nb\nc\n\n", 2), "b\nc");
  assertEquals(lastLines("a\r\nb", 5), "a\nb");
  assertEquals(lastLines("", 3), "");
});

test("the exit code is read from the worker's detail and is absent when unknown", () => {
  assertEquals(exitCodeOf("The command exited with code 137."), 137);
  assertEquals(exitCodeOf("The command stopped before it was ready."), null);
  assertEquals(exitCodeOf(null), null);
});
