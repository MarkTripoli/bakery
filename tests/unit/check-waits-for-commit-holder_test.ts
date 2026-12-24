import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  readRunSlotWaits,
  RUN_COMMIT_HOLDER_WAITS_SQL,
  RUN_SLOT_WAITS_SQL,
  slotWaitFields,
} from "../../apps/server/src/modules/work/slot-wait.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";
const holderId = "00000000-0000-4000-8000-000000000003";

type HolderFacts = Readonly<{
  status?: string;
  lastHeartbeatAt?: Date;
  openMaintenance?: boolean;
}>;

function heldCheck(capability: string) {
  return {
    run_id: runId,
    holder_id: holderId,
    machine: "Mac mini",
    action: "quality.check",
    requirements: { capabilities: [capability] },
    agent_config: null,
    input: {},
  };
}

function holderRow(facts: HolderFacts) {
  return {
    os: "macos",
    capabilities: ["git"],
    status: facts.status ?? "online",
    desired_mode: "accepting",
    credential_generation: 1,
    inventory_revision: 1,
    last_heartbeat_at: facts.lastHeartbeatAt ?? new Date(),
    claim_capabilities: ["git"],
    takes_action: true,
    agent_turned_off: false,
    has_installed_agent: false,
    has_enabled_agent: false,
  };
}

function rowsFor(
  query: string,
  facts: HolderFacts,
  held: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  if (query === RUN_SLOT_WAITS_SQL) return [];
  if (query === RUN_COMMIT_HOLDER_WAITS_SQL) return held;
  if (query.includes("left join lateral")) return [holderRow(facts)];
  if (query.includes("kind = 'toolchain'")) return [];
  if (query.includes("select clock_timestamp() as now")) {
    return [{ now: new Date() }];
  }
  if (query.includes("from bakery.worker_checks")) return [];
  if (query.includes("from bakery.worker_agent_settings setting")) return [];
  if (query.includes("from bakery.worker_maintenance_operations")) {
    return [{ open: facts.openMaintenance === true }];
  }
  throw new Error(`unexpected query: ${query}`);
}

async function slotFieldsOfRun(
  facts: HolderFacts,
  held: readonly Record<string, unknown>[] = [heldCheck("git")],
) {
  const transaction = {
    query: (query: string) => {
      const rows = rowsFor(query, facts, held);
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  const waits = await readRunSlotWaits(transaction, organizationId, [runId]);
  return slotWaitFields(waits.get(runId));
}

test("a check held for its commit holder reads the machine with no place in line", async () => {
  assertEquals(await slotFieldsOfRun({}), { slotWaitMachine: "Mac mini" });
});

test("an offline holder releases the check", async () => {
  const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  assertEquals(await slotFieldsOfRun({ lastHeartbeatAt: anHourAgo }), {});
});

test("a draining holder releases the check", async () => {
  assertEquals(await slotFieldsOfRun({ status: "draining" }), {});
});

test("a holder without a capability the check requires releases it", async () => {
  assertEquals(await slotFieldsOfRun({}, [heldCheck("xcode")]), {});
});

test("an open maintenance operation on the holder releases the check", async () => {
  assertEquals(await slotFieldsOfRun({ openMaintenance: true }), {});
});

test("an ineligible first check does not hide a later held one", async () => {
  assertEquals(
    await slotFieldsOfRun({}, [heldCheck("xcode"), heldCheck("git")]),
    { slotWaitMachine: "Mac mini" },
  );
});

test("only an unclaimed queued check of a running step is held", () => {
  for (
    const condition of [
      "slot_step.status = 'running'",
      "slot_job.status = 'queued'",
      "slot_job.action = 'quality.check'",
      "claimed.status in ('leased', 'running', 'awaiting_reconciliation')",
    ]
  ) {
    assertEquals(RUN_COMMIT_HOLDER_WAITS_SQL.includes(condition), true);
  }
});
