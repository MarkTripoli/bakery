import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  bindingsOf,
  nextRevision,
  rebindSkill,
  versionInputFor,
} from "../../apps/web/src/pages/library/agent-skills-state.ts";
import { configDigest } from "../../apps/web/src/pages/projects/repository-state.ts";

test("a skill binding is read from the version config and nothing else", () => {
  assertEquals(
    bindingsOf({ config: { skillBindings: { review: "sv-1", bad: 7 } } }),
    { review: "sv-1" },
  );
  assertEquals(bindingsOf({ config: {} }), {});
  assertEquals(bindingsOf({ config: null }), {});
});

test("the next revision follows the highest, whatever the order", () => {
  assertEquals(nextRevision([]), 1);
  assertEquals(
    nextRevision([{ revision: 2 }, { revision: 7 }, { revision: 3 }]),
    8,
  );
});

test("a new version copies the configuration, changes the bindings and carries their digest", async () => {
  const input = await versionInputFor(
    {
      config: {
        harness: "claude_code",
        billing: { provider: "anthropic" },
        allowedCapabilities: ["repo.read"],
        promptBindings: { system: "p-1" },
        skillBindings: { review: "sv-1" },
        extra: "dropped",
      },
    },
    8,
    { review: "sv-4" },
  );
  assertEquals(input.revision, 8);
  assertEquals(input.config, {
    harness: "claude_code",
    billing: { provider: "anthropic" },
    allowedCapabilities: ["repo.read"],
    promptBindings: { system: "p-1" },
    skillBindings: { review: "sv-4" },
  } as never);
  assertEquals(input.digest, await configDigest(input.config));
});

test("a version with its last skill removed carries no skill bindings", async () => {
  const input = await versionInputFor(
    { config: { harness: "codex", skillBindings: { review: "sv-1" } } },
    2,
    {},
  );
  assertEquals(input.config, { harness: "codex" } as never);
});

test("an update points every binding of the skill at the new version and leaves others", () => {
  assertEquals(
    rebindSkill(
      { guide: "sv-1", "guide-2": "sv-2", review: "other-1" },
      ["sv-1", "sv-2"],
      "sv-4",
    ),
    { guide: "sv-4", "guide-2": "sv-4", review: "other-1" },
  );
});
