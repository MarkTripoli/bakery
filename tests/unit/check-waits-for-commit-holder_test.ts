import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  MACHINE_SLOTS_FULL_SQL,
  readRunSlotWaits,
  RUN_COMMIT_HOLDER_WAITS_SQL,
} from "../../apps/server/src/modules/work/slot-wait.ts";
import {
  COMMIT_BOUND_ACTION,
  COMMIT_WRITING_ACTIONS,
  runHolderHostSql,
} from "../../packages/persistence/src/claims.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";

function transactionAnswering(answers: readonly (readonly unknown[])[]) {
  const params: unknown[][] = [];
  let next = 0;
  return {
    params,
    transaction: {
      query: (_sql: string, values: unknown[]) => {
        params.push(values);
        const rows = answers[next++] ?? [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    } as unknown as PgTransactionClient,
  };
}

const holderSql = () =>
  runHolderHostSql("jobs", "$6::uuid", "$7::text[]", "$8::text[]");

test("a check is held for the run's commit holder with no time limit", () => {
  const sql = holderSql();
  assertEquals(COMMIT_BOUND_ACTION, "quality.check");
  assertEquals(sql.includes("jobs.action = 'quality.check'"), true);
  assertEquals(
    sql.includes("earlier_job.action = any($7::text[])"),
    true,
  );
  assertEquals(sql.includes("holder_host.id <> $6::uuid"), true);
});

test("a check does not stop waiting for its holder while other steps still time out", () => {
  const sql = holderSql();
  const windowTest = sql.slice(sql.indexOf("jobs.action = 'quality.check'"));
  assertEquals(windowTest.includes("jobs.available_at >"), true);
  assertEquals(windowTest.includes("or jobs.available_at >"), true);
});

test("a check job is never held for a machine that already failed it for a missing commit", () => {
  assertEquals(holderSql().includes("faulted_attempt"), true);
});

test("a queued check whose holder machine has no free slot reads as waiting for that machine", async () => {
  const fixture = transactionAnswering([
    [],
    [{ run_id: runId, machine: "mini1-build", place: 1 }],
  ]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    runId,
  ]);
  assertEquals(waits.get(runId), { machine: "mini1-build", place: 1 });
  assertEquals(fixture.params[1], [
    organizationId,
    [runId],
    [...COMMIT_WRITING_ACTIONS],
  ]);
});

test("a run already waiting on a pinned machine keeps that wait over the holder wait", async () => {
  const fixture = transactionAnswering([
    [{ run_id: runId, machine: "agx32g-build", place: 2 }],
    [{ run_id: runId, machine: "mini1-build", place: 1 }],
  ]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    runId,
  ]);
  assertEquals(waits.get(runId), { machine: "agx32g-build", place: 2 });
});

test("the holder wait reads only unpinned queued checks while the holder's slots are full", () => {
  const sql = RUN_COMMIT_HOLDER_WAITS_SQL;
  assertEquals(sql.includes("slot_job.action = 'quality.check'"), true);
  assertEquals(
    sql.includes("slot_job.requirements->>'workerHostId' is null"),
    true,
  );
  assertEquals(sql.includes("earlier_job.action = any($3::text[])"), true);
  assertEquals(sql.includes(MACHINE_SLOTS_FULL_SQL), true);
});
