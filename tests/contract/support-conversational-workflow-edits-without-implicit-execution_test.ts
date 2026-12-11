import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  buildCoordinatorTurnJobInput,
  COORDINATOR_WORKFLOW_DRAFTS_MAX,
  CoordinatorModelOutputSchema,
  coordinatorOutputJsonSchema,
  CoordinatorTurnJobInputSchema,
  type CoordinatorTurnSource,
} from "../../packages/contracts/src/coordinator-turn.ts";

const DEFINITION = Object.freeze({
  kind: "fixed",
  steps: [{ id: "first", uses: "workflow.noop" }],
});

function source(
  workflowDrafts?: CoordinatorTurnSource["workflowDrafts"],
): CoordinatorTurnSource {
  return {
    turnId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    contextThroughSequence: "200",
    messages: Array.from({ length: 200 }, (_, index) => ({
      sequence: String(index + 1),
      authorId: crypto.randomUUID(),
      messageType: "user_message",
      intent: "discussion",
      body: "x".repeat(1_000),
    })),
    scope: { applicationId: null, repositoryId: null, taskId: null },
    openQuestions: [],
    currentPlanRevision: null,
    ...(workflowDrafts ? { workflowDrafts } : {}),
  };
}

const drafts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    workflowId: crypto.randomUUID(),
    name: `flow ${index}`,
    draftVersion: index === 0 ? null : index,
    definition: index < 2 ? DEFINITION : null,
  }));

test("the coordinator job carries the opened drafts within the job input bound", () => {
  const offered = drafts(COORDINATOR_WORKFLOW_DRAFTS_MAX + 3);
  const input = CoordinatorTurnJobInputSchema.parse(
    buildCoordinatorTurnJobInput(source(offered)),
  );
  assertEquals(
    input.workflowDrafts,
    offered.slice(0, COORDINATOR_WORKFLOW_DRAFTS_MAX),
  );
  assert(input.truncatedBeforeSequence !== null);
});

test("a conversation without workflows sends no draft field", () => {
  for (const none of [undefined, []]) {
    assertEquals(
      "workflowDrafts" in buildCoordinatorTurnJobInput(source(none)),
      false,
    );
  }
});

test("a draft entry refuses any field beyond what the coordinator may see", () => {
  const input = buildCoordinatorTurnJobInput(source(drafts(1)));
  assertEquals(
    CoordinatorTurnJobInputSchema.safeParse({
      ...input,
      workflowDrafts: [{
        ...input.workflowDrafts![0],
        draftId: crypto.randomUUID(),
      }],
    }).success,
    false,
  );
});

test("the answer vocabulary has no way to publish, activate or start anything", () => {
  const proposal = {
    type: "definitionProposal",
    name: "Flow",
    definition: DEFINITION,
  };
  assert(
    CoordinatorModelOutputSchema.safeParse({ effects: [proposal] }).success,
  );
  for (
    const effect of [
      { type: "publish", workflowId: crypto.randomUUID() },
      { type: "activate", workflowId: crypto.randomUUID() },
      { type: "run", workflowId: crypto.randomUUID() },
      { ...proposal, publish: true },
      { ...proposal, activate: true },
    ]
  ) {
    assertEquals(
      CoordinatorModelOutputSchema.safeParse({ effects: [effect] }).success,
      false,
      JSON.stringify(effect),
    );
  }
  const answer = coordinatorOutputJsonSchema() as {
    properties: {
      effects: {
        items: { oneOf: { properties: { type: { const: string } } }[] };
      };
    };
  };
  assertEquals(
    answer.properties.effects.items.oneOf.map((effect) =>
      effect.properties.type.const
    ),
    ["reply", "question", "planRevision", "definitionProposal", "noop"],
  );
});
