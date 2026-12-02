import { assert, assertEquals } from "@std/assert";
import {
  checkSkillMd,
  joinAllowedTools,
  readSkillMdFields,
  SKILL_MD_RULE_CODES,
  skillMdFrontMatterSpan,
  skillMdTemplate,
  skillMdTemplateLines,
  validSkillName,
  writeSkillMdField,
} from "../../packages/contracts/src/skill-md-rules.ts";

const withFields = (fields: string, body = "# Notes\n") =>
  "---\n" + fields + "\n---\n\n" + body;
const found = (text: string, options = {}) =>
  checkSkillMd(text, options).map(({ code, severity }) => ({ code, severity }));

Deno.test("a title becomes a valid name, and a name that cannot be made valid gets none", () => {
  assertEquals(validSkillName("House Style"), "house-style");
  assertEquals(validSkillName("  Café  --  Menu! "), "cafe-menu");
  assertEquals(validSkillName("***"), null);
  assertEquals(validSkillName("a".repeat(65)), null);
  assertEquals(validSkillName("a".repeat(64)), "a".repeat(64));
});

Deno.test("a name with spaces or capitals is an error that carries the fixed name", () => {
  const [problem] = checkSkillMd(
    withFields("name: House Style\ndescription: x"),
  );
  assertEquals(problem.code, "name_invalid");
  assertEquals(problem.severity, "error");
  assertEquals(problem.line, 2);
  assertEquals(problem.params, { suggestion: "house-style" });
});

Deno.test("the same name is only a warning for an imported skill", () => {
  assertEquals(
    found(withFields("name: House Style\ndescription: x"), { imported: true }),
    [{ code: "name_invalid", severity: "warning" }],
  );
});

Deno.test("a doubled, leading or trailing hyphen is not a valid name", () => {
  for (const name of ["a--b", "-a", "a-"]) {
    assertEquals(found(withFields("name: " + name + "\ndescription: x")), [
      { code: "name_invalid", severity: "error" },
    ]);
  }
});

Deno.test("a name over 64 characters and a description over 1,024 each say their count", () => {
  const [name] = checkSkillMd(
    withFields("name: " + "a".repeat(65) + "\ndescription: x"),
  );
  assertEquals(
    [name.code, name.severity, name.params],
    ["name_too_long", "error", { count: 65, limit: 64 }],
  );
  const [description] = checkSkillMd(
    withFields("name: a\ndescription: " + "b".repeat(1025)),
  );
  assertEquals(
    [description.code, description.severity, description.params],
    ["description_too_long", "error", { count: 1025, limit: 1024 }],
  );
  assertEquals(
    found(withFields("name: a\ndescription: " + "b".repeat(1024))),
    [],
  );
});

Deno.test("an unknown field is a warning, a Claude Code field is a different warning", () => {
  assertEquals(
    found(withFields("name: a\ndescription: x\ncolour: red\nmodel: opus")),
    [
      { code: "field_unknown", severity: "warning" },
      { code: "field_claude_code", severity: "warning" },
    ],
  );
});

Deno.test("a standard field with the wrong type is an error, and an allowed-tools list a warning", () => {
  assertEquals(
    found(withFields("name: a\ndescription: x\nlicense: [1]\nmetadata: x")),
    [
      { code: "field_type", severity: "error" },
      { code: "field_type", severity: "error" },
    ],
  );
  const text = withFields(
    "name: a\ndescription: x\nallowed-tools:\n  - Read\n  - Bash",
  );
  assertEquals(found(text), [{
    code: "allowed_tools_list",
    severity: "warning",
  }]);
  assertEquals(
    joinAllowedTools(text),
    withFields("name: a\ndescription: x\nallowed-tools: Read Bash"),
  );
});

Deno.test("a name that mentions claude or anthropic, or differs from its folder, only warns", () => {
  assertEquals(found(withFields("name: claude-notes\ndescription: x")), [
    { code: "name_reserved", severity: "warning" },
  ]);
  const [folder] = checkSkillMd(withFields("name: a\ndescription: x"), {
    folder: "notes",
  });
  assertEquals([folder.code, folder.params], ["name_folder", {
    folder: "notes",
  }]);
  assertEquals(
    found(withFields("name: notes\ndescription: x"), { folder: "notes" }),
    [],
  );
});

Deno.test("a file over 500 lines warns, and 500 lines do not", () => {
  const long = (lines: number) =>
    withFields("name: a\ndescription: x", "line\n".repeat(lines - 5));
  assertEquals(found(long(501)), [{
    code: "skill_md_long",
    severity: "warning",
  }]);
  assertEquals(found(long(500)), []);
});

