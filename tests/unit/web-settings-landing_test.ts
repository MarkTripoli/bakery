import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  agentsSummary,
  connectionsSummary,
  machinesSummary,
  peopleSummary,
  repositoriesSummary,
  serverSummary,
} from "../../apps/web/src/pages/settings-index/summaries.ts";

const repository = (
  standing:
    | "not_set_up"
    | "check_needed"
    | "check_failed"
    | "ready"
    | "archived",
) => ({
  standing,
  activeProfileId: standing === "not_set_up" ? null : "profile",
  archivedAt: standing === "archived" ? "2026-12-01T00:00:00.000Z" : null,
});

test("repositories that cannot run a task are counted against the live ones", () => {
  assertEquals(
    repositoriesSummary({
      items: [
        repository("ready"),
        repository("check_failed"),
        repository("archived"),
      ],
      nextCursor: null,
    }),
    {
      id: "settings.landing.repositories.attention",
      values: { count: 1, total: 2 },
      tone: "warn",
    },
  );
});

test("repositories that all are ready say so without a count", () => {
  assertEquals(
    repositoriesSummary({
      items: [repository("ready"), repository("archived")],
      nextCursor: null,
    }),
    { id: "settings.landing.repositories.ready", tone: "ok" },
  );
});

test("a partial repository page gives no count", () => {
  assertEquals(
    repositoriesSummary({ items: [repository("ready")], nextCursor: "next" }),
    null,
  );
});

test("a machine that is offline or retired is not counted as online", () => {
  const machine = (
    connectivity: "online" | "offline",
    status: "online" | "revoked",
  ) => ({
    checks: [],
    connectivity,
    failedCheckIds: [],
    readiness: "ready" as const,
    readinessReason: null,
    status,
  });
  assertEquals(
    machinesSummary([
      machine("online", "online"),
      machine("offline", "online"),
      machine("offline", "revoked"),
    ]),
    {
      id: "settings.landing.machines.online",
      values: { count: 1, total: 2 },
      tone: "ok",
    },
  );
});

test("a connection that lost access is reported before the connected count", () => {
  assertEquals(
    connectionsSummary([
      { status: "enabled", health: "healthy" },
      { status: "enabled", health: "auth_required" },
      { status: "revoked", health: "unknown" },
    ]),
    {
      id: "settings.landing.connections.attention",
      values: { count: 1 },
      tone: "warn",
    },
  );
});

test("only active members are counted as people", () => {
  assertEquals(
    peopleSummary([{ status: "active" }, { status: "inactive" }]),
    { id: "settings.landing.people.count", values: { count: 1 } },
  );
});

test("an unhealthy server is not described as running well", () => {
  assertEquals(serverSummary({ healthy: false, lastFailure: null }), {
    id: "settings.landing.server.unhealthy",
    tone: "warn",
  });
});

const agent = (model: string | null) => ({
  agentId: "00000000-0000-4000-8000-000000000411",
  name: "Codex",
  state: "ready" as const,
  model,
});

test("the default agent is shown with the model it runs on", () => {
  assertEquals(
    agentsSummary({ writer: agent("gpt-6.2-sol"), reviewer: null, version: 1 }),
    {
      id: "settings.landing.agents.defaultWithModel",
      values: { name: "Codex", model: "gpt-6.2-sol" },
    },
  );
});

test("an agent with no model yet is shown by name alone", () => {
  assertEquals(
    agentsSummary({ writer: agent(null), reviewer: null, version: 1 }),
    { id: "settings.landing.agents.default", values: { name: "Codex" } },
  );
});

test("no default agent is said plainly", () => {
  assertEquals(
    agentsSummary({ writer: null, reviewer: null, version: 0 }),
    { id: "settings.landing.agents.none" },
  );
});
