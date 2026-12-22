import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  blockedHarnessAgentKeys,
  dispatchGate,
  harnessBlocked,
  type HostAgentState,
} from "../../packages/persistence/src/machine-readiness.ts";

const NOW = new Date("2026-12-22T12:45:00.000Z");

function gateFor(agents: HostAgentState[]) {
  return dispatchGate({
    now: NOW,
    connectivity: "online",
    status: "online",
    desiredMode: "accepting",
    credentialGeneration: 1,
    inventoryRevision: 1,
    checks: [],
    agents,
  });
}

test("an expired Claude sign-in blocks Claude placement and nothing else", () => {
  const gate = gateFor([
    { agentKey: "claude_code", enabled: true, signIn: "signed_out" },
    { agentKey: "codex", enabled: true, signIn: "signed_in" },
  ]);
  assertEquals(gate.allBlocked, false);
  assertEquals(blockedHarnessAgentKeys(gate), ["claude_code"]);
  assertEquals(harnessBlocked(gate, "claude_code"), true);
  assertEquals(harnessBlocked(gate, "codex"), false);
  assertEquals(harnessBlocked(gate, null), false);
  assertEquals(gate.failedChecks, [{
    checkId: "capability:harness:claude_code",
    reason: "sign_in",
  }]);
});

test("a signed-in machine blocks no harness", () => {
  const gate = gateFor([
    { agentKey: "claude_code", enabled: true, signIn: "signed_in" },
  ]);
  assertEquals(blockedHarnessAgentKeys(gate), []);
  assertEquals(harnessBlocked(gate, "claude_code"), false);
});

test("non-harness capability blocks are not read as harness blocks", () => {
  assertEquals(
    blockedHarnessAgentKeys({ blockedCapabilities: ["git", "model"] }),
    [],
  );
});
