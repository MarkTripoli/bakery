import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { CURRENT_TASK_STATUS } from "../../apps/server/src/modules/work/postgres.ts";
import {
  MACHINE_SLOTS_FULL_SQL,
  PLACE_IN_LINE_SQL,
  readRunSlotWaits,
  RUN_SLOT_WAITS_SQL,
  runWaitsForSlotSql,
  slotWaitFields,
} from "../../apps/server/src/modules/work/slot-wait.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const firstRunId = "00000000-0000-4000-8000-000000000002";
const secondRunId = "00000000-0000-4000-8000-000000000003";

function recordingTransaction(rows: readonly Record<string, unknown>[]) {
  const sql: string[] = [];
  const params: unknown[][] = [];
  return {
    sql,
    params,
    transaction: {
      query: (query: string, values: unknown[]) => {
        sql.push(query);
        params.push(values);
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    } as unknown as PgTransactionClient,
  };
}

test("a second run pinned to a full one-slot machine reads waiting for a slot there with its place", async () => {
  const fixture = recordingTransaction([{
    run_id: secondRunId,
    machine: "Mac mini",
    place: 1,
  }]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    firstRunId,
    secondRunId,
  ]);
  assertEquals(slotWaitFields(waits.get(secondRunId)), {
    slotWaitMachine: "Mac mini",
    slotWaitPlace: 1,
  });
  assertEquals(slotWaitFields(waits.get(firstRunId)), {});
  assertEquals(fixture.sql[0], RUN_SLOT_WAITS_SQL);
  assertEquals(fixture.params[0], [organizationId, [firstRunId, secondRunId]]);
});

test("a place read as text still reads as a number", async () => {
  const fixture = recordingTransaction([{
    run_id: secondRunId,
    machine: "Mac mini",
    place: "3",
  }]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    secondRunId,
  ]);
  assertEquals(waits.get(secondRunId), { machine: "Mac mini", place: 3 });
});

test("the slot read waits only on the machine the step is pinned to while its slots are full", () => {
  assertEquals(
    RUN_SLOT_WAITS_SQL.includes(
      "slot_host.id::text = slot_job.requirements->>'workerHostId'",
    ),
    true,
  );
  assertEquals(RUN_SLOT_WAITS_SQL.includes(MACHINE_SLOTS_FULL_SQL), true);
  assertEquals(
    MACHINE_SLOTS_FULL_SQL.includes(") >= slot_host.slots"),
    true,
  );
  assertEquals(
    MACHINE_SLOTS_FULL_SQL.includes(
      "live_attempt.lease_expires_at > clock_timestamp()",
    ),
    true,
  );
  assertEquals(RUN_SLOT_WAITS_SQL.includes("slot_job.status = 'queued'"), true);
});

test("a step a machine already claimed does not wait for a slot", () => {
  assertEquals(
    RUN_SLOT_WAITS_SQL.includes(
      "claimed.status in ('leased', 'running', 'awaiting_reconciliation')",
    ),
    true,
  );
});

test("the place in line counts queued jobs pinned to the same machine ahead in claim order", () => {
  assertEquals(RUN_SLOT_WAITS_SQL.includes(PLACE_IN_LINE_SQL), true);
  assertEquals(
    PLACE_IN_LINE_SQL.includes(
      "ahead.requirements->>'workerHostId' = slot_job.requirements->>'workerHostId'",
    ),
    true,
  );
  assertEquals(
    PLACE_IN_LINE_SQL.includes("ahead.priority > slot_job.priority"),
    true,
  );
  assertEquals(
    PLACE_IN_LINE_SQL.includes(
      "(ahead.available_at, ahead.id) < (slot_job.available_at, slot_job.id)",
    ),
    true,
  );
  assertEquals(PLACE_IN_LINE_SQL.startsWith("(1 + "), true);
});

test("a task whose run waits for a slot lists as queued, and as active once the slot frees", () => {
  assertEquals(
    CURRENT_TASK_STATUS.includes(
      `when ${runWaitsForSlotSql("run")} then 'queued'`,
    ),
    true,
  );
  assertEquals(
    runWaitsForSlotSql("run").includes(MACHINE_SLOTS_FULL_SQL),
    true,
  );
  assertEquals(
    runWaitsForSlotSql("run").includes("slot_run.id = run.id"),
    true,
  );
});

test("no runs to read asks nothing", async () => {
  const fixture = recordingTransaction([]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, []);
  assertEquals(waits.size, 0);
  assertEquals(fixture.sql.length, 0);
});

test("a run that waits on no slot reads no slot fields", async () => {
  const fixture = recordingTransaction([]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    firstRunId,
  ]);
  assertEquals(slotWaitFields(waits.get(firstRunId)), {});
});
