import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { safeWorkerProjection } from "../../apps/server/src/modules/execution/machines.ts";
import { WorkerRequestError } from "../../apps/worker/src/client.ts";
import {
  forgetDeliveredRenewalDeadlines,
  MAX_RENEWAL_DEADLINE_ATTEMPTS,
  recordRenewalDeadline,
  renewalDeadlineFields,
} from "../../apps/worker/src/renewal-deadlines.ts";
import { recordRenewalDeadlines } from "../../packages/persistence/src/heartbeat.ts";

const NOW = new Date("2026-12-22T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const HOST_ID = "00000000-0000-4000-8000-000000000001";
const deadline = new WorkerRequestError("WORKER_REQUEST_DEADLINE", null, true);

test("the worker counts deadlines per attempt and resends until the attempt ends", () => {
  const counts = new Map<string, number>();
  recordRenewalDeadline(counts, "a", deadline);
  recordRenewalDeadline(counts, "a", deadline);
  recordRenewalDeadline(
    counts,
    "b",
    new WorkerRequestError("LEASE_FENCED", 409, false),
  );
  const sent = renewalDeadlineFields(counts).renewalDeadlines!;
  assertEquals(sent, [{ attemptId: "a", count: 2 }]);
  forgetDeliveredRenewalDeadlines(counts, sent, new Set(["a"]));
  assertEquals(renewalDeadlineFields(counts).renewalDeadlines, sent);
  recordRenewalDeadline(counts, "a", deadline);
  forgetDeliveredRenewalDeadlines(counts, sent, new Set());
  assertEquals(renewalDeadlineFields(counts).renewalDeadlines, [
    { attemptId: "a", count: 3 },
  ]);
  forgetDeliveredRenewalDeadlines(
    counts,
    [{ attemptId: "a", count: 3 }],
    new Set(),
  );
  assertEquals(renewalDeadlineFields(counts), {});
});

test("the worker keeps a bounded number of attempts", () => {
  const counts = new Map<string, number>();
  for (let index = 0; index <= MAX_RENEWAL_DEADLINE_ATTEMPTS; index++) {
    recordRenewalDeadline(counts, `attempt-${index}`, deadline);
  }
  assertEquals(counts.size, MAX_RENEWAL_DEADLINE_ATTEMPTS);
  assertEquals(counts.has("attempt-0"), false);
});

test("the server only raises the count of the reporting host's attempts", async () => {
  const statements: { sql: string; parameters: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, parameters: unknown[]) => {
      statements.push({ sql, parameters });
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  };
  await recordRenewalDeadlines(
    transaction as never,
    { id: HOST_ID, organizationId: "organization" },
    [{ attemptId: "attempt", count: 3 }],
    NOW,
  );
  assertEquals(statements.length, 1);
  assert(statements[0]!.sql.includes("worker_host_id = $2"));
  assert(statements[0]!.sql.includes("renewal_deadline_count < $4"));
  assertEquals(statements[0]!.parameters, [
    "organization",
    HOST_ID,
    "attempt",
    3,
    NOW,
  ]);
});

async function machineRead(rows: { count: number; lastAt: Date }[]) {
  const host = {
    id: HOST_ID,
    organization_id: "00000000-0000-4000-8000-000000000002",
    principal_id: "00000000-0000-4000-8000-000000000003",
    name: "agx32g",
    os: "linux",
    architecture: "arm64",
    capabilities: [],
    toolchain_versions: {},
    slots: 1,
    status: "online",
    desired_mode: "accepting",
    last_heartbeat_at: NOW,
    credential_generation: 1,
    inventory_revision: 1,
    archived_at: null,
    cleanup_state: "not_requested",
    cleanup_requested_at: null,
    cleanup_confirmed_at: null,
    created_at: NOW,
    updated_at: NOW,
    version: 1,
    now: NOW,
    active_attempt_count: 0,
    worker_version: null,
    worker_update_state: null,
    worker_update_target: null,
    worker_update_detail: null,
    worker_update_reason: null,
    worker_update_at: null,
  };
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("from bakery.worker_hosts host")) {
        return Promise.resolve({ rows: [host], rowCount: 1 });
      }
      if (sql.includes("renewal_deadline_count as count")) {
        return Promise.resolve({ rows, rowCount: rows.length });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  };
  return await safeWorkerProjection(transaction as never, HOST_ID);
}

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

test("two recent deadlines are not yet shown on the machine", async () => {
  const read = await machineRead([{ count: 2, lastAt: hoursAgo(1) }]);
  assertEquals(read?.renewalDeadlines, undefined);
});

test("three recent deadlines are shown with the latest time", async () => {
  const read = await machineRead([
    { count: 2, lastAt: hoursAgo(5) },
    { count: 1, lastAt: hoursAgo(1) },
  ]);
  assertEquals(read?.renewalDeadlines, {
    count: 3,
    lastAt: hoursAgo(1).toISOString(),
  });
});

test("deadlines older than 24 hours are dropped", async () => {
  const read = await machineRead([
    { count: 50, lastAt: hoursAgo(25) },
    { count: 2, lastAt: hoursAgo(1) },
  ]);
  assertEquals(read?.renewalDeadlines, undefined);
});
