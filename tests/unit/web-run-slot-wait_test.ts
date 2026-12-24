import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  runWaitOf,
  slotWaitOf,
} from "../../apps/web/src/pages/task-run-wait/run-wait.ts";
import {
  statusShowsStage,
  taskStatusOf,
  type TaskStatusInput,
} from "../../apps/web/src/pages/task-conversation/task-status.ts";

const queuedAt = "2026-12-22T13:00:00.000Z";
const now = Date.parse(queuedAt) + 10 * 60_000;
const translate = createTranslator({ locale: "en", surface: "unit" });

const runningTask: TaskStatusInput = {
  status: "active",
  stopped: false,
  ending: undefined,
  hold: undefined,
  waitingOnOthers: false,
  runStatus: "running",
  runActive: true,
  runPaused: false,
  runBlocked: false,
};

test("a run read with a slot wait yields the machine and the place in line", () => {
  assertEquals(
    slotWaitOf({ slotWaitMachine: "Mac mini", slotWaitPlace: 2 }),
    { machine: "Mac mini", place: 2 },
  );
  assertEquals(slotWaitOf({}), null);
  assertEquals(slotWaitOf({ slotWaitMachine: "Mac mini" }), {
    machine: "Mac mini",
  });
});

test("a second run pinned to a full machine reads waiting for a slot, not running", () => {
  assertEquals(
    runWaitOf({
      status: "running",
      slotWait: { machine: "Mac mini", place: 1 },
      queuedAt,
      now,
      stepStarted: true,
    }),
    { kind: "slot", machine: "Mac mini", place: 1 },
  );
});

test("once the slot frees the waiting run reads running", () => {
  assertEquals(
    runWaitOf({
      status: "running",
      slotWait: null,
      queuedAt,
      now,
      stepStarted: true,
    }),
    null,
  );
  assertEquals(
    taskStatusOf({ ...runningTask, waitsForSlot: false }),
    "working",
  );
  assertEquals(taskStatusOf(runningTask), "working");
});

test("a machine that is offline still wins over a slot wait", () => {
  assertEquals(
    runWaitOf({
      status: "running",
      placementReason: "no_machine_online",
      slotWait: { machine: "Mac mini", place: 1 },
      queuedAt,
      now,
      stepStarted: true,
    }),
    { kind: "noMachine" },
  );
});

test("a finished run never reads as waiting for a slot", () => {
  assertEquals(
    runWaitOf({
      status: "completed",
      slotWait: { machine: "Mac mini", place: 1 },
      queuedAt,
      now,
      stepStarted: true,
    }),
    null,
  );
});

test("the task status of a run waiting for a slot reads waiting with its stage", () => {
  const word = taskStatusOf({ ...runningTask, waitsForSlot: true });
  assertEquals(word, "waitingForSlot");
  assertEquals(statusShowsStage(word), true);
  assertEquals(
    taskStatusOf({
      ...runningTask,
      runStatus: "failed",
      runActive: false,
      waitsForSlot: true,
    }),
    "failed",
  );
});

test("the wait line names the machine and the place in line", () => {
  assertEquals(
    translate("tasks.run.line.slotWait", { machine: "Mac mini", place: 1 }),
    "Waiting for a slot on Mac mini: 1st in line. It starts when a slot frees up.",
  );
  assertEquals(
    translate("tasks.run.line.slotWait", { machine: "Mac mini", place: 2 }),
    "Waiting for a slot on Mac mini: 2nd in line. It starts when a slot frees up.",
  );
  assertEquals(
    translate("tasks.conversation.status.waitingForSlot", {
      machine: "Mac mini",
    }),
    "Waiting for a slot on Mac mini",
  );
  assertEquals(
    translate("tasks.run.status.waitingSlot"),
    "Waiting for a slot",
  );
});
