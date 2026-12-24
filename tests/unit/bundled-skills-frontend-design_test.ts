import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { bundledSkills } from "../../apps/server/src/modules/catalog/bundled-skills/index.ts";

async function frontendDesign() {
  const skill = (await bundledSkills()).find((entry) =>
    entry.slug === "frontend-design"
  );
  assert(skill !== undefined, "frontend-design is bundled");
  return skill;
}

async function frontendDesignText(): Promise<string> {
  return new TextDecoder().decode((await frontendDesign()).files[0]!.content);
}

test("the bundled skills list frontend-design beside the others", async () => {
  const slugs = (await bundledSkills()).map((skill) => skill.slug);
  assert(slugs.includes("frontend-design"));
  assert(slugs.includes("bakery-compare-design-options"));
  assertEquals(slugs.at(-1), "bakery-authoring");
});

test("frontend-design ships instructions only under Apache-2.0", async () => {
  const skill = await frontendDesign();
  assertEquals(skill.name, "Design the front end");
  assertEquals(skill.license, "Apache-2.0");
  assertEquals(skill.entryPath, "SKILL.md");
  assertEquals(skill.files.map((file) => [file.path, file.mediaType]), [
    ["SKILL.md", "text/markdown"],
  ]);
});

test("frontend-design tells a design agent what the design must cover", async () => {
  const text = await frontendDesignText();
  for (
    const asked of [
      "purpose",
      "audience",
      "tone",
      "type scale",
      "spacing rhythm",
      "dark theme",
      "Tailwind",
      "shadcn",
      "empty",
      "loading",
      "error",
      "disabled",
      "exact words",
      "templated look",
      "self-contained HTML",
      "`out/`",
      "1440x900 light",
      "1440x900 dark",
      "390x844",
      "Open every PNG",
    ]
  ) assert(text.includes(asked), asked);
});

test("frontend-design says the render tool names the PNG and the agent uses the returned path", async () => {
  const text = await frontendDesignText();
  for (
    const said of [
      "The render tool names the PNG itself",
      "`<stem>-<width>x<height>-<scheme>.png`",
      "returns its path",
      "use the path the tool returns",
      "at the path the render tool returned",
    ]
  ) assert(text.includes(said), said);
  assert(
    !text.includes("settings-1440-light.png"),
    "the skill never asks the agent to name an image itself",
  );
});
