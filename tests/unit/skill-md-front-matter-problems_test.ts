import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  parseSkillMdFrontMatter,
  skillMdFrontMatterProblems,
  SkillMdManifestInvalid,
} from "../../apps/server/src/modules/catalog/skill-md-manifest.ts";
import { bundledSkills } from "../../apps/server/src/modules/catalog/bundled-skills/index.ts";

const found = (text: string) =>
  skillMdFrontMatterProblems(text).map(({ line, code, message }) => ({
    line,
    code,
    message,
  }));
const codes = (text: string) =>
  found(text).map(({ line, code }) => ({ line, code }));

Deno.test("a SKILL.md with no front matter, or nothing at all, gets the designed sentence on line 1", () => {
  for (const text of ["# Just a heading\n\nSome words.\n", ""]) {
    assertEquals(found(text), [{
      line: 1,
      code: "front_matter_missing",
      message:
        "SKILL.md has no front matter. It must start with a name and a description between two --- lines.",
    }]);
  }
});

Deno.test("the missing front matter sentence names the instructions file that was checked", () => {
  const [problem] = skillMdFrontMatterProblems("# Notes\n", "docs/GUIDE.md");
  assertEquals(
    problem.message,
    "docs/GUIDE.md has no front matter. It must start with a name and a description between two --- lines.",
  );
});

Deno.test("the import parser refuses exactly when the draft check finds a front matter problem", () => {
  for (
    const text of [
      "# none\n",
      "---\nname: a\n",
      "---\nname:a\ndescription: b\n---\n",
      "---\nname: [a\n---\n",
      "---\n- a\n---\n",
    ]
  ) {
    assertThrows(() => parseSkillMdFrontMatter(text), SkillMdManifestInvalid);
  }
  assertEquals(
    parseSkillMdFrontMatter("---\nname: a\ndescription: b\n---\n"),
    { name: "a", description: "b" },
  );
});

Deno.test("front matter that never ends gets the designed sentence", () => {
  assertEquals(found("---\nname: a\ndescription: b\n"), [{
    line: 1,
    code: "front_matter_unclosed",
    message:
      "The front matter starts on line 1 but never ends. Add a line with --- after the last field.",
  }]);
});

Deno.test("a colon inside a value is explained at its file line and column", () => {
  const [problem] = found(
    "---\nname: notes\ndescription: Writes notes. Use when: asked\n---\n",
  );
  assertEquals(problem.code, "front_matter_yaml");
  assertEquals(problem.line, 3);
  assertEquals(
    problem.message,
    'Column 36: The colon after "Use when" starts a new field, so the description stops there. Put the whole description in quotes.',
  );
});

Deno.test("a tab, a repeated key and an unclosed quote each get their sentence", () => {
  const tab = found("---\nname: a\n\tdescription: b\n---\n")[0];
  assertEquals(tab.code, "front_matter_yaml");
  assert(tab.message.includes("starts with a tab"), tab.message);
  const twice = found("---\nname: a\nname: b\ndescription: c\n---\n")[0];
  assertEquals(twice.line, 3);
  assert(
    twice.message.includes('"name" appears twice, on lines 2 and 3'),
    twice.message,
  );
  const quote = found('---\nname: a\ndescription: "open\n---\n')[0];
  assertEquals(quote.code, "front_matter_yaml");
  assert(/^Column \d+: /.test(quote.message), quote.message);
});

Deno.test("a field with no space after its colon is named at its line wherever it sits", () => {
  for (
    const [text, line] of [
      ["---\nname:notes\ndescription: Does things.\n---\n", 2],
      ["---\nname: notes\ndescription:Does things.\nlicense: MIT\n---\n", 3],
      ["---\nname:notes\ndescription:Does things.\n---\n", 2],
    ] as const
  ) {
    const [problem] = found(text);
    assertEquals(problem.code, "front_matter_yaml");
    assertEquals(problem.line, line);
    assert(
      problem.message.endsWith(`Line ${line} needs a space after the colon.`),
      problem.message,
    );
  }
});

Deno.test("anything else the reader rejects says where to look", () => {
  const [problem] = found("---\nname: [a\n---\n");
  assertEquals(problem.code, "front_matter_yaml");
  assert(/^Column \d+: /.test(problem.message), problem.message);
});