Deno.test("the template is valid but for the description, and lists each section still to write", () => {
  const text = skillMdTemplate("House style");
  assert(text.startsWith("---\nname: house-style\ndescription:\n---\n"));
  assert(text.includes("# House style\n"));
  assertEquals(
    checkSkillMd(text).map(({ code, severity, params }) => ({
      code,
      severity,
      params,
    })),
    [
      { code: "description_missing", severity: "error", params: {} },
      ...["Purpose", "Inputs", "Steps", "Done when", "When to ask"].map(
        (section) => ({
          code: "template_text",
          severity: "todo" as const,
          params: { section },
        }),
      ),
    ],
  );
});

Deno.test("writing a section stops it being listed as left to write", () => {
  const text = skillMdTemplate("a").replace(
    "Say what this skill helps an agent do, in one or two sentences.",
    "Writes release notes.",
  );
  const sections = checkSkillMd(text).flatMap((problem) =>
    problem.code === "template_text" ? [problem.params.section] : []
  );
  assertEquals(sections, ["Inputs", "Steps", "Done when", "When to ask"]);
});

Deno.test("the fields read from, and write back into, the front matter", () => {
  const text = skillMdTemplate("House style");
  assertEquals(readSkillMdFields(text), {
    state: "ready",
    name: "house-style",
    description: "",
  });
  const written = writeSkillMdField(
    text,
    "description",
    "Writes notes. Use when: asked",
  );
  assert(written.includes('description: "Writes notes. Use when: asked"\n'));
  assertEquals(
    readSkillMdFields(written).description,
    "Writes notes. Use when: asked",
  );
  assertEquals(
    checkSkillMd(written).map((problem) => problem.code).includes(
      "description_missing",
    ),
    false,
  );
  assertEquals(
    writeSkillMdField(text, "name", "notes").split("\n").slice(0, 4),
    ["---", "name: notes", "description:", "---"],
  );
});

Deno.test("a folded description is replaced whole", () => {
  const text =
    "---\nname: a\ndescription: >\n  first\n  second\nlicense: MIT\n---\n\nbody\n";
  assertEquals(readSkillMdFields(text).description, "first second\n");
  assertEquals(
    writeSkillMdField(text, "description", "Short."),
    "---\nname: a\ndescription: Short.\nlicense: MIT\n---\n\nbody\n",
  );
});

Deno.test("typing a field into a file with no front matter adds the block", () => {
  assertEquals(readSkillMdFields("# Notes\n").state, "none");
  assertEquals(
    writeSkillMdField("# Notes\n", "name", "notes"),
    "---\nname: notes\ndescription:\n---\n\n# Notes\n",
  );
  assertEquals(readSkillMdFields("---\nname: [a\n---\n").state, "unreadable");
  assertEquals(
    writeSkillMdField("---\nname: [a\n---\n", "name", "b"),
    "---\nname: [a\n---\n",
  );
});

Deno.test("every code the check can report is in the rule code set", () => {
  const texts = [
    "# none\n",
    "---\nname: a\n",
    "---\nname: [a\n---\n",
    "---\n- a\n---\n",
    withFields(
      "name: A b\ndescription: x\ncolour: red\nmodel: opus\nallowed-tools: [a]",
    ),
    withFields(
      "name: " + "a".repeat(65) + "\ndescription: " + "b".repeat(1025),
    ),
    withFields("name: claude\ndescription:"),
    withFields("name: [x]\ndescription: [y]\nlicense: [1]"),
    withFields("name: a\ndescription: x", "line\n".repeat(600)),
    skillMdTemplate("a"),
  ];
  const codes = texts.flatMap((text) =>
    checkSkillMd(text, { folder: "other" }).map((problem) => problem.code)
  );
  assert(codes.length > 10);
  for (const code of codes) assert(SKILL_MD_RULE_CODES.has(code), code);
});

Deno.test("the front matter span names its last line and its fields", () => {
  assertEquals(skillMdFrontMatterSpan(withFields("name: a\ndescription: b")), {
    endLine: 4,
    fields: ["name", "description"],
    readable: true,
  });
  assertEquals(skillMdFrontMatterSpan("# no front matter\n"), null);
  assertEquals(skillMdFrontMatterSpan("---\nname: a\n"), null);
  assertEquals(
    skillMdFrontMatterSpan("---\nname: a\ndescription: x: y\n---\n"),
    { endLine: 4, fields: [], readable: false },
  );
});

Deno.test("only body lines that still read as the template are listed", () => {
  const template = skillMdTemplate("House style");
  const lines = skillMdTemplateLines(template);
  assert(lines.length > 0);
  const rows = template.split("\n");
  assert(lines.every((line) => rows[line - 1].trim() !== ""));
  const edited = template.replace(rows[lines[0] - 1], "My own words.");
  assertEquals(skillMdTemplateLines(edited).includes(lines[0]), false);
  assertEquals(skillMdTemplateLines("no front matter\n"), []);
});
