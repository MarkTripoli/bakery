import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  checkCounts,
  codingAgents,
  machineBadge,
  machineBadgeTone,
  machineChip,
  machineHeard,
  machineLastSeen,
  machineMatchesFilter,
  machineReason,
  machineRowAction,
} from "../../apps/web/src/pages/machine-state.ts";

// #70 slice 1: a machine's row shows one badge, one sentence and one button,
// chosen from what the server reports in the design's order.

type Facts = Parameters<typeof machineBadge>[0];

const ready: Facts = {
  connectivity: "online",
  desiredMode: "accepting",
  failedCheckIds: [],
  readiness: "ready",
  readinessReason: null,
  status: "online",
};
const machine = (over: Partial<Facts> = {}): Facts => ({ ...ready, ...over });

test("the composer counts a machine as online while the dispatcher still hears it", () => {
  assertEquals(machineHeard(machine()), true, "connected and taking runs");
  assertEquals(
    machineHeard(machine({ connectivity: "stale" })),
    true,
    "late heartbeat inside the dispatcher's window",
  );
});

test("the composer counts no machine online when none is connected", () => {
  const machines = [
    machine({ connectivity: "offline" }),
    machine({ desiredMode: "revoked", status: "revoked" }),
  ];
  assertEquals(machines.filter(machineHeard).length, 0);
});

test("a draining machine's chip counts the tasks left and updates as they drop", () => {
  const draining = machine({ desiredMode: "draining", status: "draining" });
  assertEquals(machineChip(draining), { key: "machines.badge.finishing" });
  assertEquals(machineChip({ ...draining, unsettledAttemptCount: 2 }), {
    key: "machines.badge.drainingLeft",
    values: { count: 2 },
  });
  assertEquals(machineChip({ ...draining, unsettledAttemptCount: 1 }), {
    key: "machines.badge.drainingLeft",
    values: { count: 1 },
  });
  assertEquals(machineChip({ ...draining, unsettledAttemptCount: 0 }), {
    key: "machines.badge.drained",
  });
  assertEquals(machineChip(machine()), { key: "machines.badge.ready" });
});

test("each state of a machine has exactly one badge, in the design's order", () => {
  const cases: [string, Facts, string][] = [
    ["ready", machine(), "ready"],
    ["still checking", machine({ readiness: "checking" }), "checking"],
    ["no readiness reported", machine({ readiness: undefined }), "checking"],
    [
      "needs attention",
      machine({ readiness: "needs_attention" }),
      "needsAttention",
    ],
    ["paused", machine({ desiredMode: "paused", status: "offline" }), "paused"],
    [
      "draining",
      machine({ desiredMode: "draining", status: "draining" }),
      "finishing",
    ],
    ["stopped answering", machine({ connectivity: "stale" }), "notResponding"],
    ["unreachable", machine({ connectivity: "offline" }), "offline"],
    [
      "retired",
      machine({ desiredMode: "revoked", status: "revoked" }),
      "retired",
    ],
  ];
  for (const [name, facts, badge] of cases) {
    assertEquals(machineBadge(facts), badge, name);
  }
  // Each outranks the one after it, whatever else is true.
  const everything = machine({
    connectivity: "offline",
    desiredMode: "revoked",
    status: "revoked",
    readiness: "needs_attention",
  });
  assertEquals(machineBadge(everything), "retired");
  assertEquals(
    machineBadge({ ...everything, desiredMode: "paused", status: "offline" }),
    "offline",
  );
  assertEquals(
    machineBadge(machine({
      connectivity: "stale",
      desiredMode: "paused",
      readiness: "needs_attention",
    })),
    "notResponding",
  );
  assertEquals(
    machineBadge(machine({
      desiredMode: "paused",
      readiness: "needs_attention",
    })),
    "needsAttention",
  );
  assertEquals(
    machineBadge(machine({ desiredMode: "paused", readiness: "checking" })),
    "paused",
  );
  assertEquals(
    machineBadge(machine({ desiredMode: "draining", readiness: "checking" })),
    "finishing",
  );
});

test("a paused machine that is connected is Paused, not Offline", () => {
  assertEquals(
    machineBadge(machine({ desiredMode: "paused", status: "offline" })),
    "paused",
  );
  // A response without desiredMode is read from the status an update writes.
  assertEquals(
    machineBadge(machine({ desiredMode: undefined, status: "offline" })),
    "paused",
  );
  assertEquals(
    machineBadge(machine({ desiredMode: undefined, status: "draining" })),
    "finishing",
  );
  assertEquals(
    machineBadge(machine({ desiredMode: undefined, status: "revoked" })),
    "retired",
  );
  assertEquals(
    machineBadge(machine({ desiredMode: undefined, status: "online" })),
    "ready",
  );
});

test("only a ready machine is green, and a machine that cannot take work is never neutral about it", () => {
  assertEquals(machineBadgeTone("ready"), "success");
  assertEquals(machineBadgeTone("needsAttention"), "danger");
  assertEquals(machineBadgeTone("offline"), "danger");
  assertEquals(machineBadgeTone("notResponding"), "warning");
  for (const badge of ["retired", "paused", "finishing", "checking"] as const) {
    assertEquals(machineBadgeTone(badge), "neutral", badge);
  }
});

