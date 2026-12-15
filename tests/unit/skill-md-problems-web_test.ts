import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { DraftProblem } from "../../apps/web/src/pages/library/skill-draft-state.ts";
import {
  fixFor,
  liveProblems,
  problemField,
  shownProblems,
  skillStatus,
} from "../../apps/web/src/pages/library/skill-md-problems.ts";
import { skillMdTemplate } from "../../packages/contracts/src/skill-md-rules.ts";

const server = (
  code: string,
  file: string | null,
  severity: DraftProblem["severity"] = "error",
): DraftProblem => ({
  file,
  line: 1,
  column: null,
  severity,
  params: {},
  code,
  message: code,
  missingPath: null,
});
const live = (text: string) => liveProblems("SKILL.md", text, null);
const codes = (problems: readonly DraftProblem[]) =>
  problems.map((problem) => problem.code);

test("a new template asks for a description first, then lists what is left to write", () => {
  const problems = shownProblems(
    live(skillMdTemplate("House style")),
    null,
    "SKILL.md",
  );
  assertEquals(codes(problems), [
    "description_missing",
    "template_text",
    "template_text",
    "template_text",
    "template_text",
    "template_text",
  ]);
  const status = skillStatus(problems);
  assertEquals(status.tone, "danger");
  assertEquals(status.lead.values, { count: 1 });
  assertEquals(
    status.next?.words.key,
    "library.skills.editor.next.description",
  );
});

test("with only sections left, the status says publishing works and names the next section", () => {
  const text = skillMdTemplate("a").replace(
    "description:",
    "description: Does a thing.",
  );
  const status = skillStatus(live(text));
  assertEquals(status.tone, "warning");
  assertEquals(status.lead.key, "library.skills.editor.status.left");
  assertEquals(status.next?.words.values, { section: "Purpose" });
});

test("a clean file is ready, and warnings alone still publish", () => {
  const clean = "---\nname: a\ndescription: x\n---\n\n# A\n";
  assertEquals(skillStatus(live(clean)).tone, "success");
  const warned = skillStatus(
    live(clean.replace("---\n\n", "colour: red\n---\n\n")),
  );
  assertEquals(warned.tone, "warning");
  assertEquals(warned.lead.values, { count: 1 });
  assertEquals(warned.next, null);
});

test("the live check replaces the server's rules for the entry file and keeps the rest", () => {
  const shown = shownProblems(
    [],
    [
      server("description_missing", "SKILL.md"),
      server("license", null),
      server("reference_chain", "references/a.md", "warning"),
    ],
    "SKILL.md",
  );
  assertEquals(codes(shown), ["license", "reference_chain"]);
});

test("errors list before warnings, and warnings before what is left to write", () => {
  const shown = shownProblems(
    [
      server("template_text", "SKILL.md", "todo"),
      server("field_unknown", "SKILL.md", "warning"),
    ],
    [server("license", null)],
    "SKILL.md",
  );
  assertEquals(codes(shown), ["license", "field_unknown", "template_text"]);
});

test("name and description problems belong to their field", () => {
  assertEquals(problemField(server("name_invalid", "SKILL.md")), "name");
  assertEquals(
    problemField(server("description_too_long", "SKILL.md")),
    "description",
  );
  assertEquals(problemField(server("allowed_tools_list", "SKILL.md")), null);
});

test("each fixable problem has a one-press fix that clears it", () => {
  const cases: readonly [string, string][] = [
    ["# Notes\n", "front_matter_missing"],
    ["---\nname: House Style\ndescription: x\n---\n", "name_invalid"],
    ["---\ndescription: x\n---\n", "name_missing"],
    [
      "---\nname: a\ndescription: x\nallowed-tools:\n  - Read\n  - Bash\n---\n",
      "allowed_tools_list",
    ],
  ];
  for (const [text, code] of cases) {
    const problem = live(text).find((item) => item.code === code);
    assert(problem !== undefined, code);
    const fix = fixFor(problem, "House style");
    assert(fix !== null, code);
    assertEquals(
      codes(live(fix.change(text))).includes(code),
      false,
      code,
    );
  }
});

test("a problem with no mechanical fix offers none", () => {
  const problem = live("---\nname: a\n---\n").find((item) =>
    item.code === "description_missing"
  );
  assert(problem !== undefined);
  assertEquals(fixFor(problem, "a"), null);
});

test("a missing licence names the field, and a SKILL.md description problem still asks for a description", () => {
  const licence = skillStatus([server("license", null)]);
  assertEquals(licence.next?.words.key, "library.skills.editor.next.licence");
  const onLineThree = { ...server("description_missing", "SKILL.md"), line: 3 };
  assertEquals(
    skillStatus([onLineThree]).next?.words.key,
    "library.skills.editor.next.description",
  );
});
