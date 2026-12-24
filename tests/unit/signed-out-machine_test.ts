import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  machineBadge,
  machineReason,
  machineRowAction,
} from "../../apps/web/src/pages/machine-state.ts";
import { runWaitOf } from "../../apps/web/src/pages/task-run-wait/run-wait.ts";
import type { WorkerResponse } from "../../apps/web/src/api/client.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { readRunEligibleMachines } from "../../apps/server/src/modules/work/run-query.ts";

const translate = createTranslator({ locale: "en", surface: "unit" });
const queuedAt = "2026-12-22T13:00:00.000Z";

function machine(signedOutAgentKeys: string[]): WorkerResponse {
  return {
    os: "linux",
    status: "online",
    desiredMode: "accepting",
    connectivity: "online",
    readiness: "ready",
    readinessReason: null,
    failedCheckIds: [],
    checks: [],
    capabilities: ["harness:claude_code"],
    slots: 2,
    activeAttemptCount: 0,
    signedOutAgentKeys,
  } as unknown as WorkerResponse;
}

test("a machine whose Claude login expired reads signed out with its fix", () => {
  const expired = machine(["claude_code"]);
  assertEquals(machineBadge(expired), "signedOut");
  assertEquals(machineRowAction(expired), "fix");
  assertEquals(machineReason(expired), {
    kind: "signedOut",
    agents: ["claude"],
  });
  assertEquals(
    translate("machines.reason.signedOut.claude"),
    "Claude is signed out. Run claude auth login on the machine, or sign in again under Accounts.",
  );
});

test("the same machine reads ready again once the login is restored", () => {
  assertEquals(machineBadge(machine([])), "ready");
});

function claimingTransaction(signInByHost: Record<string, string>) {
  const now = new Date("2026-12-22T13:10:00.000Z");
  const answer = (sql: string, values: unknown[]): unknown[] => {
    if (sql.includes("from bakery.jobs job")) {
      return [{
        id: "job",
        requirements: [],
        action: "harness.implement",
        agentConfig: { harness: "claude_code" },
        input: {},
      }];
    }
    if (sql.includes("select id, name, last_heartbeat_at")) {
      return Object.keys(signInByHost).map((id) => ({
        id,
        name: id,
        lastHeartbeatAt: now,
        now,
      }));
    }
    if (sql.includes("latest.claim_capabilities")) {
      return [{
        os: "linux",
        capabilities: ["harness:claude_code"],
        claim_capabilities: ["harness:claude_code"],
        status: "online",
        desired_mode: "accepting",
        credential_generation: 1,
        inventory_revision: 1,
        last_heartbeat_at: now,
        takes_action: true,
        agent_turned_off: false,
        has_installed_agent: true,
        has_enabled_agent: true,
      }];
    }
    if (sql.includes("installed.sign_in_state")) {
      return [{
        agent_key: "claude_code",
        enabled: true,
        sign_in_state: signInByHost[String(values[0])],
      }];
    }
    if (sql.includes("select clock_timestamp() as now")) return [{ now }];
    return [];
  };
  return {
    query: (sql: string, values: unknown[] = []) => {
      const rows = answer(sql, values);
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
}

test("a queued run names the signed-in machines and leaves out the signed-out one", async () => {
  assertEquals(
    await readRunEligibleMachines(
      claimingTransaction({ agx32g: "signed_out", mini: "signed_in" }),
      "organization",
      "run",
    ),
    ["mini"],
  );
});

test("a queued run has no eligible machine when every one is signed out", async () => {
  assertEquals(
    await readRunEligibleMachines(
      claimingTransaction({ agx32g: "signed_out" }),
      "organization",
      "run",
    ),
    [],
  );
});

test("a later queued step still says which machines can take it", () => {
  const facts = {
    status: "running",
    queuedAt,
    now: Date.parse(queuedAt),
    stepStarted: true,
  };
  assertEquals(runWaitOf({ ...facts, eligibleMachines: ["mini"] }), {
    kind: "laterStep",
    machines: ["mini"],
  });
  assertEquals(runWaitOf({ ...facts, eligibleMachines: [] }), {
    kind: "laterStep",
    machines: [],
  });
  assertEquals(
    runWaitOf({ ...facts, eligibleMachines: [], explainedElsewhere: true }),
    null,
  );
  assertEquals(runWaitOf(facts), null);
});
