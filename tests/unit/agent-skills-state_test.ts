import { assertEquals } from "@std/assert";
import {
  bindingsOf,
  freeBindingName,
  nextRevision,
  offeredSkills,
  rebindSkill,
  skillRowOf,
  versionInputFor,
  withBinding,
  withoutBinding,
} from "../../apps/web/src/pages/library/agent-skills-state.ts";
import { configDigest } from "../../apps/web/src/pages/projects/repository-state.ts";

const skill = (over: Record<string, unknown> = {}) =>
  ({
    id: "skill-1",
    slug: "house-style",
    name: "House style",
    enabled: true,
    scope: "organization",
    activeVersionId: "sv-4",
    activeRevision: 4,
    ...over,
  }) as never;
const skillVersion = (revision: number) =>
  ({ id: `sv-${revision}`, revision }) as never;

Deno.test("a skill binding is read from the version config and nothing else", () => {
  assertEquals(
    bindingsOf({ config: { skillBindings: { review: "sv-1", bad: 7 } } }),
    { review: "sv-1" },
  );
  assertEquals(bindingsOf({ config: {} }), {});
  assertEquals(bindingsOf({ config: null }), {});
});

Deno.test("a row is behind only when the skill gives out a newer version", () => {
  const read = (over: Record<string, unknown>, revision: number) =>
    skillRowOf("review", `sv-${revision}`, {
      version: skillVersion(revision),
      skill: skill(over),
      failed: false,
    }).kind;
  assertEquals(read({}, 3), "behind");
  assertEquals(read({}, 4), "current");
  assertEquals(read({}, 5), "current");
  assertEquals(
    read({ activeVersionId: null, activeRevision: null }, 3),
    "current",
  );
  assertEquals(read({ enabled: false }, 3), "off");
});

Deno.test("a row that cannot be read is hidden, and one still loading says so", () => {
  assertEquals(
    skillRowOf("review", "sv-1", {
      version: undefined,
      skill: undefined,
      failed: true,
    })
      .kind,
    "hidden",
  );
  assertEquals(
    skillRowOf("review", "sv-1", {
      version: skillVersion(1),
      skill: undefined,
      failed: false,
    })
      .kind,
    "loading",
  );
});

Deno.test("the next revision follows the highest, whatever the order", () => {
  assertEquals(nextRevision([]), 1);
  assertEquals(
    nextRevision([{ revision: 2 }, { revision: 7 }, { revision: 3 }]),
    8,
  );
});

Deno.test("bindings change one entry and leave the rest", () => {
  assertEquals(withBinding({ a: "1", b: "2" }, "a", "3"), { a: "3", b: "2" });
  assertEquals(withoutBinding({ a: "1", b: "2" }, "a"), { b: "2" });
  assertEquals(freeBindingName({ review: "1" }, "review"), "review-2");
  assertEquals(
    freeBindingName({ review: "1", "review-2": "2" }, "review"),
    "review-3",
  );
  assertEquals(freeBindingName({}, "review"), "review");
});

Deno.test("a new version copies the configuration, changes the bindings and carries their digest", async () => {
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

Deno.test("a version with its last skill removed carries no skill bindings", async () => {
  const input = await versionInputFor(
    { config: { harness: "codex", skillBindings: { review: "sv-1" } } },
    2,
    {},
  );
  assertEquals(input.config, { harness: "codex" } as never);
});

Deno.test("the skills offered leave out turned-off, private, unpublished and already used ones", () => {
  const used = skillRowOf("a", "sv-1", {
    version: skillVersion(1),
    skill: skill({ id: "used" }),
    failed: false,
  });
  assertEquals(
    offeredSkills(
      [
        skill({ id: "ok" }),
        skill({ id: "used" }),
        skill({ id: "off", enabled: false }),
        skill({ id: "mine", scope: "personal" }),
        skill({ id: "none", activeVersionId: null, activeRevision: null }),
      ],
      [used],
    ).map((item: { id: string }) => item.id),
    ["ok"],
  );
});

Deno.test("an update points every binding of the skill at the new version and leaves others", () => {
  assertEquals(
    rebindSkill(
      { guide: "sv-1", "guide-2": "sv-2", review: "other-1" },
      ["sv-1", "sv-2"],
      "sv-4",
    ),
    { guide: "sv-4", "guide-2": "sv-4", review: "other-1" },
  );
});
