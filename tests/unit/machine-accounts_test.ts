import { assertEquals } from "@std/assert";
import {
  type AccountFacts,
  accountLines,
  accountMenuItems,
} from "../../apps/web/src/pages/machine-accounts.ts";
import type { AgentRow } from "../../apps/web/src/pages/machine-agents.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function agentRow(
  agent: AgentRow["agent"],
  state: AgentRow["state"],
  binding: AgentRow["binding"],
  componentKey: string | null = `harness.${agent}`,
): AgentRow {
  return {
    agent,
    binding,
    state,
    componentKey,
    billingRoute: "subscription",
    detected: null,
  };
}

function binding(accountId: string | null, lastCheckedAt: string | null) {
  return {
    id: "b1",
    componentKey: "harness.claude",
    provider: "anthropic",
    billingRoute: "subscription",
    enabled: true,
    lastCheckedAt,
    modelProviderAccountId: accountId,
  };
}

const account = (id: string, owner: string): AccountFacts => ({
  id,
  ownerPrincipalId: owner,
  plan: "Claude Max",
  displayIdentity: "sam@example.com",
  lastCheckedAt: "2026-11-30T10:00:00Z",
});

Deno.test("an account of mine bound to the agent shows signed in with its plan and time", () => {
  const [line] = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(line.status, "signedIn");
  assertEquals(line.account?.plan, "Claude Max");
  assertEquals(line.checkedAt, "2026-11-30T11:00:00Z");
  assertEquals(line.canSignIn, false);
});

Deno.test("someone else's account on the agent is not signed in for me", () => {
  const [line] = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", OTHER)],
    ME,
  );
  assertEquals(line.status, "notSignedIn");
  assertEquals(line.account, null);
  assertEquals(line.checkedAt, null);
  assertEquals(line.canSignIn, true);
});

Deno.test("a signed-out account of mine says signed out and can be signed in again", () => {
  const [line] = accountLines(
    [agentRow("claude", "signedOut", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(line.status, "signedOut");
  assertEquals(line.canSignIn, true);
});

Deno.test("an account not yet checked reads Checking", () => {
  const [line] = accountLines(
    [agentRow("codex", "notChecked", binding("a1", null))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(line.status, "checking");
  assertEquals(line.canSignIn, false);
});

Deno.test("an agent with nothing to sign in to cannot be signed in", () => {
  const [line] = accountLines(
    [agentRow("pi", "notSignedIn", null, null)],
    [],
    ME,
  );
  assertEquals(line.status, "notSignedIn");
  assertEquals(line.canSignIn, false);
});

Deno.test("with no known person, every agent is not signed in", () => {
  const [line] = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", ME)],
    null,
  );
  assertEquals(line.status, "notSignedIn");
});

Deno.test("the tab count is only my signed-out accounts, never agents I have not signed in to", () => {
  const lines = accountLines(
    [
      agentRow("claude", "signedOut", binding("a1", "2026-11-30T11:00:00Z")),
      agentRow("codex", "notSignedIn", null),
      agentRow("pi", "ready", binding("a2", "2026-11-30T11:00:00Z")),
    ],
    [account("a1", ME), account("a2", ME)],
    ME,
  );
  assertEquals(lines.filter((line) => line.status === "signedOut").length, 1);
});

Deno.test("my account's menu is Check sign-in and Sign out; offline turns Check off and keeps Sign out", () => {
  const [line] = accountLines(
    [agentRow("claude", "ready", binding("a1", null))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(accountMenuItems(line, false), [
    { id: "check", disabled: false },
    { id: "signOut", disabled: false },
  ]);
  assertEquals(accountMenuItems(line, true), [
    { id: "check", disabled: true },
    { id: "signOut", disabled: false },
  ]);
});

Deno.test("an agent with no account of mine has no menu, and neither does someone else's", () => {
  const [none] = accountLines(
    [agentRow("claude", "notSignedIn", null)],
    [],
    ME,
  );
  assertEquals(accountMenuItems(none, false), []);
  const [theirs] = accountLines(
    [agentRow("claude", "ready", binding("a1", null))],
    [account("a1", OTHER)],
    ME,
  );
  assertEquals(accountMenuItems(theirs, false), []);
});
