import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  agentRows,
  type BindingFacts,
  type ComponentFacts,
  failedModelCheckAgents,
} from "../../apps/web/src/pages/machine-agents.ts";
import {
  agentStatus,
  arrivalAgents,
  foundAgents,
  lastDetectedAt,
} from "../../apps/web/src/pages/machine-agent-status.ts";
import { codingAgents } from "../../apps/web/src/pages/machine-state.ts";

const SEEN = "2026-11-28T10:00:00.000Z";
const BEFORE = "2026-11-28T09:00:00.000Z";
const AFTER = "2026-11-28T11:00:00.000Z";

const detected = (
  agentKey: "claude_code" | "codex" | "pi",
  over: Partial<ComponentFacts> = {},
): ComponentFacts => ({
  componentKey: agentKey === "claude_code"
    ? "harness.claude"
    : `harness.${agentKey}`,
  paymentMethods: ["subscription"],
  agentKey,
  actualVersion: "2.1.50",
  availableVersion: null,
  signIn: "signed_in",
  support: "supported",
  supportedRange: ">=2.1.41",
  observedAt: SEEN,
  ...over,
});

const binding = (over: Partial<BindingFacts> = {}): BindingFacts => ({
  id: "00000000-0000-4000-8000-0000000000b1",
  componentKey: "harness.claude",
  provider: "anthropic",
  billingRoute: "subscription",
  enabled: true,
  lastCheckedAt: null,
  safeProblem: null,
  ...over,
});

const statusOf = (
  component: ComponentFacts,
  bindings: readonly BindingFacts[] = [],
  failed: unknown = [],
) =>
  agentStatus(
    agentRows([], bindings, [component], failedModelCheckAgents(failed))[0]!,
  );

test("a reported harness capability names its coding agent", () => {
  assertEquals(
    codingAgents(["git", "harness:claude_code", "harness:codex", "harness:pi"]),
    ["claude", "codex", "pi"],
  );
});

test("one status per agent, the one that blocks work first", () => {
  assertEquals(statusOf(detected("claude_code")), "ready");
  assertEquals(
    statusOf(detected("claude_code", { availableVersion: "2.2.0" })),
    "updateAvailable",
  );
  assertEquals(
    statusOf(detected("claude_code", { availableVersion: "2.1.50" })),
    "ready",
  );
  assertEquals(
    statusOf(detected("claude_code", { signIn: "signed_out" })),
    "signIn",
  );
  assertEquals(
    statusOf(
      detected("claude_code", {
        signIn: "signed_out",
        support: "unsupported",
      }),
    ),
    "unsupported",
  );
  assertEquals(
    statusOf(
      detected("claude_code", {
        actualVersion: "unknown",
        support: "unsupported",
      }),
    ),
    "unreadable",
  );
  assertEquals(
    agentStatus(agentRows(["codex"], [], [])[0]!),
    "checking",
  );
});

test("a Claude agent reported signed out shows the sign-in status until it reports signed in again", () => {
  assertEquals(
    statusOf(detected("claude_code", { signIn: "signed_out" })),
    "signIn",
  );
  assertEquals(
    statusOf(detected("claude_code", { signIn: "signed_in" })),
    "ready",
  );
});

test("the newest evidence decides whether an agent is signed in", () => {
  const out = detected("claude_code", { signIn: "signed_out" });
  assertEquals(
    statusOf(out, [binding({ lastCheckedAt: AFTER })]),
    "ready",
  );
  assertEquals(
    statusOf(out, [binding({ lastCheckedAt: BEFORE })]),
    "signIn",
  );
  assertEquals(
    statusOf(detected("claude_code"), [binding({ safeProblem: "AUTH" })]),
    "signIn",
  );
});

test("a sign-in the machine cannot read stays ready unless its model check failed", () => {
  const pi = detected("pi", { signIn: "unknown" });
  const [row] = agentRows(["pi"], [], [pi]);
  assertEquals(agentStatus(row!), "ready");
  assertEquals(row!.detected!.signInUnknown, true);
  assertEquals(statusOf(pi, [], ["capability:model:pi"]), "signIn");
  assertEquals(
    statusOf(detected("claude_code"), [], ["capability:model:claude"]),
    "ready",
  );
});

test("once the machine has reported its agents, one that is gone has no row", () => {
  const rows = agentRows(["claude", "codex"], [binding()], [
    detected("codex"),
  ]);
  assertEquals(rows.map((row) => row.agent), ["codex"]);
});

test("the version a person reads comes from the report", () => {
  const [row] = agentRows([], [], [
    detected("claude_code", { availableVersion: "2.2.0" }),
  ]);
  assertEquals(row!.detected, {
    version: "2.1.50",
    latest: "2.2.0",
    supported: true,
    minimumVersion: "2.1.41",
    signInUnknown: false,
    agentKey: "claude_code",
    updateKey: "harness.claude",
    external: false,
    observedAt: SEEN,
  });
});

test("an arriving machine says what it found", () => {
  assertEquals(foundAgents(null), { kind: "looking" });
  assertEquals(foundAgents([]), { kind: "none" });
  assertEquals(foundAgents(agentRows(["codex"], [], [])), { kind: "looking" });
  assertEquals(
    foundAgents(agentRows([], [], [
      detected("claude_code"),
      detected("pi", { signIn: "signed_out" }),
    ])),
    {
      kind: "found",
      agents: ["claude", "pi"],
      needSignIn: ["pi"],
      ready: false,
    },
  );
  assertEquals(
    lastDetectedAt(agentRows([], [], [
      detected("claude_code", { observedAt: BEFORE }),
      detected("codex", { observedAt: AFTER }),
    ])),
    AFTER,
  );
});

test("a machine held back only by sign-ins says so instead of needing attention", () => {
  const rows = agentRows([], [], [
    detected("claude_code", { signIn: "signed_out" }),
  ]);
  const sign = ["capability:model:claude"];
  assertEquals(arrivalAgents("attention", sign, rows).kind, "found");
  assertEquals(
    arrivalAgents("attention", [...sign, "capability:git"], rows).kind,
    "attention",
  );
  assertEquals(
    arrivalAgents("attention", ["capability:model"], []).kind,
    "none",
  );
  assertEquals(
    arrivalAgents("attention", ["capability:git"], []).kind,
    "attention",
  );
  assertEquals(arrivalAgents("attention", [], null).kind, "looking");
  assertEquals(arrivalAgents("ready", [], []).kind, "none");
});

test("an ACP agent, which cannot run jobs yet, gets no row", () => {
  const acp: ComponentFacts = {
    componentKey: "harness.acp:gemini",
    paymentMethods: [],
    agentKey: "acp:gemini",
    actualVersion: "0.2.0",
    signIn: "unknown",
    support: "supported",
    observedAt: SEEN,
  };
  assertEquals(
    agentRows([], [], [detected("codex"), acp]).map((row) => row.agent),
    ["codex"],
  );
  assertEquals(agentRows([], [], [acp]), []);
});
