import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import {
  failureKindOf,
  hasStartedStep,
  runWaitOf,
  STALLED_AFTER_MS,
} from "../../apps/web/src/pages/task-run-wait/run-wait.ts";

const queuedAt = "2026-01-01T00:00:00.000Z";
const start = Date.parse(queuedAt);
const machine = { id: "m1", name: "mini1-build" };
const base = {
  status: "queued",
  queuedAt,
  now: start + 30_000,
  stepStarted: false,
  machine,
};

test("a fresh queued run names the machine that will pick it up", () => {
  assertEquals(runWaitOf(base), { kind: "queued", machine });
});

test("a run queued two minutes with a free machine reads as stalled", () => {
  assertEquals(runWaitOf({ ...base, now: start + 4 * 60_000 }), {
    kind: "stalled",
    minutes: 4,
  });
  assertEquals(
    runWaitOf({ ...base, now: start + STALLED_AFTER_MS - 1 })?.kind,
    "queued",
  );
});

test("placement reasons win over the stall clock", () => {
  assertEquals(
    runWaitOf({
      ...base,
      now: start + 10 * 60_000,
      placementReason: "no_machine_online",
    }),
    { kind: "noMachine" },
  );
  assertEquals(
    runWaitOf({
      ...base,
      status: "running",
      stepStarted: true,
      placementReason: "no_permitted_account",
    }),
    { kind: "noSignIn", machine },
  );
});

test("a running run reads as queued until a step starts", () => {
  assertEquals(runWaitOf({ ...base, status: "running" })?.kind, "queued");
  assertEquals(
    runWaitOf({ ...base, status: "running", stepStarted: true }),
    null,
  );
  assertEquals(runWaitOf({ ...base, status: "failed" }), null);
});

test("steps that have not begun do not count as started", () => {
  assertEquals(hasStartedStep([{ status: "pending" }]), false);
  assertEquals(hasStartedStep([{ status: "running" }]), true);
});

test("failure codes map to the kinds the run page names", () => {
  assertEquals(failureKindOf("SKILLS_UNAVAILABLE"), "skills");
  assertEquals(failureKindOf("SKILL_CACHE_LOCK_UNSAFE"), "skills");
  assertEquals(failureKindOf("CLAUDE_HARNESS_AUTH_UNAVAILABLE"), "auth");
  assertEquals(failureKindOf("CLAUDE_HARNESS_TIMEOUT"), "timeout");
  assertEquals(failureKindOf("WORKER_START_FAILED"), "spawn");
  assertEquals(failureKindOf("CODEX_HARNESS_EXIT_NONZERO"), "agentError");
  assertEquals(failureKindOf("GIT_CLONE_FAILED"), "clone");
  assertEquals(failureKindOf("SOMETHING_ELSE"), null);
  assertEquals(failureKindOf(null), null);
});

test("every failure kind has an English phrase", () => {
  const catalog = english as Record<string, string>;
  for (
    const kind of ["skills", "clone", "auth", "spawn", "timeout", "agentError"]
  ) {
    assertEquals(typeof catalog[`tasks.run.failureKind.${kind}`], "string");
  }
});
