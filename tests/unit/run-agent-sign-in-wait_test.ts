import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  AGENT_NOT_ENABLED,
  AGENT_SIGNED_OUT,
  agentWaitFields,
  readRunsWaitingOnAgent,
  readTurnsWaitingOnAgent,
} from "../../apps/server/src/modules/execution/worker-agents.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000002";
const machine = {
  workerHostId: "00000000-0000-4000-8000-000000000004",
  name: "Mac mini",
};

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

test("a run whose agent sign-in expired on its machine reads agent_signed_out", async () => {
  const fixture = recordingTransaction([{
    subject_id: runId,
    agent_key: "claude_code",
    reason: AGENT_SIGNED_OUT,
    machines: [machine],
  }]);
  const waits = await readRunsWaitingOnAgent(
    fixture.transaction,
    organizationId,
    [runId],
  );
  assertEquals(agentWaitFields(waits.get(runId)), {
    agentWaitReason: "agent_signed_out",
    agentWaitAgentKey: "claude_code",
    agentWaitMachines: [machine],
  });
  assertEquals(fixture.params[0], [organizationId, [runId]]);
});

test("the run read asks for signed-out machines only where the agent is on", async () => {
  const fixture = recordingTransaction([]);
  await readRunsWaitingOnAgent(fixture.transaction, organizationId, [runId]);
  const query = fixture.sql[0] ?? "";
  assertEquals(
    query.includes(
      "setting.enabled and component.sign_in_state = 'signed_out'",
    ),
    true,
  );
  assertEquals(
    query.includes(
      "setting.enabled and component.sign_in_state is distinct from 'signed_out'",
    ),
    true,
  );
  assertEquals(query.includes(`then '${AGENT_SIGNED_OUT}'`), true);
  assertEquals(query.includes(`then '${AGENT_NOT_ENABLED}'`), true);
});

test("a run pinned to one machine is judged by that machine's sign-in", async () => {
  const fixture = recordingTransaction([]);
  await readRunsWaitingOnAgent(fixture.transaction, organizationId, [runId]);
  assertEquals(
    fixture.sql[0]?.includes(
      "host.id::text = job.requirements->>'workerHostId'",
    ),
    true,
  );
});

test("a turned-off agent still wins over an expired sign-in for the same job", async () => {
  const fixture = recordingTransaction([]);
  await readRunsWaitingOnAgent(fixture.transaction, organizationId, [runId]);
  const query = fixture.sql[0] ?? "";
  assertEquals(
    query.indexOf(`then '${AGENT_NOT_ENABLED}'`) <
      query.indexOf(`then '${AGENT_SIGNED_OUT}'`),
    true,
  );
});

test("turns keep reading only the turned-off agent reason", async () => {
  const fixture = recordingTransaction([]);
  await readTurnsWaitingOnAgent(fixture.transaction, organizationId, [runId]);
  const query = fixture.sql[0] ?? "";
  assertEquals(query.includes(`then '${AGENT_NOT_ENABLED}'`), true);
  assertEquals(query.includes(AGENT_SIGNED_OUT), false);
});

test("a run that waits on nothing reads no agent wait", async () => {
  const fixture = recordingTransaction([]);
  const waits = await readRunsWaitingOnAgent(
    fixture.transaction,
    organizationId,
    [runId],
  );
  assertEquals(agentWaitFields(waits.get(runId)), {
    agentWaitReason: null,
    agentWaitAgentKey: null,
    agentWaitMachines: [],
  });
});
