import { assertEquals } from "@std/assert";
import {
  agentNameKey,
  changeLine,
  planLabel,
  searchText,
  SIGN_IN_SEARCH_MAX,
  signInMenu,
  statusOfFilter,
} from "../../apps/web/src/pages/agent-sign-ins.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const date = (value: string) => value.slice(0, 10);

Deno.test("the status filter maps to the server status and 'all' sends none", () => {
  assertEquals(statusOfFilter("all"), undefined);
  assertEquals(statusOfFilter("attention"), "signed_out");
  assertEquals(statusOfFilter("off"), "off");
});

Deno.test("search text is trimmed, capped and empty means no search", () => {
  assertEquals(searchText("   "), undefined);
  assertEquals(searchText("  ana  "), "ana");
  assertEquals(searchText("x".repeat(500))?.length, SIGN_IN_SEARCH_MAX);
});

Deno.test("agent names resolve for known agents and are absent for others", () => {
  assertEquals(agentNameKey("claude_code"), "machines.agent.claude");
  assertEquals(agentNameKey("codex"), "machines.agent.codex");
  assertEquals(agentNameKey("pi"), "machines.agent.pi");
  assertEquals(agentNameKey("other"), null);
});

Deno.test("the plan label names the provider family and the plan", () => {
  assertEquals(planLabel({ provider: "anthropic", plan: "max" }), "Claude Max");
  assertEquals(planLabel({ provider: "openai", plan: "pro" }), "ChatGPT Pro");
  assertEquals(planLabel({ provider: "acme", plan: "team" }), "Acme Team");
  assertEquals(planLabel({ provider: "anthropic", plan: null }), null);
});

Deno.test("an admin gets turn off and sign out on someone else's row", () => {
  assertEquals(signInMenu({ mine: false, status: "signed_in" }), [
    "turnOff",
    "signOut",
  ]);
  assertEquals(signInMenu({ mine: false, status: "signed_out" }), [
    "turnOff",
    "signOut",
  ]);
});

Deno.test("a turned-off row offers turn on instead of turn off", () => {
  assertEquals(signInMenu({ mine: false, status: "off" }), [
    "turnOn",
    "signOut",
  ]);
});

Deno.test("an admin's own row has no admin actions", () => {
  assertEquals(signInMenu({ mine: true, status: "signed_in" }), []);
  assertEquals(signInMenu({ mine: true, status: "off" }), []);
});

Deno.test("the change line says who and when, and 'you' for the viewer", () => {
  const base = { changedAt: "2026-11-30T10:00:00Z" };
  assertEquals(
    changeLine(
      {
        ...base,
        changeKind: "turned_off",
        changedById: ME,
        changedByName: "Me",
      },
      ME,
      date,
    ),
    {
      key: "settings.signIns.change.turnedOff.you",
      values: { date: "2026-11-30" },
    },
  );
  assertEquals(
    changeLine(
      {
        ...base,
        changeKind: "signed_out",
        changedById: OTHER,
        changedByName: "Ana",
      },
      ME,
      date,
    ),
    {
      key: "settings.signIns.change.signedOut.person",
      values: { person: "Ana", date: "2026-11-30" },
    },
  );
});

Deno.test("no change line without a change or without a known actor", () => {
  assertEquals(
    changeLine(
      {
        changeKind: null,
        changedById: null,
        changedByName: null,
        changedAt: null,
      },
      ME,
      date,
    ),
    null,
  );
  assertEquals(
    changeLine(
      {
        changeKind: "turned_off",
        changedById: OTHER,
        changedByName: null,
        changedAt: "2026-11-30T10:00:00Z",
      },
      ME,
      date,
    ),
    null,
  );
});
