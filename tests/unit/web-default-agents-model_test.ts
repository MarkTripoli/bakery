import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type {
  AgentDefaultChoice,
  AgentDefaults,
} from "../../apps/web/src/api/client.ts";
import {
  agentOptionLabel,
  agentsByName,
  answeringPreselection,
  chatAnswerers,
  nothingToChoose,
  sameDraft,
  savedDraft,
  warningKey,
} from "../../apps/web/src/pages/default-agents/model.ts";

const agent = (
  agentId: string,
  name: string,
  state: AgentDefaultChoice["state"] = "ready",
  answersChat = true,
): AgentDefaultChoice => ({ agentId, name, state, answersChat });

const unset: AgentDefaults = {
  writer: null,
  reviewer: null,
  answering: null,
  answerer: null,
  version: 0,
};

test("the chat picker offers only agents that can answer a live turn", () => {
  const claude = agent("1", "Claude agent");
  const codex = agent("2", "Codex agent", "ready", false);
  assertEquals(chatAnswerers([codex, claude]), [claude]);
});

test("an answering agent that cannot answer chat warns, a writer does not", () => {
  const codex = agent("2", "Codex agent", "ready", false);
  assertEquals(
    warningKey("answering", codex),
    "settings.defaultAgents.warning.cannotAnswer.answering",
  );
  assertEquals(warningKey("writer", codex), null);
  assertEquals(
    warningKey("writer", agent("3", "Old", "turned_off")),
    "settings.defaultAgents.warning.turnedOff",
  );
});

test("the picker lists agents by name", () => {
  assertEquals(
    agentsByName([agent("2", "writer"), agent("1", "Reviewer")], "en").map((
      item,
    ) => item.name),
    ["Reviewer", "writer"],
  );
});

test("the fields give way to a notice only when no agent is on and none is chosen", () => {
  const off = [agent("1", "Old", "turned_off")];
  assertEquals(nothingToChoose([], unset), true);
  assertEquals(nothingToChoose(off, unset), true);
  assertEquals(nothingToChoose(off, { ...unset, writer: off[0]! }), false);
  assertEquals(nothingToChoose(off, { ...unset, answering: off[0]! }), false);
  assertEquals(
    nothingToChoose([agent("2", "Unpaid", "cannot_run_model")], unset),
    false,
  );
});

test("an unset default reads as not chosen and compares with the draft", () => {
  const saved = savedDraft({ ...unset, reviewer: agent("2", "Reviewer") });
  assertEquals(saved, { writer: "", reviewer: "2", answering: "" });
  assertEquals(
    sameDraft(saved, { writer: "", reviewer: "2", answering: "" }),
    true,
  );
  assertEquals(
    sameDraft(saved, { writer: "1", reviewer: "2", answering: "" }),
    false,
  );
  assertEquals(
    sameDraft(saved, { writer: "", reviewer: "2", answering: "3" }),
    false,
  );
});

test("an option names the model of a ready agent and flags one that cannot run", () => {
  const say = (key: string, values?: Record<string, string>) =>
    `${key}|${values?.agent}|${values?.model ?? ""}`;
  assertEquals(
    agentOptionLabel({ ...agent("1", "Drafter"), model: "gpt-6.2-sol" }, say),
    "settings.defaultAgents.option.model|Drafter|gpt-6.2-sol",
  );
  assertEquals(
    agentOptionLabel({ ...agent("1", "Drafter"), model: null }, say),
    "Drafter",
  );
  assertEquals(
    agentOptionLabel(agent("2", "Old", "turned_off"), say),
    "settings.defaultAgents.option.turnedOff|Old|",
  );
});

test("the chat picker opens on the agent the footer says answers", () => {
  const haiku = agent("1", "Claude", "ready");
  const sonnet = agent("2", "Claude Sonnet", "ready");
  const offSonnet = agent("2", "Claude Sonnet", "turned_off");
  assertEquals(
    answeringPreselection([haiku, sonnet], {
      answering: haiku,
      answerer: sonnet,
    }),
    sonnet,
  );
  assertEquals(
    answeringPreselection([haiku, offSonnet], {
      answering: null,
      answerer: offSonnet,
    }),
    offSonnet,
  );
  assertEquals(
    answeringPreselection([haiku, sonnet], {
      answering: sonnet,
      answerer: null,
    }),
    sonnet,
  );
  assertEquals(answeringPreselection([haiku, sonnet], unset), haiku);
});
