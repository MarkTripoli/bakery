import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type AccountFacts,
  accountLines,
  accountMenuItems,
  chosenNoticeOf,
  lineTestId,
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

test("an account of mine bound to the agent shows signed in with its plan and time", () => {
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

test("someone else's account on the agent is not signed in for me", () => {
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

test("a signed-out account of mine says signed out and can be signed in again", () => {
  const [line] = accountLines(
    [agentRow("claude", "signedOut", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(line.status, "signedOut");
  assertEquals(line.canSignIn, true);
});

test("an account not yet checked reads Checking", () => {
  const [line] = accountLines(
    [agentRow("codex", "notChecked", binding("a1", null))],
    [account("a1", ME)],
    ME,
  );
  assertEquals(line.status, "checking");
  assertEquals(line.canSignIn, false);
});

test("an agent with nothing to sign in to cannot be signed in", () => {
  const [line] = accountLines(
    [agentRow("pi", "notSignedIn", null, null)],
    [],
    ME,
  );
  assertEquals(line.status, "notSignedIn");
  assertEquals(line.canSignIn, false);
});

test("with no known person, every agent is not signed in", () => {
  const [line] = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [account("a1", ME)],
    null,
  );
  assertEquals(line.status, "notSignedIn");
});

test("the tab count is only my signed-out accounts, never agents I have not signed in to", () => {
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

test("my account's menu is Check sign-in and Sign out; offline leaves Check out and keeps Sign out", () => {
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
    { id: "signOut", disabled: false },
  ]);
});

test("an agent with no account of mine has no menu, and neither does someone else's", () => {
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

test("two accounts of mine for the agent give a default line and an alternative to switch to", () => {
  const lines = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [
      { ...account("a1", ME), provider: "anthropic" },
      {
        ...account("a2", ME),
        displayIdentity: "sam@work.example",
        provider: "anthropic",
      },
    ],
    ME,
  );
  assertEquals(lines.map((line) => [line.account?.id, line.isDefault]), [
    ["a1", true],
    ["a2", false],
  ]);
  assertEquals(lines.every((line) => line.hasSeveral), true);
  assertEquals(lines[1].status, "notHere");
  assertEquals(accountMenuItems(lines[1], false).map((item) => item.id), [
    "useDefault",
  ]);
  assertEquals(accountMenuItems(lines[1], true), []);
  assertEquals(accountMenuItems(lines[0], false).map((item) => item.id), [
    "check",
    "signOut",
  ]);
});

test("another person's account and another provider's account are never alternatives", () => {
  const lines = accountLines(
    [agentRow("claude", "ready", binding("a1", null))],
    [
      { ...account("a1", ME), provider: "anthropic" },
      { ...account("a2", OTHER), provider: "anthropic" },
      { ...account("a3", ME), provider: "openai" },
    ],
    ME,
  );
  assertEquals(lines.length, 1);
  assertEquals(lines[0].hasSeveral, false);
});

test("an account signed in on another machine reads not signed in here, with no check time", () => {
  const lines = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    [
      { ...account("a1", ME), provider: "anthropic" },
      {
        ...account("a2", ME),
        displayIdentity: "sam@work.example",
        provider: "anthropic",
        lastCheckedAt: "2026-11-30T09:00:00Z",
      },
    ],
    ME,
  );
  assertEquals(lines[1].status, "notHere");
  assertEquals(lines[1].checkedAt, null);
  assertEquals(lines[1].canSignIn, false);
});

test("a placement the server just switched reads not signed in and offers Sign in", () => {
  const switched = {
    ...binding("a2", null),
    safeProblem: "not_signed_in",
  };
  const lines = accountLines(
    [agentRow("claude", "signedOut", switched)],
    [
      { ...account("a1", ME), provider: "anthropic" },
      {
        ...account("a2", ME),
        displayIdentity: "sam@work.example",
        provider: "anthropic",
      },
    ],
    ME,
  );
  assertEquals(lines[0].account?.id, "a2");
  assertEquals(lines[0].status, "notSignedIn");
  assertEquals(lines[0].checkedAt, null);
  assertEquals(lines[0].canSignIn, true);
});

test("the notice after Use by default says it uses the account only when it is signed in here", () => {
  const accounts = [
    { ...account("a1", ME), provider: "anthropic" },
    { ...account("a2", ME), provider: "anthropic" },
  ];
  const chose = { agent: "claude", accountId: "a2" } as const;
  const signedIn = accountLines(
    [agentRow("claude", "ready", binding("a2", "2026-11-30T11:00:00Z"))],
    accounts,
    ME,
  );
  const needsSignIn = accountLines(
    [agentRow("claude", "signedOut", {
      ...binding("a2", null),
      safeProblem: "not_signed_in",
    })],
    accounts,
    ME,
  );
  const stale = accountLines(
    [agentRow("claude", "ready", binding("a1", "2026-11-30T11:00:00Z"))],
    accounts,
    ME,
  );
  assertEquals(chosenNoticeOf(signedIn, chose), "uses");
  assertEquals(chosenNoticeOf(needsSignIn, chose), "signIn");
  assertEquals(chosenNoticeOf(stale, chose), null);
});

test("with three accounts each alternative has its own test id", () => {
  const lines = accountLines(
    [agentRow("claude", "ready", binding("a1", null))],
    ["a1", "a2", "a3"].map((id) => ({
      ...account(id, ME),
      provider: "anthropic",
    })),
    ME,
  );
  assertEquals(lines.map(lineTestId), [
    "account-claude",
    "account-claude-other-a2",
    "account-claude-other-a3",
  ]);
});

test("an agent that uses the machine's own login says so and offers my own sign-in", () => {
  const detected: AgentRow["detected"] = {
    version: "2.1.0",
    latest: null,
    supported: true,
    minimumVersion: null,
    signInUnknown: false,
    agentKey: "claude_code",
    updateKey: "harness.claude",
    external: true,
    observedAt: "2026-11-30T10:00:00Z",
  };
  const [line] = accountLines(
    [{ ...agentRow("claude", "ready", null), detected }],
    [],
    ME,
  );
  assertEquals(line.status, "hostLogin");
  assertEquals(line.canSignIn, true);
  const [unknown] = accountLines(
    [{
      ...agentRow("claude", "ready", null),
      detected: { ...detected, signInUnknown: true },
    }],
    [],
    ME,
  );
  assertEquals(unknown.status, "notSignedIn");
});
