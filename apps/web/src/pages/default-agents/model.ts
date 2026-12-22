import type { MessageKey, Translator } from "@bakery/i18n";
import type { AgentDefaultChoice, AgentDefaults } from "../../api/client.ts";

export const DEFAULT_AGENT_ROLES = ["writer", "reviewer", "answering"] as const;
export type DefaultAgentRole = typeof DEFAULT_AGENT_ROLES[number];
export type DefaultAgentDraft = Readonly<Record<DefaultAgentRole, string>>;

type UnusableState = Exclude<AgentDefaultChoice["state"], "ready">;

export const UNUSABLE_OPTION = {
  turned_off: "settings.defaultAgents.option.turnedOff",
  cannot_run_model: "settings.defaultAgents.option.cannotPay",
} as const satisfies Record<UnusableState, MessageKey>;

const WORK_WARNING = {
  turned_off: "settings.defaultAgents.warning.turnedOff",
  cannot_run_model: "settings.defaultAgents.warning.cannotPay",
} as const satisfies Record<UnusableState, MessageKey>;

const ANSWERING_WARNING = {
  turned_off: "settings.defaultAgents.warning.turnedOff.answering",
  cannot_run_model: "settings.defaultAgents.warning.cannotPay.answering",
} as const satisfies Record<UnusableState, MessageKey>;

export function unusableWarning(
  role: DefaultAgentRole,
  state: UnusableState,
): MessageKey {
  return (role === "answering" ? ANSWERING_WARNING : WORK_WARNING)[state];
}

export function agentOptionLabel(
  agent: AgentDefaultChoice,
  say: Translator,
): string {
  if (agent.state !== "ready") {
    return say(UNUSABLE_OPTION[agent.state], { agent: agent.name });
  }
  return !agent.model
    ? agent.name
    : say("settings.defaultAgents.option.model", {
      agent: agent.name,
      model: agent.model,
    });
}

export function savedDraft(defaults: AgentDefaults): DefaultAgentDraft {
  return {
    writer: defaults.writer?.agentId ?? "",
    reviewer: defaults.reviewer?.agentId ?? "",
    answering: defaults.answering?.agentId ?? "",
  };
}

export function sameDraft(a: DefaultAgentDraft, b: DefaultAgentDraft): boolean {
  return DEFAULT_AGENT_ROLES.every((role) => a[role] === b[role]);
}

export function agentsByName(
  agents: readonly AgentDefaultChoice[],
  locale: string,
): readonly AgentDefaultChoice[] {
  const collator = new Intl.Collator(locale);
  return [...agents].sort((a, b) =>
    collator.compare(a.name, b.name) || a.agentId.localeCompare(b.agentId)
  );
}

export function answeringPreselection(
  agents: readonly AgentDefaultChoice[],
  defaults: Pick<AgentDefaults, "answerer" | "answering"> | undefined,
): AgentDefaultChoice | undefined {
  const answers = defaults?.answerer ?? defaults?.answering ?? null;
  return agents.find((agent) => agent.agentId === answers?.agentId) ??
    agents.find((agent) => agent.state === "ready");
}

export function chatAnswerers(
  agents: readonly AgentDefaultChoice[],
): readonly AgentDefaultChoice[] {
  return agents.filter((agent) => agent.answersChat);
}

export function warningKey(
  role: DefaultAgentRole,
  agent: AgentDefaultChoice,
): MessageKey | null {
  if (agent.state !== "ready") return unusableWarning(role, agent.state);
  if (role === "answering" && !agent.answersChat) {
    return "settings.defaultAgents.warning.cannotAnswer.answering";
  }
  return null;
}

export function nothingToChoose(
  agents: readonly AgentDefaultChoice[],
  defaults: AgentDefaults,
): boolean {
  return DEFAULT_AGENT_ROLES.every((role) => defaults[role] === null) &&
    agents.every((agent) => agent.state === "turned_off");
}
