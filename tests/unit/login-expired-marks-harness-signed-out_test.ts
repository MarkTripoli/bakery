import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  isLoginExpiredFault,
  markHarnessSignedOutOnLoginExpiry,
} from "../../apps/server/src/modules/execution/attempt-sign-in-expiry.ts";
import {
  dispatchGate,
  harnessBlocked,
  loadHostAgentStates,
} from "../../packages/persistence/src/machine-readiness.ts";
import {
  type MachineTransactionClient,
  signedOutAgentKeysOf,
} from "../../apps/server/src/modules/execution/machines.ts";

const attempt = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  jobId: "00000000-0000-4000-8000-000000000002",
  workerHostId: "00000000-0000-4000-8000-000000000003",
};

function recordingTransaction(rowCount: number) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      return Promise.resolve({ rows: [], rowCount });
    },
  } as unknown as PgTransactionClient;
  return { calls, transaction };
}

test("a login_expired fault is recognised and other faults are not", () => {
  assertEquals(isLoginExpiredFault({ code: "login_expired" }), true);
  assertEquals(isLoginExpiredFault({ code: "quota_exceeded" }), false);
  assertEquals(isLoginExpiredFault(null), false);
});

test("a failed step with login_expired marks the job's harness signed out on that worker", async () => {
  const { calls, transaction } = recordingTransaction(1);
  const marked = await markHarnessSignedOutOnLoginExpiry(transaction, {
    ...attempt,
    status: "failed",
    fault: { code: "login_expired" },
  });
  assertEquals(marked, true);
  assertEquals(calls.length, 1);
  assertEquals(calls[0]?.sql.includes("sign_in_state = 'signed_out'"), true);
  assertEquals(calls[0]?.values, [
    attempt.organizationId,
    attempt.jobId,
    attempt.workerHostId,
  ]);
});

test("other failures and completed steps leave the sign-in state alone", async () => {
  const { calls, transaction } = recordingTransaction(1);
  assertEquals(
    await markHarnessSignedOutOnLoginExpiry(transaction, {
      ...attempt,
      status: "failed",
      fault: { code: "quota_exceeded" },
    }),
    false,
  );
  assertEquals(
    await markHarnessSignedOutOnLoginExpiry(transaction, {
      ...attempt,
      status: "completed",
      fault: { code: "login_expired" },
    }),
    false,
  );
  assertEquals(calls.length, 0);
});

const turnedOffAgentsExcluded =
  /not exists \(\s*select 1\s+from bakery\.worker_agent_settings setting\s[^)]*and not setting\.enabled\s*\)/;

function componentsTransaction(
  components: {
    agent_key: string;
    sign_in_state: string;
    enabled?: boolean;
  }[],
) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      const excludesTurnedOff = turnedOffAgentsExcluded.test(sql);
      const rows = components
        .filter((component) => component.sign_in_state === "signed_out")
        .filter((component) =>
          !excludesTurnedOff || component.enabled !== false
        )
        .map((component) => ({ agent_key: component.agent_key }));
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as MachineTransactionClient;
  return { calls, transaction };
}

test("the workers API projection names the signed out harness for that machine", async () => {
  const { calls, transaction } = componentsTransaction([
    { agent_key: "claude", sign_in_state: "signed_out" },
    { agent_key: "codex", sign_in_state: "signed_in" },
  ]);
  assertEquals(
    await signedOutAgentKeysOf(transaction, attempt.workerHostId),
    ["claude"],
  );
  assertEquals(calls[0]?.values, [attempt.workerHostId]);
  assertEquals(calls[0]?.sql.includes("sign_in_state = 'signed_out'"), true);
});

test("a later successful probe leaves no signed out harness in the projection", async () => {
  const { transaction } = componentsTransaction([
    { agent_key: "claude", sign_in_state: "signed_in" },
  ]);
  assertEquals(
    await signedOutAgentKeysOf(transaction, attempt.workerHostId),
    [],
  );
});

test("a turned-off agent is not reported as signed out", async () => {
  const { transaction } = componentsTransaction([
    { agent_key: "claude", sign_in_state: "signed_out", enabled: false },
    { agent_key: "codex", sign_in_state: "signed_out", enabled: true },
  ]);
  assertEquals(
    await signedOutAgentKeysOf(transaction, attempt.workerHostId),
    ["codex"],
  );
});

const NOW = new Date("2026-12-22T12:45:00.000Z");

function hostWithSignIns(initial: Record<string, string>) {
  const signIns = new Map(Object.entries(initial));
  const transaction = {
    query: (sql: string) => {
      if (sql.trimStart().startsWith("update")) {
        let changed = 0;
        for (const [agentKey, signIn] of signIns) {
          if (agentKey === "claude_code" && signIn !== "signed_out") {
            signIns.set(agentKey, "signed_out");
            changed += 1;
          }
        }
        return Promise.resolve({ rows: [], rowCount: changed });
      }
      const rows = [...signIns].map(([agent_key, sign_in_state]) => ({
        agent_key,
        enabled: true,
        sign_in_state,
      }));
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
  return {
    transaction: transaction as unknown as PgTransactionClient,
    probeReports(agentKey: string, signIn: string) {
      signIns.set(agentKey, signIn);
    },
  };
}

async function claimGateOf(transaction: PgTransactionClient) {
  return dispatchGate({
    now: NOW,
    connectivity: "online",
    status: "online",
    desiredMode: "accepting",
    credentialGeneration: 1,
    inventoryRevision: 1,
    checks: [],
    agents: await loadHostAgentStates(transaction, attempt.workerHostId),
  });
}

test("a login_expired failure makes the claim gate skip that harness only, and a later signed_in probe routes it again", async () => {
  const host = hostWithSignIns({
    claude_code: "signed_in",
    codex: "signed_in",
  });
  assertEquals(
    harnessBlocked(await claimGateOf(host.transaction), "claude_code"),
    false,
  );

  await markHarnessSignedOutOnLoginExpiry(host.transaction, {
    ...attempt,
    status: "failed",
    fault: { code: "login_expired" },
  });
  const blocked = await claimGateOf(host.transaction);
  assertEquals(blocked.allBlocked, false);
  assertEquals(harnessBlocked(blocked, "claude_code"), true);
  assertEquals(harnessBlocked(blocked, "codex"), false);

  host.probeReports("claude_code", "signed_in");
  const recovered = await claimGateOf(host.transaction);
  assertEquals(harnessBlocked(recovered, "claude_code"), false);
  assertEquals(recovered.failedChecks, []);
});

test("a failed harness login probe blocks the harness at the claim gate", async () => {
  const host = hostWithSignIns({ claude_code: "signed_out" });
  const gate = await claimGateOf(host.transaction);
  assertEquals(harnessBlocked(gate, "claude_code"), true);
  assertEquals(gate.failedChecks, [{
    checkId: "capability:harness:claude_code",
    reason: "sign_in",
  }]);
});

test("a harness already signed out reports no change", async () => {
  const { transaction } = recordingTransaction(0);
  assertEquals(
    await markHarnessSignedOutOnLoginExpiry(transaction, {
      ...attempt,
      status: "failed",
      fault: { code: "login_expired" },
    }),
    false,
  );
});
