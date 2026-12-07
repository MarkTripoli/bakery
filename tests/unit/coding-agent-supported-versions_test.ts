import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  agentVersionFrom,
  agentVersionSupport,
  CODING_AGENT_COMPONENT_KEYS,
  CODING_AGENT_KEYS,
  MINIMUM_SUPPORTED_AGENT_VERSIONS,
  supportedAgentRange,
  UNREADABLE_AGENT_VERSION,
} from "@bakery/contracts/coding-agents";

test("each built-in coding agent has one minimum supported version", () => {
  assertEquals([...CODING_AGENT_KEYS], ["claude_code", "codex", "pi"]);
  assertEquals(MINIMUM_SUPPORTED_AGENT_VERSIONS, {
    claude_code: "2.1.41",
    codex: "0.44.0",
    pi: "0.30.0",
  });
  assertEquals(supportedAgentRange("claude_code"), ">=2.1.41");
  assertEquals(CODING_AGENT_COMPONENT_KEYS, {
    claude_code: "harness.claude",
    codex: "harness.codex",
    pi: "harness.pi",
  });
});

test("the version is read out of what each agent prints, and nothing else", () => {
  assertEquals(agentVersionFrom("2.1.331 (Claude Code)"), "2.1.331");
  assertEquals(agentVersionFrom("codex-cli 0.160.0"), "0.160.0");
  assertEquals(agentVersionFrom("1.0.0"), "1.0.0");
  assertEquals(agentVersionFrom("pi 0.45.0-beta.2"), "0.45.0-beta.2");
  assertEquals(agentVersionFrom("version unknown"), null);
  assertEquals(agentVersionFrom("10.0.0.1"), "10.0.0");
  assertEquals(agentVersionFrom(""), null);
});

test("a version at or above the minimum is supported, anything else is not", () => {
  assertEquals(agentVersionSupport("claude_code", "2.1.41"), "supported");
  assertEquals(agentVersionSupport("claude_code", "2.1.331"), "supported");
  assertEquals(agentVersionSupport("claude_code", "3.0.0"), "supported");
  assertEquals(agentVersionSupport("claude_code", "2.1.40"), "unsupported");
  assertEquals(agentVersionSupport("claude_code", "1.9.99"), "unsupported");
  assertEquals(agentVersionSupport("codex", "0.44.0"), "supported");
  assertEquals(agentVersionSupport("codex", "0.43.9"), "unsupported");
  assertEquals(agentVersionSupport("codex", "0.44.0-alpha.1"), "unsupported");
  assertEquals(agentVersionSupport("codex", "0.45.0-alpha.1"), "supported");
  assertEquals(agentVersionSupport("pi", "0.30.0"), "supported");
  assertEquals(agentVersionSupport("pi", "0.29.12"), "unsupported");
});

test("a version that could not be read is never supported", () => {
  for (const agent of CODING_AGENT_KEYS) {
    assertEquals(
      agentVersionSupport(agent, UNREADABLE_AGENT_VERSION),
      "unsupported",
    );
    assertEquals(agentVersionSupport(agent, "2.1.41 extra"), "unsupported");
    assertEquals(agentVersionSupport(agent, ""), "unsupported");
  }
});