Deno.test("a missing name or description gets the designed sentence", () => {
  assertEquals(found("---\ndescription: Does things.\n---\n"), [{
    line: 1,
    code: "name_missing",
    message: "Add a name to the front matter, like name: release-notes.",
  }]);
  assertEquals(found("---\nname: my-skill\n---\n"), [{
    line: 1,
    code: "description_missing",
    message:
      "Add a description to the front matter. Agents use it to decide when to use the skill.",
  }]);
  assertEquals(codes("---\n---\n"), [
    { line: 1, code: "name_missing" },
    { line: 1, code: "description_missing" },
  ]);
});

Deno.test("a name or description that is not text is a field type problem at its own line", () => {
  assertEquals(found("---\ndescription: Does things.\nname: 2024\n---\n"), [{
    line: 3,
    code: "field_type",
    message: "name must be one line of text.",
  }]);
  assertEquals(codes("---\nname: my-skill\n\ndescription: [a, b]\n---\n"), [
    { line: 4, code: "field_type" },
  ]);
  assertEquals(codes("---\n- a\n- b\n---\n"), [{
    line: 2,
    code: "field_type",
  }]);
});

Deno.test("a name over the limit says how long it is, at its line", () => {
  const [problem] = found(
    `---\ndescription: Does things.\nname: ${"n".repeat(500)}\n---\n`,
  );
  assertEquals(problem.line, 3);
  assertEquals(problem.code, "name_too_long");
  assert(
    problem.message.startsWith("The name is 500 characters."),
    problem.message,
  );
});

Deno.test("no message spans more than one line", () => {
  for (
    const text of ["", "---\nname: a\n", "---\nname: [a\n---\n", "---\n---\n"]
  ) {
    for (const problem of found(text)) {
      assert(!problem.message.includes("\n"), problem.message);
    }
  }
});

Deno.test("a complete front matter has no problems, and every built-in skill passes under its own name", async () => {
  assertEquals(
    codes("---\nname: my-skill\ndescription: Does things.\n---\n# Body\n"),
    [],
  );
  for (const skill of await bundledSkills()) {
    const text = new TextDecoder().decode(skill.files[0]!.content);
    assertEquals(codes(text), [], skill.slug);
    assertEquals(parseSkillMdFrontMatter(text).name, skill.slug);
  }
});

Deno.test("a value that opens a list or group and never closes says so at the bracket", () => {
  const list = found("---\nname: notes\ndescription: [Writes notes\n---\n");
  assertEquals(list.length, 1);
  assertEquals(list[0].line, 3);
  assertEquals(
    list[0].message,
    'Column 14: The description starts with "[", so YAML reads it as a list, and the list never closes. If the description is text, put all of it in quotes.',
  );
  const [group] = found("---\nname: {notes\ndescription: b\n---\n");
  assertEquals(group.line, 2);
  assertEquals(
    group.message,
    'Column 7: The name starts with "{", so YAML reads it as a group of fields, and the group never closes. If the name is text, put all of it in quotes.',
  );
});

Deno.test("a list or group that does close is never reported as unclosed", () => {
  for (
    const front of [
      'tags: [\n  "one"\n  "two"\n]',
      "tools: [\n  Read,\n  Write: x: y,\n]",
      'meta: {\n  a: "1"\n  b: "2"\n}',
    ]
  ) {
    const problems = found(`---\nname: a\ndescription: b\n${front}\n---\n`);
    assertEquals(problems.length, 1, front);
    assert(!problems[0].message.includes("never closes. If"), front);
  }
  const [later] = found("---\nname: a\ndescription: [Writes\ntags: [x]\n---\n");
  assertEquals(later.line, 3);
  assert(later.message.includes("the list never closes"), later.message);
});

Deno.test("a front matter over the size limit is refused before it is parsed", () => {
  const keys = Array.from({ length: 24_000 }, (_, index) => `k${index}: v`);
  const text = `---\nname: a\ndescription: b\n${keys.join("\n")}\n---\n`;
  const [problem] = found(text);
  assertEquals(problem.code, "front_matter_too_long");
  assertEquals(problem.line, 2);
  assert(
    problem.message.endsWith(
      "Use 16000 or fewer, and put longer text below the closing --- line.",
    ),
  );
  assertThrows(() => parseSkillMdFrontMatter(text), SkillMdManifestInvalid);
});

Deno.test("a front matter at the size limit is still read", () => {
  const head = "name: a\ndescription: b\nmetadata:\n  note: ";
  const note = "c".repeat(16_000 - head.length - 1);
  assertEquals(found(`---\n${head}${note}\n---\n`), []);
});