test("a machine that cannot take work says why in one sentence's worth of data", () => {
  assertEquals(machineReason(machine()), null);
  assertEquals(machineReason(machine({ readiness: "checking" })), null);
  assertEquals(
    machineReason(machine({ connectivity: "offline" })),
    { kind: "offline" },
  );
  assertEquals(
    machineReason(machine({ connectivity: "stale" })),
    { kind: "stale" },
  );
  assertEquals(
    machineReason(machine({ desiredMode: "paused" })),
    { kind: "paused" },
  );
  assertEquals(
    machineReason(machine({ desiredMode: "draining" })),
    { kind: "finishing" },
  );
  assertEquals(
    machineReason(machine({ desiredMode: "revoked", status: "revoked" })),
    { kind: "retired" },
  );
  assertEquals(
    machineReason(machine({
      readiness: "needs_attention",
      readinessReason: "check_failed",
      failedCheckIds: ["disk_threshold", "capability:git"],
    })),
    { kind: "checkFailed", count: 2 },
  );
  assertEquals(
    machineReason(
      machine({ readiness: "needs_attention", failedCheckIds: [] }),
    ),
    { kind: "needsAttention" },
  );
  assertEquals(
    machineReason(machine({
      readiness: "needs_attention",
      failedCheckIds: undefined,
    })),
    { kind: "needsAttention" },
  );
});

test("the row's button is Fix only for a machine that needs attention, Open for every other", () => {
  assertEquals(
    machineRowAction(machine({ readiness: "needs_attention" })),
    "fix",
  );
  const open = [
    machine(),
    machine({ readiness: "checking" }),
    machine({ desiredMode: "paused" }),
    machine({ desiredMode: "draining" }),
    machine({ connectivity: "stale" }),
    machine({ connectivity: "offline" }),
    machine({ desiredMode: "revoked", status: "revoked" }),
    // Needs attention does not outrank being unreachable: that badge is Offline.
    machine({ connectivity: "offline", readiness: "needs_attention" }),
  ];
  for (const facts of open) assertEquals(machineRowAction(facts), "open");
});

test("only the coding agents a machine advertises are named, each once, in its order", () => {
  assertEquals(codingAgents(["claude", "codex"]), ["claude", "codex"]);
  assertEquals(codingAgents(["Codex", "model", "git", "PI", "codex"]), [
    "codex",
    "pi",
  ]);
  assertEquals(codingAgents(["claude-code", "claude"]), ["claude"]);
  assertEquals(codingAgents(["model", "git", "shell"]), []);
  for (
    const bad of [null, undefined, "claude", 3, { claude: true }, [1, null]]
  ) {
    assertEquals(codingAgents(bad as never), []);
  }
  assertEquals(codingAgents(["constructor", "__proto__", "toString"]), []);
});

test("the filter keeps what it names, and Needs attention also keeps a machine that has stopped answering", () => {
  const rows = {
    ready: machine(),
    attention: machine({ readiness: "needs_attention" }),
    stale: machine({ connectivity: "stale" }),
    offline: machine({ connectivity: "offline" }),
    paused: machine({ desiredMode: "paused" }),
  };
  const names = (filter: "all" | "needsAttention" | "offline" | "paused") =>
    Object.entries(rows).filter(([, facts]) =>
      machineMatchesFilter(facts, filter)
    ).map(([name]) => name);
  assertEquals(names("all"), [
    "ready",
    "attention",
    "stale",
    "offline",
    "paused",
  ]);
  assertEquals(names("needsAttention"), ["attention", "stale"]);
  assertEquals(names("offline"), ["offline"]);
  assertEquals(names("paused"), ["paused"]);
});

test("last seen is relative for a week, then the date, and always carries the exact time", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const seen = (iso: string) => machineLastSeen(iso, "en", "UTC", now);
  assertEquals(seen("2026-12-09T09:59:00.000Z").label, "2 hr. ago");
  assertEquals(seen("2026-12-06T12:00:00.000Z").label, "3 days ago");
  assertEquals(seen("2026-12-09T11:30:00.000Z").label, "30 min. ago");
  const old = seen("2026-11-01T12:00:00.000Z");
  assertEquals(old.label, old.exact);
  assertEquals(
    seen("2026-12-09T09:59:00.000Z").exact,
    "Dec 9, 2026, 9:59 AM",
  );
});

test("a check that could not be run is counted apart from a failed one", () => {
  const check = (checkId: string, result: "pass" | "fail" | "unknown") => ({
    checkId,
    componentKey: null,
    result,
    reason: null,
    observedAt: "2026-11-27T00:00:00.000Z",
  });
  const facts = machine({
    readiness: "needs_attention",
    failedCheckIds: ["disk_threshold", "supervisor_health", "spool_access"],
    checks: [
      check("disk_threshold", "fail"),
      check("supervisor_health", "unknown"),
    ],
  });
  assertEquals(checkCounts(facts), { failed: 2, unchecked: 1 });
  assertEquals(machineReason(facts), {
    kind: "checkFailed",
    count: 2,
    unchecked: 1,
  });
});
