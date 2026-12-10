import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type {
  PreviewStartResponse,
  SimulatorOverviewResponse,
} from "../../apps/web/src/api/client.ts";
import {
  SIMULATOR_TEXT_MAX_CHARACTERS,
  screenshotUrlOf,
  simulatorEditsOf,
  simulatorKeystrokeOf,
  simulatorTextChunks,
  simulatorFailureReasonOf,
  simulatorPanelOf,
  simulatorPollsWhileStarting,
  simulatorRunFailureOf,
  simulatorStepMarks,
} from "../../apps/web/src/pages/task-tools/task-simulator-state.ts";

function startOf(over: Partial<PreviewStartResponse>): PreviewStartResponse {
  return {
    status: "starting",
    step: "boot",
    failureCode: null,
    ...over,
  } as PreviewStartResponse;
}

function overviewOf(
  over: Partial<SimulatorOverviewResponse>,
): SimulatorOverviewResponse {
  return {
    availability: "ready",
    setupReason: null,
    machineId: "machine-1",
    machineName: "dev-laptop",
    busyTaskId: null,
    start: null,
    ...over,
  } as SimulatorOverviewResponse;
}

test("simulatorPanelOf shows loading until the overview answers and loadFailed when it cannot", () => {
  assertEquals(
    simulatorPanelOf({ overview: undefined, loadFailed: false }),
    { kind: "loading" },
  );
  assertEquals(
    simulatorPanelOf({ overview: undefined, loadFailed: true }),
    { kind: "loadFailed" },
  );
});

test("simulatorPanelOf offers a start when the machine is ready and nothing has run", () => {
  assertEquals(
    simulatorPanelOf({ overview: overviewOf({}), loadFailed: false }),
    { kind: "idle", machine: "dev-laptop" },
  );
});

test("simulatorPanelOf follows the start status", () => {
  const starting = startOf({ status: "starting" });
  const ready = startOf({ status: "ready", step: null });
  const failed = startOf({ status: "failed", step: null });
  const stopped = startOf({ status: "stopped", step: null });
  const kindOf = (start: PreviewStartResponse) =>
    simulatorPanelOf({ overview: overviewOf({ start }), loadFailed: false })
      .kind;
  assertEquals(kindOf(starting), "starting");
  assertEquals(kindOf(ready), "ready");
  assertEquals(kindOf(failed), "failed");
  assertEquals(kindOf(stopped), "stopped");
});

test("simulatorPanelOf keeps a running start in front of a stale availability", () => {
  const panel = simulatorPanelOf({
    overview: overviewOf({
      availability: "other_task",
      start: startOf({ status: "ready", step: null }),
    }),
    loadFailed: false,
  });
  assertEquals(panel.kind, "ready");
});

test("simulatorPanelOf names the setup reason and falls back to unreported", () => {
  assertEquals(
    simulatorPanelOf({
      overview: overviewOf({
        availability: "needs_setup",
        setupReason: "kvm_missing",
      } as Partial<SimulatorOverviewResponse>),
      loadFailed: false,
    }),
    { kind: "needsSetup", machine: "dev-laptop", reason: "kvm_missing" },
  );
  assertEquals(
    simulatorPanelOf({
      overview: overviewOf({ availability: "needs_setup", setupReason: null }),
      loadFailed: false,
    }),
    { kind: "needsSetup", machine: "dev-laptop", reason: "unreported" },
  );
});

test("simulatorPanelOf reports the task using the emulator, an offline machine and unavailable tasks", () => {
  assertEquals(
    simulatorPanelOf({
      overview: overviewOf({
        availability: "other_task",
        busyTaskId: "task-9",
      }),
      loadFailed: false,
    }),
    { kind: "otherTask", machine: "dev-laptop", busyTaskId: "task-9" },
  );
  assertEquals(
    simulatorPanelOf({
      overview: overviewOf({ availability: "offline" }),
      loadFailed: false,
    }),
    { kind: "offline", machine: "dev-laptop" },
  );
  for (const reason of ["no_repository", "no_run", "archived"] as const) {
    assertEquals(
      simulatorPanelOf({
        overview: overviewOf({ availability: reason, machineName: null }),
        loadFailed: false,
      }),
      { kind: "unavailable", reason },
    );
  }
});

test("simulatorPollsWhileStarting polls only a starting emulator", () => {
  assertEquals(simulatorPollsWhileStarting(undefined), false);
  assertEquals(simulatorPollsWhileStarting(overviewOf({})), false);
  assertEquals(
    simulatorPollsWhileStarting(
      overviewOf({ start: startOf({ status: "starting" }) }),
    ),
    true,
  );
  assertEquals(
    simulatorPollsWhileStarting(
      overviewOf({ start: startOf({ status: "ready", step: null }) }),
    ),
    false,
  );
});

