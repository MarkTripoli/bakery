import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  agentRows,
  type ComponentFacts,
} from "../../apps/web/src/pages/machine-agents.ts";
import { agentStatus } from "../../apps/web/src/pages/machine-agent-status.ts";
import {
  agentUpdate,
  updateTarget,
} from "../../apps/web/src/pages/machine-agent-update.ts";
import {
  type OperationCard,
  operationCard,
} from "../../apps/web/src/pages/machine-maintenance.ts";

const component = (over: Partial<ComponentFacts> = {}): ComponentFacts => ({
  componentKey: "harness.claude",
  paymentMethods: ["subscription"],
  agentKey: "claude_code",
  actualVersion: "2.1.50",
  availableVersion: "2.2.0",
  signIn: "signed_in",
  support: "supported",
  supportedRange: ">=2.1.41",
  installOwner: "external",
  observedAt: "2026-11-28T10:00:00.000Z",
  ...over,
});

const row = (over: Partial<ComponentFacts> = {}) =>
  agentRows([], [], [component(over)])[0]!;

const operation = (phase: string, result: unknown = null) =>
  operationCard({
    id: "00000000-0000-4000-8000-00000000e001",
    verb: "update_component",
    componentKey: "harness.claude",
    targetVersion: "2.2.0",
    phase,
    result,
    createdAt: "2026-11-28T10:00:00.000Z",
  } as never);

test("a report names the key an update is sent under and who installed it", () => {
  const detected = row().detected!;
  assertEquals(detected.updateKey, "harness.claude");
  assertEquals(detected.agentKey, "claude_code");
  assertEquals(detected.external, true);
  assertEquals(row({ installOwner: "bakery" }).detected!.external, false);
});

test("an operation on the agent's component decides the update state", () => {
  const agent = row();
  assertEquals(agentUpdate(agent, null), { kind: "none" });
  assertEquals(agentUpdate(agent, operation("waiting_for_idle")), {
    kind: "waiting",
    target: "2.2.0",
  });
  assertEquals(agentUpdate(agent, operation("applying")), {
    kind: "running",
    target: "2.2.0",
  });
  assertEquals(agentUpdate(agent, operation("succeeded")), { kind: "none" });
});

test("an operation on another component leaves the agent alone", () => {
  const other = { ...operation("applying"), name: "worker" } as OperationCard;
  assertEquals(agentUpdate(row(), other), { kind: "none" });
});

test("a failed update keeps its reason, its diagnostic and its target", () => {
  const failed = (reason: string, diagnostic?: string) =>
    agentUpdate(row(), operation("failed", { reason, diagnostic }));
  assertEquals(failed("update_failed", " disk full "), {
    kind: "failed",
    reason: "updateFailed",
    target: "2.2.0",
    message: "disk full",
    stuckId: null,
  });
  assertEquals(failed("version_mismatch"), {
    kind: "failed",
    reason: "versionMismatch",
    target: "2.2.0",
    message: null,
    stuckId: null,
  });
  assertEquals(failed("unsupported_after_update").kind, "failed");
  assertEquals(failed("rolled_back"), {
    kind: "failed",
    reason: "other",
    target: "2.2.0",
    message: null,
    stuckId: null,
  });
});

test("an update that waited too long reads as busy", () => {
  assertEquals(
    agentUpdate(
      row(),
      operation("needs_attention", { reason: "idle_wait_exceeded" }),
    ),
    {
      kind: "failed",
      reason: "busy",
      target: "2.2.0",
      message: null,
      stuckId: "00000000-0000-4000-8000-00000000e001",
    },
  );
});

test("the badge follows the update, and nothing else changes it", () => {
  const agent = row();
  assertEquals(agentStatus(agent), "updateAvailable");
  assertEquals(
    agentStatus(agent, agentUpdate(agent, operation("applying"))),
    "updating",
  );
  assertEquals(
    agentStatus(
      agent,
      agentUpdate(agent, operation("failed", { reason: "update_failed" })),
    ),
    "updateFailed",
  );
  assertEquals(agentStatus(row({ support: "unsupported" })), "unsupported");
});

test("Try again aims at the version that failed, Update at the newest", () => {
  const agent = row({ availableVersion: "2.3.0" });
  assertEquals(updateTarget(agent, { kind: "none" }), "2.3.0");
  assertEquals(
    updateTarget(agent, {
      kind: "failed",
      reason: "other",
      target: "2.2.0",
      message: null,
      stuckId: null,
    }),
    "2.2.0",
  );
});
