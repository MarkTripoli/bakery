import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  TEAM_TEMPLATE_TEAMS,
  TEAM_WORKFLOW_TEMPLATES,
} from "../../packages/contracts/src/team-workflow-templates.ts";
import { compileWorkflowDocument } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  stepsOfTree,
  treeOf,
} from "../../apps/web/src/pages/library/workflow-tree.ts";
import {
  matchingTemplates,
  templateAsksAPerson,
  templateGlyphs,
  templateStepCount,
} from "../../apps/web/src/pages/library/team-templates.ts";
import en from "../../packages/i18n/locales/en.json" with { type: "json" };

test("every team template compiles in the published grammar", async () => {
  for (const template of TEAM_WORKFLOW_TEMPLATES) {
    const result = await compileWorkflowDocument(template.definition, {
      catalog: defaultWorkflowCompilerCatalog(),
    });
    assert(
      result.ok,
      `${template.id}: ${result.ok ? "" : JSON.stringify(result.diagnostics)}`,
    );
  }
});

test("sales, support, marketing and finance each get two templates", () => {
  for (const team of TEAM_TEMPLATE_TEAMS) {
    assertEquals(
      TEAM_WORKFLOW_TEMPLATES.filter((template) => template.team === team)
        .length,
      2,
      team,
    );
  }
  const ids = TEAM_WORKFLOW_TEMPLATES.map((template) => template.id);
  assertEquals(new Set(ids).size, ids.length);
});

test("the canvas draws every template step as an editable card", () => {
  for (const template of TEAM_WORKFLOW_TEMPLATES) {
    const steps = stepsOfTree(treeOf(template.definition));
    assert(steps.length >= 2, template.id);
    assertEquals(
      steps.filter((step) => step.codeOnly).map((step) => step.id),
      [],
      template.id,
    );
  }
});

test("every template has a title and a line in English", () => {
  const catalog = en as Record<string, string>;
  for (const template of TEAM_WORKFLOW_TEMPLATES) {
    for (const part of ["title", "line"]) {
      const key = `library.templates.item.${template.id}.${part}`;
      assert(typeof catalog[key] === "string", key);
    }
    assert(
      typeof catalog[`library.templates.team.${template.team}`] === "string",
    );
  }
});

test("a template card reads its steps, its people and its shape", () => {
  const leads = TEAM_WORKFLOW_TEMPLATES.find((template) =>
    template.id === "qualify-inbound-leads"
  );
  assert(leads);
  assertEquals(templateGlyphs(leads), ["agent", "ask", "if"]);
  assertEquals(templateStepCount(leads), 4);
  assertEquals(templateAsksAPerson(leads), true);
});

test("templates filter by team and by words", () => {
  const words = (template: { id: string }) => template.id.replaceAll("-", " ");
  assertEquals(
    matchingTemplates(TEAM_WORKFLOW_TEMPLATES, "finance", "", words).map((
      template,
    ) => template.id),
    ["approve-an-expense", "chase-late-invoices"],
  );
  assertEquals(
    matchingTemplates(TEAM_WORKFLOW_TEMPLATES, "all", "  REFUND ", words).map((
      template,
    ) => template.id),
    ["approve-a-refund"],
  );
  assertEquals(
    matchingTemplates(TEAM_WORKFLOW_TEMPLATES, "sales", "refund", words),
    [],
  );
});
