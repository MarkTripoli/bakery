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

Deno.test("a message never echoes the submitted text", () => {
  const decoded = decodeWorkflowYaml("secretword: Run it: secretvalue\n");
  if (decoded.ok) throw new Error("expected the YAML to be refused");
  const text = JSON.stringify(decoded.diagnostics);
  assertEquals(text.includes("secretword"), false);
  assertEquals(text.includes("secretvalue"), false);
});
