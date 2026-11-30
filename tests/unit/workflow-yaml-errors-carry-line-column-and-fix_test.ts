import { assertEquals } from "@std/assert";
import { decodeWorkflowYaml } from "@bakery/contracts/workflow-compiler";

function firstProblem(text: string) {
  const decoded = decodeWorkflowYaml(text);
  if (decoded.ok) throw new Error("expected the YAML to be refused");
  const [first] = decoded.diagnostics;
  return {
    code: first!.code,
    line: first!.line,
    column: first!.column,
    fix: first!.fix,
  };
}

Deno.test("a tab in the indent names its line, column one and the fix", () => {
  assertEquals(firstProblem("name: build\nsteps:\n\t- id: one\n"), {
    code: "yaml_tab_indent",
    line: 3,
    column: 1,
    fix: "Replace the tabs with spaces.",
  });
});

Deno.test("a colon inside a value points at that colon", () => {
  assertEquals(
    firstProblem("name: build\ndescription: Run it: then stop\n"),
    {
      code: "yaml_colon_in_value",
      line: 2,
      column: 20,
      fix: "Put the whole value in quotes.",
    },
  );
});

Deno.test("a bracket that never closes points at where it opens", () => {
  assertEquals(firstProblem("name: build\ntags: [one, two\n"), {
    code: "yaml_bracket_unclosed",
    line: 2,
    column: 7,
    fix: "If the value is text, put all of it in quotes.",
  });
});

Deno.test("an unclosed quote names its line and the fix", () => {
  const problem = firstProblem('name: "build\nsteps: []\n');
  assertEquals(problem.code, "yaml_quote_unclosed");
  assertEquals(problem.line, 1);
  assertEquals(problem.fix, "Add the closing quote at the end of the value.");
});

Deno.test("a repeated key names the second time it appears", () => {
  assertEquals(firstProblem("name: build\nsteps: []\nname: again\n"), {
    code: "definition_duplicate_key",
    line: 3,
    column: 1,
    fix: "Keep one and delete the other.",
  });
});

Deno.test("anchors, aliases and tags name where they are", () => {
  assertEquals(firstProblem("a: &x 1\nb: *x\n").line, 1);
  assertEquals(firstProblem("a: 1\nb: !custom x\n"), {
    code: "yaml_tag_forbidden",
    line: 2,
    column: 4,
    fix: "Write the value out in full.",
  });
});

Deno.test("a prefix or a map on the next line points at the marker", () => {
  const spot = (text: string) => {
    const { line, column } = firstProblem(text);
    return [line, column];
  };
  assertEquals(spot("a: &x\n  b: 1\n"), [1, 4]);
  assertEquals(spot("&k a: 1\n"), [1, 1]);
  assertEquals(spot("!t a: 1\n"), [1, 1]);
  assertEquals(spot("a: !!str 5\n"), [1, 4]);
});

Deno.test("a directive or a second document names its line", () => {
  assertEquals(firstProblem("%YAML 1.2\n---\na: 1\n").line, 1);
  const second = firstProblem("a: 1\n---\nb: 2\n");
  assertEquals([second.code, second.line, second.column], [
    "yaml_multiple_documents",
    2,
    1,
  ]);
});

Deno.test("a second document says how to keep one", () => {
  assertEquals(
    firstProblem("a: 1\n---\nb: 2\n").fix,
    "Keep one document: delete the --- line and everything after it.",
  );
});

Deno.test("a leading byte order mark does not move the mark or change the kind", () => {
  for (
    const [text, code, line, column] of [
      ["a: &x 1\n", "yaml_alias_forbidden", 1, 4],
      ["a: !custom x\n", "yaml_tag_forbidden", 1, 4],
      ["%YAML 1.2\n---\na: 1\n", "yaml_tag_forbidden", 1, 1],
      ["d: Run it: then stop\n", "yaml_colon_in_value", 1, 10],
      ["t: [one, two\n", "yaml_bracket_unclosed", 1, 4],
    ] as const
  ) {
    for (const prefix of ["", "\uFEFF"]) {
      const problem = firstProblem(prefix + text);
      assertEquals([problem.code, problem.line, problem.column], [
        code,
        line,
        column,
      ], JSON.stringify(prefix + text));
    }
  }
});

Deno.test("a tag the parser refuses reports a tag, not an alias", () => {
  assertEquals(firstProblem("a: !a !b 1\n").code, "yaml_tag_forbidden");
});

Deno.test("a message never echoes the submitted text", () => {
  const decoded = decodeWorkflowYaml("secretword: Run it: secretvalue\n");
  if (decoded.ok) throw new Error("expected the YAML to be refused");
  const text = JSON.stringify(decoded.diagnostics);
  assertEquals(text.includes("secretword"), false);
  assertEquals(text.includes("secretvalue"), false);
});
