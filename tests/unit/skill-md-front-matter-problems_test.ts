import { assert, assertEquals } from "@std/assert";
import { skillMdFrontMatterProblems } from "../../apps/server/src/modules/catalog/skill-md-manifest.ts";

const codes = (text: string) =>
  skillMdFrontMatterProblems(text).map(({ line, code }) => ({ line, code }));

Deno.test("a SKILL.md with no front matter, or nothing at all, is reported on line 1 with the lines to add", () => {
  for (const text of ["# Just a heading\n\nSome words.\n", ""]) {
    const [problem] = skillMdFrontMatterProblems(text);
    assertEquals(problem.line, 1);
    assertEquals(problem.code, "front_matter_missing");
    assert(problem.message.includes("name: my-skill"));
    assert(problem.message.includes("description:"));
  }
});

Deno.test("front matter that never ends is reported", () => {
  assertEquals(codes("---\nname: a\ndescription: b\n"), [
    { line: 1, code: "front_matter_unclosed" },
  ]);
});

Deno.test("YAML that does not parse is reported on the file line where it breaks", () => {
  const [problem] = skillMdFrontMatterProblems(
    "---\nname: a\ndescription: [unclosed\n---\n# Body\n",
  );
  assertEquals(problem.code, "front_matter_yaml_invalid");
  assert(problem.line >= 3, String(problem.line));
  assert(problem.message.includes(`Line ${problem.line}`));
});

Deno.test("front matter that is not fields is reported", () => {
  assertEquals(codes("---\n- a\n- b\n---\n"), [
    { line: 2, code: "front_matter_not_fields" },
  ]);
});

Deno.test("a missing name or description is named, with where to add it", () => {
  assertEquals(codes("---\ndescription: Does things.\n---\n"), [
    { line: 3, code: "name_missing" },
  ]);
  assertEquals(codes("---\nname: my-skill\n---\n"), [
    { line: 3, code: "description_missing" },
  ]);
  assertEquals(codes("---\n---\n"), [
    { line: 2, code: "name_missing" },
    { line: 2, code: "description_missing" },
  ]);
  const [name] = skillMdFrontMatterProblems("---\ndescription: x\n---\n");
  assert(name.message.includes("name: my-skill"));
});

Deno.test("a complete front matter has no problems, and the built-in skill passes", async () => {
  assertEquals(
    codes("---\nname: my-skill\ndescription: Does things.\n---\n# Body\n"),
    [],
  );
  const builtIn = await Deno.readTextFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-authoring/SKILL.md",
      import.meta.url,
    ),
  );
  assertEquals(codes(builtIn), []);
});
