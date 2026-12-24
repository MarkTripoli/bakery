import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readAttemptRows } from "../../apps/server/src/modules/execution/attempt-read-query.ts";
import { runOutcomeState } from "../../apps/web/src/pages/run-outcome.ts";
import { recordRenewalDeadlines } from "../../packages/persistence/src/heartbeat.ts";

const AT = "2026-12-22T00:00:00.000Z";

type Evidence = {
  attemptStatus: "lost" | "quarantined" | "failed";
  renewalDeadlineCount: number;
  quarantineAudited: boolean;
  reclaimReason: string | null;
  reasonCode?: string;
};

const nothing: Evidence = {
  attemptStatus: "lost",
  renewalDeadlineCount: 0,
  quarantineAudited: false,
  reclaimReason: null,
};

async function readAttempt(evidence: Evidence) {
  const identity = {
    id: crypto.randomUUID(),
    jobId: crypto.randomUUID(),
    taskId: crypto.randomUUID(),
    runStepId: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    workerName: "agx32g",
    attemptNo: 1,
    status: evidence.attemptStatus,
    isCurrent: false,
    leaseState: "lost",
    leaseExpiresAt: AT,
    startedAt: AT,
    endedAt: AT,
    createdAt: AT,
    updatedAt: AT,
  };
  const transaction = {
    query: () =>
      Promise.resolve({
        rows: [{ identity, outcome: { ...evidence } }],
        rowCount: 1,
      }),
  };
  const rows = await readAttemptRows(transaction as never, {
    organizationId: crypto.randomUUID(),
    jobId: identity.jobId,
    taskId: identity.taskId,
    afterId: null,
    afterDate: null,
    limit: 1,
  });
  return rows[0]!;
}

async function reasonFor(evidence: Partial<Evidence>) {
  return (await readAttempt({ ...nothing, ...evidence })).outcome.reasonCode;
}

test("a lost or quarantined attempt names the first cause its evidence shows", async () => {
  const cases = [
    [
      { renewalDeadlineCount: 1, reclaimReason: "lease_expired" },
      "renewal_deadline",
    ],
    [{ attemptStatus: "quarantined", quarantineAudited: true }, "lease_fenced"],
    [
      { quarantineAudited: true, reclaimReason: "lease_expired" },
      "lease_fenced",
    ],
    [{ reclaimReason: "worker_restarted" }, "lease_fenced"],
    [{ reclaimReason: "lease_expired" }, "lease_expired"],
    [{}, "lease_fenced"],
    [{ attemptStatus: "quarantined" }, null],
    [{ attemptStatus: "failed", renewalDeadlineCount: 4 }, null],
  ] as const;
  for (const [evidence, expected] of cases) {
    assertEquals(await reasonFor(evidence), expected, JSON.stringify(evidence));
  }
});

test("an explicit fault reason wins over lease evidence", async () => {
  assertEquals(
    await reasonFor({ reasonCode: "quota_exceeded", renewalDeadlineCount: 3 }),
    "quota_exceeded",
  );
});

test("a deadline report arriving after the loss changes the cause", async () => {
  const evidence: Evidence = { ...nothing, reclaimReason: "lease_expired" };
  assertEquals(
    (await readAttempt(evidence)).outcome.reasonCode,
    "lease_expired",
  );
  const transaction = {
    query: (_sql: string, parameters: unknown[]) => {
      evidence.renewalDeadlineCount = parameters[3] as number;
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  };
  await recordRenewalDeadlines(
    transaction as never,
    { id: crypto.randomUUID(), organizationId: crypto.randomUUID() },
    [{ attemptId: crypto.randomUUID(), count: 2 }],
    new Date(AT),
  );
  assertEquals(
    (await readAttempt(evidence)).outcome.reasonCode,
    "renewal_deadline",
  );
});

test("the run page shows both new causes as a lost lease", async () => {
  for (
    const evidence of [{ renewalDeadlineCount: 1 }, { quarantineAudited: true }]
  ) {
    const attempt = await readAttempt({ ...nothing, ...evidence });
    assertEquals(
      runOutcomeState({ ...attempt, leaseState: "unknown" }),
      "lost-lease",
    );
  }
});
