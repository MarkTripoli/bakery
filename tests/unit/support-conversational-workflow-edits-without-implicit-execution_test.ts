import { assertEquals, assertStringIncludes } from "@std/assert";
import { summarizeWorkflowEdit } from "../../apps/server/src/modules/workflows/edit-proposal-summary.ts";
import { openConversationWorkflowDrafts } from "../../apps/server/src/modules/workflows/opened-drafts.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { coordinatorPrompt } from "../../apps/worker/src/claude-coordinator.ts";
import { buildCoordinatorTurnJobInput } from "../../packages/contracts/src/coordinator-turn.ts";

const VALID = Object.freeze({
  valid: true,
  errors: [],
  warnings: [],
});

Deno.test("an identical proposal reports no changes", () => {
  const definition = {
    kind: "fixed",
    steps: [{ id: "first", uses: "workflow.noop" }],
  };
  assertEquals(summarizeWorkflowEdit(definition, definition, VALID), {
    stepsAdded: [],
    stepsRemoved: [],
    stepsChanged: [],
    requirementChanges: [],
    bindingChanges: [],
    workflowAgentsChanged: false,
    otherChanges: [],
    diagnostics: { valid: true, errors: [], warnings: [] },
  });
});

Deno.test("added, removed and changed steps are named by id", () => {
  const base = {
    kind: "fixed",
    steps: [
      { id: "keep", uses: "workflow.noop" },
      { id: "drop", uses: "workflow.noop" },
      { id: "edit", uses: "workflow.noop", with: { a: 1 } },
    ],
  };
  const proposed = {
    kind: "fixed",
    steps: [
      { id: "keep", uses: "workflow.noop" },
      { id: "edit", uses: "workflow.noop", with: { a: 2 } },
      { id: "add", uses: "workflow.stop" },
    ],
  };
  const summary = summarizeWorkflowEdit(base, proposed, VALID);
  assertEquals(summary.stepsAdded, ["add"]);
  assertEquals(summary.stepsRemoved, ["drop"]);
  assertEquals(summary.stepsChanged, ["edit"]);
  assertEquals(summary.requirementChanges, []);
  assertEquals(summary.bindingChanges, []);
});

Deno.test("requirement and binding changes are reported per kept step", () => {
  const base = {
    kind: "fixed",
    agents: { default: "11111111-1111-4111-8111-111111111111" },
    steps: [
      { id: "build", uses: "agent.freeform", requires: ["git"] },
      { id: "check", uses: "quality.check" },
    ],
  };
  const proposed = {
    kind: "fixed",
    agents: { default: "22222222-2222-4222-8222-222222222222" },
    steps: [
      { id: "build", uses: "agent.freeform", requires: ["git", "shell"] },
      {
        id: "check",
        uses: "review.independent",
        agentVersionId: "33333333-3333-4333-8333-333333333333",
      },
    ],
  };
  const summary = summarizeWorkflowEdit(base, proposed, VALID);
  assertEquals(summary.stepsChanged, ["build", "check"]);
  assertEquals(summary.requirementChanges, ["build"]);
  assertEquals(summary.bindingChanges, ["check"]);
  assertEquals(summary.workflowAgentsChanged, true);
  assertEquals(summary.otherChanges, []);
});

Deno.test("top-level fields other than steps and agents are listed, sorted", () => {
  const summary = summarizeWorkflowEdit(
    { kind: "fixed", name: "a", steps: [] },
    { kind: "dynamic", inputs: { x: 1 }, steps: [] },
    VALID,
  );
  assertEquals(summary.otherChanges, ["inputs", "kind", "name"]);
});

Deno.test("steps without an id are keyed by their position", () => {
  const summary = summarizeWorkflowEdit(
    { steps: [{ uses: "workflow.noop" }] },
    { steps: [{ uses: "workflow.stop" }, { uses: "workflow.noop" }] },
    VALID,
  );
  assertEquals(summary.stepsChanged, ["/steps/0"]);
  assertEquals(summary.stepsAdded, ["/steps/1"]);
});

Deno.test("diagnostics carry the validator's findings, capped at one hundred each", () => {
  const issue = { path: "/steps/0", code: "step_unknown_action", message: "m" };
  const summary = summarizeWorkflowEdit({ steps: [] }, { steps: [] }, {
    valid: false,
    errors: Array.from({ length: 150 }, () => issue),
    warnings: [issue],
  });
  assertEquals(summary.diagnostics.valid, false);
  assertEquals(summary.diagnostics.errors.length, 100);
  assertEquals(summary.diagnostics.warnings, [issue]);
});

Deno.test("a non-object document counts as having no steps", () => {
  const summary = summarizeWorkflowEdit(null, {
    steps: [{ id: "a", uses: "workflow.noop" }],
  }, VALID);
  assertEquals(summary.stepsAdded, ["a"]);
});

Deno.test("the coordinator is told how to refine a listed workflow and that a proposal never publishes or runs", () => {
  const workflowId = crypto.randomUUID();
  const prompt = coordinatorPrompt(buildCoordinatorTurnJobInput({
    turnId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    contextThroughSequence: "1",
    messages: [],
    scope: { applicationId: null, repositoryId: null, taskId: null },
    openQuestions: [],
    currentPlanRevision: null,
    workflowDrafts: [{
      workflowId,
      name: "Weekly update",
      draftVersion: 3,
      definition: { kind: "fixed", steps: [] },
    }],
  }));
  assertStringIncludes(prompt, '"type":"definitionProposal"');
  assertStringIncludes(prompt, "A proposal never publishes, activates or runs");
  assertStringIncludes(prompt, "agent.freeform");
  assertStringIncludes(prompt, workflowId);
});

function openedBy(rows: readonly unknown[], showDefinitions: boolean) {
  return openConversationWorkflowDrafts(
    {
      query: () => Promise.resolve({ rows }),
    } as unknown as PgTransactionClient,
    {
      organizationId: crypto.randomUUID(),
      conversationId: crypto.randomUUID(),
      showDefinitions,
    },
  );
}

Deno.test("definitions that do not fit the turn's room are withheld while every draft version stays pinned", async () => {
  const row = (index: number, size: number) => ({
    workflow_id: `workflow-${index}`,
    name: `flow ${index}`,
    latest_version_id: `version-${index}`,
    draft_version: index,
    definition: { filler: "x".repeat(size) },
  });
  const rows = [row(1, 20_000), row(2, 20_000), row(3, 100)];
  assertEquals(
    (await openedBy(rows, true)).map((
      { draftVersion, definition },
    ) => [draftVersion, definition !== null]),
    [[1, true], [2, false], [3, true]],
  );
  assertEquals(
    (await openedBy(rows, false)).map((
      { draftVersion, definition },
    ) => [draftVersion, definition]),
    [[1, null], [2, null], [3, null]],
  );
});