test("simulatorStepMarks runs boot first and marks the later steps once the emulator is up", () => {
  assertEquals(simulatorStepMarks("boot"), {
    boot: "running",
    install: "pending",
    open: "pending",
  });
  assertEquals(simulatorStepMarks(null), {
    boot: "running",
    install: "pending",
    open: "pending",
  });
  assertEquals(simulatorStepMarks("install"), {
    boot: "done",
    install: "skipped",
    open: "skipped",
  });
  assertEquals(simulatorStepMarks("open"), {
    boot: "done",
    install: "skipped",
    open: "skipped",
  });
});

test("simulatorFailureReasonOf keeps known codes and maps everything else to other", () => {
  for (
    const code of [
      "kvm_missing",
      "emulator_missing",
      "adb_missing",
      "avd_missing",
      "boot_timeout",
      "emulator_exited",
      "machine_offline",
    ] as const
  ) {
    assertEquals(
      simulatorFailureReasonOf(code as PreviewStartResponse["failureCode"]),
      code,
    );
  }
  assertEquals(simulatorFailureReasonOf(null), "other");
  assertEquals(
    simulatorFailureReasonOf(
      "something_new" as PreviewStartResponse["failureCode"],
    ),
    "other",
  );
});

test("simulatorRunFailureOf picks the one reason a refused start shows", () => {
  assertEquals(simulatorRunFailureOf(null, null, true), "offline");
  assertEquals(simulatorRunFailureOf(403, null, false), "forbidden");
  assertEquals(simulatorRunFailureOf(409, "task_archived", false), "archived");
  assertEquals(
    simulatorRunFailureOf(409, "simulator_other_task", false),
    "unavailable",
  );
  assertEquals(simulatorRunFailureOf(409, "something_else", false), "failed");
  assertEquals(simulatorRunFailureOf(500, null, false), "failed");
});

test("screenshotUrlOf points at the screenshot on the preview origin with a frame counter", () => {
  assertEquals(
    screenshotUrlOf("https://preview.example.test/some/path?x=1", 3),
    "https://preview.example.test/screen.png?frame=3",
  );
});

const pressed = (key: string, held: Partial<Record<string, boolean>> = {}) =>
  simulatorKeystrokeOf({
    key,
    ctrlKey: held.ctrlKey ?? false,
    metaKey: held.metaKey ?? false,
    altKey: held.altKey ?? false,
  });

test("simulatorKeystrokeOf sends named keys and printable characters and lets Esc and Tab leave", () => {
  assertEquals(pressed("Enter"), { kind: "key", key: "enter" });
  assertEquals(pressed("Backspace"), { kind: "key", key: "backspace" });
  assertEquals(pressed("ArrowLeft"), { kind: "key", key: "left" });
  assertEquals(pressed("a"), { kind: "text", text: "a" });
  assertEquals(pressed(" "), { kind: "text", text: " " });
  assertEquals(pressed("Escape"), { kind: "leave" });
  assertEquals(pressed("Tab"), { kind: "leave" });
});

test("simulatorKeystrokeOf ignores shortcuts, modifiers and characters the device cannot type", () => {
  assertEquals(pressed("c", { ctrlKey: true }), { kind: "ignore" });
  assertEquals(pressed("v", { metaKey: true }), { kind: "ignore" });
  assertEquals(pressed("Shift"), { kind: "ignore" });
  assertEquals(pressed("%"), { kind: "ignore" });
  assertEquals(pressed("é"), { kind: "ignore" });
});

test("simulatorEditsOf turns a change of the typed field into backspaces and text", () => {
  assertEquals(simulatorEditsOf("", "ab"), [{ kind: "text", text: "ab" }]);
  assertEquals(simulatorEditsOf("ab", "a"), [{
    kind: "key",
    key: "backspace",
  }]);
  assertEquals(simulatorEditsOf("abc", "axy"), [
    { kind: "key", key: "backspace" },
    { kind: "key", key: "backspace" },
    { kind: "text", text: "xy" },
  ]);
  assertEquals(simulatorEditsOf("a", "a"), []);
});

test("simulatorTextChunks drops what the device cannot type and splits at the limit", () => {
  assertEquals(simulatorTextChunks("a%b\nc é"), ["abc "]);
  assertEquals(simulatorTextChunks("%é"), []);
  const long = "x".repeat(SIMULATOR_TEXT_MAX_CHARACTERS + 3);
  assertEquals(simulatorTextChunks(long).map((chunk) => chunk.length), [
    SIMULATOR_TEXT_MAX_CHARACTERS,
    3,
  ]);
});
