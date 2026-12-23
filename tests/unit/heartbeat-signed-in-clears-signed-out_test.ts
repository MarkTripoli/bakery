import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { agentComponentKey } from "../../packages/contracts/src/coding-agents.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  agentDetectionColumns,
  dispatchGate,
  harnessBlocked,
  loadHostAgentStates,
} from "../../packages/persistence/src/machine-readiness.ts";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const WORKER_HOST_ID = "00000000-0000-4000-8000-000000000003";

function heartbeatComponent(signIn: string) {
  return {
    componentKey: agentComponentKey("claude_code"),
    kind: "harness",
    actualVersion: "2.1.331",
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt: NOW.toISOString(),
    capabilities: [],
    agentKey: "claude_code",
    signIn,
    detectionTrigger: "schedule",
    source: "builtin",
  } as unknown as Parameters<typeof agentDetectionColumns>[0];
}

function storedHost() {
  const stored = { signIn: "signed_out" as string | null };
  const transaction = {
    query: () =>
      Promise.resolve({
        rows: [{
          agent_key: "claude_code",
          enabled: true,
          sign_in_state: stored.signIn,
        }],
      }),
  } as unknown as PgTransactionClient;
  return { stored, transaction };
}

async function blockedAfter(transaction: PgTransactionClient) {
  const gate = dispatchGate({
    now: NOW,
    connectivity: "online",
    status: "online",
    desiredMode: "accepting",
    credentialGeneration: 1,
    inventoryRevision: 1,
    checks: [],
    agents: await loadHostAgentStates(transaction, WORKER_HOST_ID),
  });
  return harnessBlocked(gate, "claude_code");
}

test("a heartbeat reporting signed_in replaces the signed_out mark and routes the harness again", async () => {
  const host = storedHost();
  assertEquals(await blockedAfter(host.transaction), true);
  host.stored.signIn = agentDetectionColumns(heartbeatComponent("signed_in"))
    .signIn;
  assertEquals(host.stored.signIn, "signed_in");
  assertEquals(await blockedAfter(host.transaction), false);
});
