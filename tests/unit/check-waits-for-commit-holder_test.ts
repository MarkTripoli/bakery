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
import { PLACEMENT_FAULT_CODES } from "../../packages/persistence/src/attempts.ts";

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
  assertEquals(windowTest.includes("and jobs.available_at >"), true);
});

test("a check stays held for a holder that is draining or silent", () => {
  const sql = holderSql();
  const afterCheck = sql.slice(sql.indexOf("jobs.action = 'quality.check'"));
  const [checkBranch, otherBranch] = afterCheck.split("or (");
  assertEquals(checkBranch?.includes("desired_mode"), false);
  assertEquals(otherBranch?.includes("desired_mode = 'accepting'"), true);
  assertEquals(otherBranch?.includes("last_heartbeat_at"), true);
});

test("a check is held only for a holder that is not the claimant and is not archived", () => {
  const sql = holderSql();
  assertEquals(sql.includes("holder_host.id <> $6::uuid"), true);
  assertEquals(sql.includes("holder_host.archived_at is null"), true);
  assertEquals(sql.includes("holder_attempt.status = 'completed'"), true);
});

test("a check job is never held for a machine that already failed it for a missing commit", () => {
  assertEquals(holderSql().includes("faulted_attempt"), true);
});

test("a queued check held for its holder reads as waiting for that machine with no place in line", async () => {
  const fixture = transactionAnswering([
    [],
    [{ run_id: runId, machine: "mini1-build" }],
  ]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    runId,
  ]);
  assertEquals(waits.get(runId), { machine: "mini1-build" });
  assertEquals(fixture.params[1], [
    organizationId,
    [runId],
    [...COMMIT_WRITING_ACTIONS],
    [...PLACEMENT_FAULT_CODES],
  ]);
});

test("a run already waiting on a pinned machine keeps that wait over the holder wait", async () => {
  const fixture = transactionAnswering([
    [{ run_id: runId, machine: "agx32g-build", place: 2 }],
    [{ run_id: runId, machine: "mini1-build" }],
  ]);
  const waits = await readRunSlotWaits(fixture.transaction, organizationId, [
    runId,
  ]);
  assertEquals(waits.get(runId), { machine: "agx32g-build", place: 2 });
});

test("the holder wait reads queued checks through the same holder rule as the claim", () => {
  const sql = RUN_COMMIT_HOLDER_WAITS_SQL;
  assertEquals(sql.includes("slot_job.action = 'quality.check'"), true);
  assertEquals(
    sql.includes(
      runHolderHostSql(
        "slot_job",
        "'00000000-0000-0000-0000-000000000000'::uuid",
        "$3::text[]",
        "$4::text[]",
      ),
    ),
    true,
  );
  assertEquals(sql.includes(MACHINE_SLOTS_FULL_SQL), false);
});
