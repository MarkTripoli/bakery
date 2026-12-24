import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { summaryOf } from "../../apps/web/src/pages/library/agent-state.ts";

const version = (revision: number, config: unknown = {}) => ({
  id: `00000000-0000-4000-8000-${String(revision).padStart(12, "0")}`,
  agentId: "a",
  revision,
  config,
  digest: "d".repeat(64),
  createdBy: "p",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
});

test("a configuration is summarised with what the version says and nothing it does not", () => {
  assertEquals(
    summaryOf(version(1, {
      harness: "claude_code",
      billing: { provider: "anthropic", model: "claude-sonnet", maxTokens: 1 },
      allowedCapabilities: ["repo.write", "repo.read", 7],
      promptBindings: { system: "p-2", brief: "p-1" },
      skillBindings: { review: "s-1" },
    })),
    {
      harness: "claude_code",
      model: "claude-sonnet",
      capabilities: ["repo.write", "repo.read"],
      prompts: ["brief", "system"],
      skills: ["review"],
    },
  );
  assertEquals(summaryOf(version(1, {})), {
    harness: null,
    model: null,
    capabilities: [],
    prompts: [],
    skills: [],
  });
  assertEquals(summaryOf(version(1, "not an object")).harness, null);
  assertEquals(summaryOf(version(1, { billing: { model: "" } })).model, null);
});
