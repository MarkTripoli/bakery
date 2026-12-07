import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AGGREGATE_JOB,
  awaitPriorGateVerdict,
  priorGateVerdict,
  type PriorRun,
} from "../../scripts/ci/prior-gate-verdict.ts";

const done = (name: string, conclusion: string) => ({
  name,
  status: "completed",
  conclusion,
});

function gateRun(id: number, createdAt: string, aggregate: string): PriorRun {
  return {
    id,
    createdAt,
    conclusion: aggregate,
    jobs: [
      done("route / changed files", "success"),
      done(
        "fast / backend rails",
        aggregate === "success" ? "success" : "failure",
      ),
      done("fast / format", "success"),
      done(AGGREGATE_JOB, aggregate),
    ],
  };
}

function metadataRun(id: number, createdAt: string): PriorRun {
  return {
    id,
    createdAt,
    conclusion: "success",
    jobs: [
      done("route / changed files", "success"),
      done("fast / semantic metadata", "success"),
      done("fast / backend rails", "skipped"),
      done("fast / format", "skipped"),
      done(AGGREGATE_JOB, "success"),
    ],
  };
}

test("a description edit after a failed gate run stays red", () => {
  const runs = [
    gateRun(46400217751, "2026-11-30T10:27:46Z", "failure"),
    metadataRun(46400392688, "2026-11-30T10:28:53Z"),
    metadataRun(46400866502, "2026-11-30T10:31:52Z"),
  ];
  assertEquals(priorGateVerdict(runs, 46400866502), {
    ok: false,
    pending: false,
    reason: "run 46400217751 for this head ended failure",
  });
});

test("a description edit after a passing gate run stays green", () => {
  const runs = [
    gateRun(1, "2026-11-30T10:00:00Z", "failure"),
    gateRun(2, "2026-11-30T10:10:00Z", "success"),
    metadataRun(3, "2026-11-30T10:20:00Z"),
  ];
  assertEquals(priorGateVerdict(runs, 3).ok, true);
});

test("a description edit while the gate run is still going waits for it", () => {
  const running: PriorRun = {
    id: 1,
    createdAt: "2026-11-30T10:00:00Z",
    conclusion: null,
    jobs: [
      done("fast / format", "success"),
      { name: AGGREGATE_JOB, status: "in_progress", conclusion: null },
    ],
  };
  assertEquals(
    priorGateVerdict([running, metadataRun(2, "2026-11-30T10:01:00Z")], 2),
    {
      ok: false,
      pending: true,
      reason: "run 1 for this head has not finished",
    },
  );
});

test("a description edit with no checked run for the head is red", () => {
  assertEquals(
    priorGateVerdict([metadataRun(2, "2026-11-30T10:01:00Z")], 2).ok,
    false,
  );
});

test("a cancelled run is passed over for the last finished gate run", () => {
  const cancelled: PriorRun = {
    id: 46413318735,
    createdAt: "2026-11-30T11:52:47Z",
    conclusion: "cancelled",
    jobs: [
      done("route / changed files", "cancelled"),
      done("fast / backend rails", "cancelled"),
      done(AGGREGATE_JOB, "failure"),
    ],
  };
  const runs = [
    gateRun(46412725867, "2026-11-30T11:48:47Z", "success"),
    cancelled,
    metadataRun(46413477160, "2026-11-30T11:53:52Z"),
  ];
  assertEquals(priorGateVerdict(runs, 46413477160), {
    ok: true,
    pending: false,
    reason: "run 46412725867 for this head passed",
  });
});

test("an edit while the gate run is still going waits for it to pass", async () => {
  const inProgress: PriorRun = {
    id: 46416662122,
    createdAt: "2026-11-30T12:10:00Z",
    conclusion: null,
    jobs: [
      done("fast / backend rails", "success"),
      { name: AGGREGATE_JOB, status: "in_progress", conclusion: null },
    ],
  };
  const edit = metadataRun(46417035725, "2026-11-30T12:11:00Z");
  const reads = [
    [inProgress, edit],
    [inProgress, edit],
    [gateRun(46416662122, "2026-11-30T12:10:00Z", "success"), edit],
  ];
  let pauses = 0;
  const verdict = await awaitPriorGateVerdict(
    () => Promise.resolve(reads[Math.min(pauses, reads.length - 1)]!),
    46417035725,
    { attempts: 5, pause: () => Promise.resolve(void (pauses += 1)) },
  );
  assertEquals([verdict.ok, pauses], [true, 2]);
});

test("a finished failure fails at once without waiting", async () => {
  let pauses = 0;
  const verdict = await awaitPriorGateVerdict(
    () =>
      Promise.resolve([
        gateRun(1, "2026-11-30T12:10:00Z", "failure"),
        metadataRun(2, "2026-11-30T12:11:00Z"),
      ]),
    2,
    { attempts: 5, pause: () => Promise.resolve(void (pauses += 1)) },
  );
  assertEquals([verdict.ok, verdict.pending, pauses], [false, false, 0]);
});

test("a gate run that never finishes fails after the last check", async () => {
  const stuck: PriorRun = {
    id: 1,
    createdAt: "2026-11-30T12:10:00Z",
    conclusion: null,
    jobs: [
      { name: "fast / backend rails", status: "queued", conclusion: null },
      { name: AGGREGATE_JOB, status: "queued", conclusion: null },
    ],
  };
  let pauses = 0;
  const verdict = await awaitPriorGateVerdict(
    () => Promise.resolve([stuck]),
    2,
    { attempts: 3, pause: () => Promise.resolve(void (pauses += 1)) },
  );
  assertEquals([verdict.ok, verdict.pending, pauses], [false, true, 2]);
});
