import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";

// Issue #39: the contract for finding a conversation's workflow proposals.

const catalog = JSON.parse(
  await readFile("docs/technical-design/api-catalog.json", "utf8"),
) as { actions: Array<Record<string, unknown>> };

const proposal = {
  id: "8f8b5e43-2c2f-4b4a-9a43-5d6f3c1b2a10",
  conversationId: "0b6c3c8e-7a1d-4f1e-8d2a-3c4b5a6d7e8f",
  turnId: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
  workflowId: null,
  baseDraftVersion: null,
  name: "Weekly dependency update",
  definition: { kind: "fixed", steps: [] },
  digest: "a".repeat(64),
  state: "accepted",
  decidedBy: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a",
  decidedByName: "Ana",
  decidedAt: "2026-11-21T10:00:00.000Z",
  supersededByVersionId: null,
  createdAt: "2026-11-21T09:00:00.000Z",
  updatedAt: "2026-11-21T10:00:00.000Z",
  version: 2,
  messageId: "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b",
  stepChanges: null,
  targetManaged: false,
  targetCopyWorkflowId: null,
};

test("a proposal read carries its step changes and its built-in target's copy", () => {
  const schema = contractSchemas.WorkflowDefinitionProposal;
  const change = {
    ...proposal,
    workflowId: "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c",
    stepChanges: [
      {
        stepId: "flow.check",
        change: "added",
        before: null,
        after: { id: "check", uses: "workflow.noop" },
        previousStepId: "flow.implement",
      },
    ],
    targetManaged: true,
    targetCopyWorkflowId: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
  };
  assertEquals(schema.parse(change).stepChanges?.[0].change, "added");
  assertThrows(() =>
    schema.parse({
      ...change,
      stepChanges: [{ ...change.stepChanges[0], change: "moved" }],
    })
  );
  assertThrows(() => schema.parse({ ...proposal, messageId: undefined }));
});

test("workflowDefinitionProposals.list reads a conversation's proposals as the conversation does", () => {
  const entry = catalog.actions.find((action) =>
    action.action === "workflowDefinitionProposals.list"
  );
  assert(entry, "workflowDefinitionProposals.list missing from the catalog");
  assertEquals(entry.method, "GET");
  assertEquals(
    entry.path,
    "/v1/conversations/{id}/workflow-definition-proposals",
  );
  assertEquals(entry.permission, "conversation:read");
  assertEquals(entry.input, "CursorQuery");
  assertEquals(entry.output, "Page<WorkflowDefinitionProposal>");
  assertEquals(entry.organizationContext, "required_authenticated_context");
});

test("a proposal page carries items and nextCursor, and each proposal names its decider", () => {
  const page = contractSchemas["Page<WorkflowDefinitionProposal>"].parse({
    items: [proposal, { ...proposal, decidedBy: null, decidedByName: null }],
    nextCursor: null,
  }) as { items: { decidedByName: string | null }[] };
  assertEquals(page.items[0].decidedByName, "Ana");
  assertEquals(page.items[1].decidedByName, null);
  assertThrows(() =>
    contractSchemas.WorkflowDefinitionProposal.parse({
      ...proposal,
      decidedByName: undefined,
    })
  );
  const schemas = JSON.parse(
    readFileSync("docs/technical-design/transport-schemas.json", "utf8"),
  ) as {
    outputs: Record<string, { fieldDescriptions: Record<string, string> }>;
  };
  assert(
    (schemas.outputs.WorkflowDefinitionProposal.fieldDescriptions
      .decidedByName ?? "").length > 20,
    "decidedByName has a meaningful description",
  );
});
