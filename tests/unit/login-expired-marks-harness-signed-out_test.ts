import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  isLoginExpiredFault,
  markHarnessSignedOutOnLoginExpiry,
} from "../../apps/server/src/modules/execution/attempt-sign-in-expiry.ts";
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

function componentsTransaction(
  components: { agent_key: string; sign_in_state: string }[],
) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      const rows = components
        .filter((component) => component.sign_in_state === "signed_out")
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
