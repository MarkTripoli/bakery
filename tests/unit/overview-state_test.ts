import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  longestOffline,
  machineNodes,
  machineNodeState,
  needsYouItems,
  type OverviewMachine,
  type OverviewTask,
  readouts,
  releasedThisWeek,
  startedThisWeek,
  taskNodes,
  weekDays,
  weekWindow,
} from "../../apps/web/src/pages/overview/overview-state.ts";

function machine(
  id: string,
  over: Partial<OverviewMachine> = {},
): OverviewMachine {
  return {
    id,
    name: `machine-${id}`,
    slots: 2,
    status: "online",
    desiredMode: "accepting",
    connectivity: "online",
    readiness: "ready",
    readinessReason: null,
    failedCheckIds: [],
    checks: [],
    activeAttemptCount: 0,
    lastHeartbeatAt: "2026-12-17T10:00:00.000Z",
    ...over,
  };
}

function task(
  id: string,
  status: OverviewTask["status"],
  createdAt = "2026-12-17T09:00:00.000Z",
): OverviewTask {
  return {
    id,
    title: `Task ${id}`,
    status,
    createdAt,
    updatedAt: createdAt,
  };
}

test("a machine shows online, draining, offline or revoked from what the server reports", () => {
  assertEquals(machineNodeState(machine("a")), "online");
  assertEquals(
    machineNodeState(machine("b", { desiredMode: "draining" })),
    "draining",
  );
  assertEquals(
    machineNodeState(machine("c", { connectivity: "offline" })),
    "offline",
  );
  assertEquals(
    machineNodeState(machine("d", { connectivity: "stale" })),
    "offline",
  );
  assertEquals(
    machineNodeState(
      machine("e", { desiredMode: "revoked", status: "revoked" }),
    ),
    "revoked",
  );
});

test("running tasks link to the machine whose current attempt runs them; queued tasks wait unlinked", () => {
  const nodes = machineNodes(
    [machine("m1", { activeAttemptCount: 1 }), machine("m2")],
    { m1: [{ taskId: "t1" }, { taskId: null }, { taskId: "t1" }] },
  );
  assertEquals(nodes[0].runningTaskIds, ["t1"]);
  const tasks = taskNodes(
    [task("t1", "active"), task("t2", "queued"), task("t3", "active")],
    nodes,
  );
  assertEquals(
    tasks.map((node) => [node.id, node.state, node.machineId]),
    [["t1", "running", "m1"], ["t3", "running", null], [
      "t2",
      "waiting",
      null,
    ]],
  );
});

test("machines sort online first, revoked last", () => {
  const nodes = machineNodes([
    machine("r", { name: "a", desiredMode: "revoked", status: "revoked" }),
    machine("o", { name: "b", connectivity: "offline" }),
    machine("n", { name: "c" }),
  ], {});
  assertEquals(nodes.map((node) => node.id), ["n", "o", "r"]);
});

test("readouts count only what the task and machine lists record", () => {
  const machines = [
    machine("m1", { activeAttemptCount: 2, slots: 3 }),
    machine("m2", { connectivity: "offline", slots: 4 }),
    machine("m3", {
      desiredMode: "revoked",
      status: "revoked",
      activeAttemptCount: 1,
    }),
  ];
  const nodes = machineNodes(machines, { m1: [{ taskId: "t1" }] });
  const tasks = [task("t1", "active"), task("t2", "queued")];
  assertEquals(readouts(tasks, machines, nodes), {
    slotsInUse: 2,
    slotsOnline: 3,
    waiting: 1,
    machinesOnline: 1,
    machinesListed: 2,
    runningTasks: 1,
    busyMachines: 1,
  });
});

test("needs you lists waiting, blocked and failed tasks and machines that need a look", () => {
  const items = needsYouItems(
    [
      task("t1", "waiting_input"),
      task("t2", "draft"),
      task("t3", "failed"),
    ],
    [
      machine("m1"),
      machine("m2", { connectivity: "offline" }),
      machine("m3", { readiness: "needs_attention" }),
      machine("m4", { desiredMode: "revoked", status: "revoked" }),
    ],
  );
  assertEquals(items.map((item) => `${item.kind}:${item.id}`), [
    "task:t1",
    "task:t3",
    "machine:m2",
    "machine:m3",
  ]);
});

test("the longest offline machine is the one that checked in first", () => {
  const nodes = machineNodes([
    machine("a", {
      connectivity: "offline",
      lastHeartbeatAt: "2026-12-17T09:00:00.000Z",
    }),
    machine("b", {
      connectivity: "offline",
      lastHeartbeatAt: "2026-12-17T07:00:00.000Z",
    }),
    machine("c"),
  ], {});
  assertEquals(longestOffline(nodes)?.id, "b");
  assertEquals(longestOffline(machineNodes([machine("c")], {})), null);
});

test("the week counts tasks started per UTC day and merges from the metric", () => {
  const now = Date.parse("2026-12-17T15:00:00.000Z");
  assertEquals(weekWindow(now), {
    from: "2026-12-11T00:00:00.000Z",
    to: "2026-12-18T00:00:00.000Z",
  });
  const days = weekDays(
    now,
    [
      task("a", "active", "2026-12-17T01:00:00.000Z"),
      task("b", "completed", "2026-12-17T23:59:00.000Z"),
      task("c", "completed", "2026-12-11T00:00:00.000Z"),
      task("d", "completed", "2026-12-10T23:59:00.000Z"),
    ],
    {
      points: [
        { at: "2026-12-11T00:00:00.000Z", value: 3, unknownReason: null },
        {
          at: "2026-12-12T00:00:00.000Z",
          value: null,
          unknownReason: "no_records",
        },
        { at: "2026-12-17T00:00:00.000Z", value: 2, unknownReason: null },
      ],
    },
  );
  assertEquals(days.map((day) => day.started), [1, 0, 0, 0, 0, 0, 2]);
  assertEquals(days.map((day) => day.released), [3, 0, 0, 0, 0, 0, 2]);
  assertEquals(startedThisWeek(days), 3);
  assertEquals(releasedThisWeek(days), 5);
});

test("an unknown merge count stays unknown instead of becoming zero", () => {
  const now = Date.parse("2026-12-17T15:00:00.000Z");
  const unknown = weekDays(now, [], {
    points: [{
      at: "2026-12-14T00:00:00.000Z",
      value: null,
      unknownReason: "no_known_values",
    }],
  });
  assertEquals(unknown[3].released, null);
  assertEquals(releasedThisWeek(unknown), null);
  assertEquals(releasedThisWeek(weekDays(now, [], null)), null);
});
