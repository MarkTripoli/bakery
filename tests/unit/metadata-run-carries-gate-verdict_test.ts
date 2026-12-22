import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AGGREGATE_JOB,
  awaitPriorGateVerdict,
  METADATA_MARK_STEP,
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

test("an edit made as the pull request opens waits for the gate run that has no jobs yet", async () => {
  const queued: PriorRun = {
    id: 49730853383,
    createdAt: "2026-12-16T05:59:00Z",
    conclusion: null,
    jobs: [],
  };
  const edit = metadataRun(49730852662, "2026-12-16T05:59:00Z");
  const reads = [
    [queued, edit],
    [{
      ...queued,
      jobs: [{
        name: "route / changed files",
        status: "in_progress",
        conclusion: null,
      }],
    }, edit],
    [gateRun(49730853383, "2026-12-16T05:59:00Z", "success"), edit],
  ];
  const seen: string[] = [];
  let pauses = 0;
  const verdict = await awaitPriorGateVerdict(
    () => Promise.resolve(reads[Math.min(pauses, reads.length - 1)]!),
    49730852662,
    {
      attempts: 5,
      pause: () => Promise.resolve(void (pauses += 1)),
      onPending: (pending) => seen.push(pending.reason),
    },
  );
  assertEquals(seen, [
    "run 49730853383 for this head has not been routed yet",
    "run 49730853383 for this head has not been routed yet",
  ]);
  assertEquals([verdict.ok, verdict.reason], [
    true,
    "run 49730853383 for this head passed",
  ]);
});

test("an edit made as the pull request opens stays red when that gate run fails", async () => {
  const queued: PriorRun = {
    id: 10,
    createdAt: "2026-12-16T05:59:00Z",
    conclusion: null,
    jobs: [],
  };
  const edit = metadataRun(11, "2026-12-16T05:59:00Z");
  let pauses = 0;
  const verdict = await awaitPriorGateVerdict(
    () =>
      Promise.resolve(
        pauses === 0
          ? [queued, edit]
          : [gateRun(10, "2026-12-16T05:59:00Z", "failure"), edit],
      ),
    11,
    { attempts: 5, pause: () => Promise.resolve(void (pauses += 1)) },
  );
  assertEquals([verdict.ok, verdict.pending, verdict.reason], [
    false,
    false,
    "run 10 for this head ended failure",
  ]);
});

function carriedMetadataRun(id: number, createdAt: string): PriorRun {
  return {
    id,
    createdAt,
    conclusion: "success",
    jobs: [
      {
        ...done("route / changed files", "success"),
        steps: [{ name: METADATA_MARK_STEP, conclusion: "success" }],
      },
      done("fast / semantic metadata", "success"),
      done("fast / format", "success"),
      done(AGGREGATE_JOB, "success"),
    ],
  };
}

test("after the #2205 push then body edit, the edit carries the passing format lane", () => {
  const runs = [
    gateRun(50675656680, "2026-12-20T10:00:00Z", "success"),
    metadataRun(50675687579, "2026-12-20T10:01:00Z"),
  ];
  assertEquals(priorGateVerdict(runs, 50675687579, "fast / format"), {
    ok: true,
    pending: false,
    reason: "run 50675656680 for this head passed",
  });
});

test("a body edit on a head with no gate run reports no lane as passing", () => {
  const verdict = priorGateVerdict(
    [metadataRun(2, "2026-12-20T10:01:00Z")],
    2,
    "fast / format",
  );
  assertEquals([verdict.ok, verdict.pending], [false, false]);
});

test("a lane the gate run did not pass is not carried as passing", () => {
  const runs = [
    gateRun(1, "2026-12-20T10:00:00Z", "failure"),
    metadataRun(2, "2026-12-20T10:01:00Z"),
  ];
  assertEquals(priorGateVerdict(runs, 2, "fast / backend rails"), {
    ok: false,
    pending: false,
    reason: "run 1 for this head ended failure",
  });
  assertEquals(priorGateVerdict(runs, 2, "fast / typecheck"), {
    ok: false,
    pending: false,
    reason: "run 1 for this head has no fast / typecheck job",
  });
});

test("an earlier edit run whose lanes carried a verdict is never read as the gate run", () => {
  const runs = [
    gateRun(1, "2026-12-20T10:00:00Z", "failure"),
    carriedMetadataRun(2, "2026-12-20T10:01:00Z"),
    carriedMetadataRun(3, "2026-12-20T10:02:00Z"),
  ];
  assertEquals(
    priorGateVerdict(runs, 3, "fast / format").reason,
    "run 1 for this head passed",
  );
  assertEquals(
    priorGateVerdict(runs, 3).reason,
    "run 1 for this head ended failure",
  );
});

test("a lane fails closed when the run lookup itself fails", async () => {
  const lookup = awaitPriorGateVerdict(
    () => Promise.reject(new Error("GitHub answered 403")),
    2,
    { attempts: 3, pause: () => Promise.resolve(), jobName: "fast / format" },
  );
  const outcome = await lookup.then(
    (verdict) => verdict.ok,
    (error: Error) => error.message,
  );
  assertEquals(outcome, "GitHub answered 403");
});

test("a lane whose gate run never finishes is not carried as passing", async () => {
  const unfinished: PriorRun = {
    ...gateRun(1, "2026-12-20T10:00:00Z", "success"),
    jobs: [{ name: "fast / format", status: "in_progress", conclusion: null }],
  };
  const verdict = await awaitPriorGateVerdict(
    () => Promise.resolve([unfinished, metadataRun(2, "2026-12-20T10:01:00Z")]),
    2,
    { attempts: 2, pause: () => Promise.resolve(), jobName: "fast / format" },
  );
  assertEquals([verdict.ok, verdict.pending], [false, true]);
});
