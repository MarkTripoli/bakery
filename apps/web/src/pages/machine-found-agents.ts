import {
  type CodingAgentKey,
  isCodingAgentKey,
} from "@bakery/contracts/coding-agents";
import type { CodingAgent } from "./machine-state.ts";

const AGENT_OF_KEY: Readonly<Record<CodingAgentKey, CodingAgent>> = {
  claude_code: "claude",
  codex: "codex",
  pi: "pi",
};

const AGENT_ORDER: readonly CodingAgent[] = ["claude", "codex", "pi"];

export function foundAgents(
  components: readonly Readonly<{ agentKey?: string | null }>[],
): CodingAgent[] {
  const found = new Set(
    components.flatMap((component) =>
      component.agentKey && isCodingAgentKey(component.agentKey)
        ? [AGENT_OF_KEY[component.agentKey]]
        : []
    ),
  );
  return AGENT_ORDER.filter((agent) => found.has(agent));
}
