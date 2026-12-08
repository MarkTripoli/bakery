import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { readRunPlacementReason } from "../../apps/server/src/modules/work/run-query.ts";
import { claimableRunStepSql } from "../../packages/persistence/src/claims.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";
const jobId = "00000000-0000-4000-8000-000000000003";
const machineId = "00000000-0000-4000-8000-000000000004";

function placementTransaction(options: {
  queued?: boolean;
  machines?: readonly {
    id: string;
    lastHeartbeatAt: Date | string | null;
    now: Date;
  }[];
  permitted?: boolean;
  requirements?: string[];
}): {
  transaction: PgTransactionClient;
  sql: string[];
  placementQueries: number;
} {
  const sql: string[] = [];
  let placementQueries = 0;
  const answer = (sql: string) => {
    if (sql.includes("from bakery.jobs job")) {
      const requirements = options.requirements ?? ["model"];
      return {
        rows: options.queued ? [{ id: jobId, requirements }] : [],
        rowCount: 1,
      };
    }
    if (sql.includes("from bakery.worker_hosts")) {
      return {
        rows: options.machines ?? [],
        rowCount: 1,
      };
    }
    if (sql.includes("job.agent_config")) {
      return {
        rows: [{
          harness: "codex",
          provider: "openai",
          billingRoute: "account",
          applicationId: null,
          requestedBy: organizationId,
          requesterActive: true,
        }],
        rowCount: 1,
      };
    }
    if (sql.includes("from bakery.worker_provider_bindings")) {
      placementQueries += 1;
      return {
        rows: options.permitted
          ? [{ id: "placement-id", permitted: true }]
          : [{ id: "placement-id", permitted: false }],
        rowCount: 1,
      };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  return {
    transaction: {
      query: (query: string) => {
        sql.push(query);
        return Promise.resolve(answer(query));
      },
    } as PgTransactionClient,
    sql,
    get placementQueries() {
      return placementQueries;
    },
  };
}

function onlineMachine(id = machineId) {
  const now = new Date("2026-12-08T12:00:00.000Z");
  return {
    id,
    lastHeartbeatAt: new Date(now.getTime() - 1_000),
    now,
  };
}

test("run placement reason explains queued jobs without an online machine", async () => {
  const fixture = placementTransaction({ queued: true });
  assertEquals(
    await readRunPlacementReason(
      fixture.transaction,
      organizationId,
      runId,
    ),
    "no_machine_online",
  );
  assertEquals(fixture.placementQueries, 0);
});

test("run placement reason explains queued jobs without a permitted account", async () => {
  const fixture = placementTransaction({
    queued: true,
    machines: [onlineMachine()],
    permitted: false,
  });
  assertEquals(
    await readRunPlacementReason(
      fixture.transaction,
      organizationId,
      runId,
    ),
    "no_permitted_account",
  );
});

test("run placement reason is absent when no queued job needs placement", async () => {
  assertEquals(
    await readRunPlacementReason(
      placementTransaction({ queued: false }).transaction,
      organizationId,
      runId,
    ),
    undefined,
  );
});

test("a queued job that needs no model is not blamed on accounts", async () => {
  assertEquals(
    await readRunPlacementReason(
      placementTransaction({
        queued: true,
        machines: [onlineMachine()],
        permitted: false,
        requirements: ["git"],
      }).transaction,
      organizationId,
      runId,
    ),
    undefined,
  );
});

test("placement uses the claim path run-job eligibility predicate", async () => {
  const fixture = placementTransaction({ queued: true });
  await readRunPlacementReason(fixture.transaction, organizationId, runId);
  const jobsQuery = fixture.sql.find((sql) =>
    sql.includes("from bakery.jobs job")
  );
  assertEquals(
    jobsQuery?.includes("job.available_at <= clock_timestamp()"),
    true,
  );
  assertEquals(jobsQuery?.includes("job.status = 'queued'"), true);
  assertEquals(jobsQuery?.includes(claimableRunStepSql("job")), true);
  assertEquals(jobsQuery?.includes("candidate_run.status not in"), true);
  assertEquals(jobsQuery?.includes("candidate_step.status not in"), true);
  assertEquals(jobsQuery?.includes("candidate_task.status not in"), true);
  assertEquals(
    jobsQuery?.includes("candidate_task.current_run_id = candidate_run.id"),
    true,
  );
});

test("stale hosts do not count as online placement machines", async () => {
  const now = new Date("2026-12-08T12:00:00.000Z");
  const fixture = placementTransaction({
    queued: true,
    machines: [{
      id: machineId,
      lastHeartbeatAt: new Date(now.getTime() - 120_000),
      now,
    }],
  });
  assertEquals(
    await readRunPlacementReason(fixture.transaction, organizationId, runId),
    "no_machine_online",
  );
  assertEquals(fixture.placementQueries, 0);
});

test("account placement checks are capped when many hosts are online", async () => {
  const fixture = placementTransaction({
    queued: true,
    machines: Array.from(
      { length: 40 },
      (_, index) =>
        onlineMachine(
          `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
        ),
    ),
    permitted: false,
  });
  assertEquals(
    await readRunPlacementReason(fixture.transaction, organizationId, runId),
    undefined,
  );
  assertEquals(fixture.placementQueries, 32);
});
