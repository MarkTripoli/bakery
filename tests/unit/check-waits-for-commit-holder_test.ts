import { test } from "node:test";
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "../helpers/assert.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  createClaimsRepository,
  runHolderHostSql,
} from "../../packages/persistence/src/claims.ts";
import { machineHeardSql } from "../../packages/persistence/src/machine-readiness.ts";
import {
  readRunSlotWaits,
  RUN_COMMIT_HOLDER_WAITS_SQL,
  slotWaitFields,
} from "../../apps/server/src/modules/work/slot-wait.ts";
import { slotWaitStatusOf } from "../../apps/web/src/pages/task-run-wait/run-wait.ts";

const HOST_ID = "00000000-0000-4000-8000-0000000000a1";
const HOLDER_ID = "00000000-0000-4000-8000-0000000000a2";
const ORGANIZATION_ID = "00000000-0000-4000-8000-0000000000b1";
const JOB_ID = "00000000-0000-4000-8000-0000000000c1";
const RUN_ID = "00000000-0000-4000-8000-0000000000d1";
const ADMISSION_REACHED = "ADMISSION_REACHED";
const NOW = new Date("2026-12-23T12:00:00.000Z");
const ONE_HOUR_MS = 60 * 60 * 1000;

type Holder = Readonly<{
  status: string;
  desiredMode: string;
  lastHeartbeatAt: Date;
}>;

const ACCEPTING_HOLDER: Holder = {
  status: "online",
  desiredMode: "accepting",
  lastHeartbeatAt: NOW,
};

const CHECK_CANDIDATE = {
  id: JOB_ID,
  action: "quality.check",
  requirements: { capabilities: [] },
  input: {},
  current_checkpoints: [],
  agent_config: {},
  skill_refs: [],
  context_inputs: [],
  agent_version_id: null,
  billing: null,
  installation_reservation_id: null,
  current_fence: "0",
  agent_session_id: null,
  acts_for_principal_id: null,
  acts_for_principal_type: null,
  original_traceparent: null,
  run_step_id: null,
  written_folder_id: null,
  run_holder_host_id: HOLDER_ID,
};

function holderRow(holder: Holder) {
  return {
    os: "linux",
    capabilities: ["git"],
    status: holder.status,
    desired_mode: holder.desiredMode,
    credential_generation: 1,
    inventory_revision: 1,
    last_heartbeat_at: holder.lastHeartbeatAt,
    claim_capabilities: ["git"],
    takes_action: true,
    agent_turned_off: false,
    has_installed_agent: false,
    has_enabled_agent: false,
  };
}

function claimTransaction(holder: Holder) {
  let fetched = false;
  const answer = (rows: unknown[]) => Promise.resolve({ rows });
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("declare claim_candidates")) return answer([]);
      if (sql.includes("fetch forward 1 from claim_candidates")) {
        if (fetched) return answer([]);
        fetched = true;
        return answer([CHECK_CANDIDATE]);
      }
      if (sql.includes("from bakery.worker_hosts host")) {
        return answer([holderRow(holder)]);
      }
      if (sql.includes("select clock_timestamp() as now")) {
        return answer([{ now: NOW }]);
      }
      if (sql.includes("bakery.worker_maintenance_operations")) {
        return answer([{ open: false }]);
      }
      if (
        [
          "bakery.worker_components",
          "bakery.worker_checks",
          "pg_advisory_xact_lock_shared",
          "organization_spend_settings",
          "savepoint claim_candidate",
          "close claim_candidates",
        ].some((known) => sql.includes(known))
      ) {
        return answer([]);
      }
      return Promise.reject(new Error(ADMISSION_REACHED));
    },
  } as unknown as PgTransactionClient;
  return transaction;
}

function claimPastHolder(holder: Holder) {
  const repository = createClaimsRepository(
    claimTransaction(holder),
    {
      host: {
        id: HOST_ID,
        organizationId: ORGANIZATION_ID,
        capabilities: ["git"],
        os: "linux",
      },
    } as unknown as Parameters<typeof createClaimsRepository>[1],
  );
  return repository.findClaimableJob({
    organizationId: ORGANIZATION_ID,
    requestedCapabilities: ["git"],
    supportedActions: undefined,
    metadata: { requestId: "request", traceId: "trace" },
    principalId: null,
  });
}

async function assertReleasedBy(holder: Holder) {
  await assertRejects(() => claimPastHolder(holder), Error, ADMISSION_REACHED);
}

const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();

test("a check is held for an online accepting holder", async () => {
  assertEquals(await claimPastHolder(ACCEPTING_HOLDER), null);
});

test("a check is released by a holder whose status is draining", async () => {
  await assertReleasedBy({ ...ACCEPTING_HOLDER, status: "draining" });
});

test("a check is released by a holder asked to drain", async () => {
  await assertReleasedBy({ ...ACCEPTING_HOLDER, desiredMode: "draining" });
});

test("a check is released by an offline holder", async () => {
  await assertReleasedBy({
    ...ACCEPTING_HOLDER,
    lastHeartbeatAt: new Date(NOW.getTime() - ONE_HOUR_MS),
  });
});

test("a check and any other step share the release rules and differ only in how long they wait", () => {
  const sql = oneLine(runHolderHostSql("jobs", "$1", "$2", "$3"));
  assertEquals(
    sql.slice(sql.indexOf("holder_host.archived_at")),
    oneLine(
      `holder_host.archived_at is null
       and holder_host.desired_mode = 'accepting'
       and ${machineHeardSql("holder_host")}
       and jobs.available_at >
         clock_timestamp() - make_interval(secs => case
           when jobs.action = 'quality.check'
           then 21600
           else 600 end)
       )`,
    ),
  );
});

test("a waiting check reads the holder's name and no place in line", async () => {
  const transaction = {
    query: (sql: string) =>
      Promise.resolve({
        rows: sql === RUN_COMMIT_HOLDER_WAITS_SQL
          ? [{ run_id: RUN_ID, machine: "Mac mini" }]
          : [],
      }),
  } as unknown as PgTransactionClient;
  const waits = await readRunSlotWaits(transaction, ORGANIZATION_ID, [RUN_ID]);
  assertEquals(slotWaitFields(waits.get(RUN_ID)), {
    slotWaitMachine: "Mac mini",
  });
});

test("the run page does not name a draining holder", () => {
  assertStringIncludes(
    RUN_COMMIT_HOLDER_WAITS_SQL,
    "slot_host.status <> 'draining'",
  );
});

test("a wait without a place reads as waiting for the commit holder", () => {
  assertEquals(
    slotWaitStatusOf({ machine: "Mac mini" }),
    "waitingForCommitHolder",
  );
  assertEquals(
    slotWaitStatusOf({ machine: "Mac mini", place: 1 }),
    "waitingForSlot",
  );
});
