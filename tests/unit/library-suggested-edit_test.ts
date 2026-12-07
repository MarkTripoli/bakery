import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  changeLines,
  isStale,
  pendingSuggestions,
  previewOf,
  refusalOf,
} from "../../apps/web/src/pages/library/suggested-edit.ts";

type Proposal = Parameters<typeof pendingSuggestions>[0][number];

const summary = (
  overrides: Partial<Proposal["changeSummary"]> = {},
): Proposal["changeSummary"] => ({
  stepsAdded: [],
  stepsRemoved: [],
  stepsChanged: [],
  requirementChanges: [],
  bindingChanges: [],
  workflowAgentsChanged: false,
  otherChanges: [],
  diagnostics: { valid: true, errors: [], warnings: [] },
  ...overrides,
});

const proposal = (
  id: string,
  createdAt: string,
  status: Proposal["status"] = "proposed",
): Proposal => ({
  id,
  workflowId: "w",
  draftId: "d",
  baseDraftVersion: 3,
  conversationId: null,
  turnId: null,
  definition: {},
  digest: "x",
  changeSummary: summary(),
  status,
  proposedBy: "p",
  decidedBy: null,
  decidedAt: null,
  appliedDraftVersion: null,
  createdAt,
  updatedAt: createdAt,
  version: 1,
});

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  uses: "task.brief",
  ...extra,
});

const failure = (status: number, reason?: string) => ({
  kind: "problem",
  problem: { status, ...(reason === undefined ? {} : { reason }) },
});

test("only suggestions still waiting are listed, oldest first", () => {
  const listed = pendingSuggestions([
    proposal("c", "2026-12-01T10:00:00.000Z"),
    proposal("a", "2026-12-01T08:00:00.000Z"),
    proposal("b", "2026-12-01T09:00:00.000Z", "applied"),
    proposal("d", "2026-12-01T09:30:00.000Z", "rejected"),
    proposal("e", "2026-12-01T08:00:00.000Z"),
  ]);
  assertEquals(listed.map((item) => item.id), ["a", "e", "c"]);
});

test("the preview marks added and changed steps and keeps a removed step in its old place", () => {
  const preview = previewOf(
    { steps: [step("one"), step("two"), step("three")] },
    {
      definition: { steps: [step("one", { name: "Renamed" }), step("four")] },
      changeSummary: summary({
        stepsAdded: ["four"],
        stepsChanged: ["one"],
        stepsRemoved: ["two", "three"],
      }),
    },
  );
  const steps = (preview.definition as { steps: { id: string }[] }).steps;
  assertEquals(steps.map((one) => one.id), ["one", "two", "three", "four"]);
  assertEquals([...preview.marks], [
    ["four", "new"],
    ["one", "changed"],
    ["two", "removed"],
    ["three", "removed"],
  ]);
});

test("a step the draft no longer has is not drawn as removed", () => {
  const preview = previewOf(
    { steps: [step("one")] },
    {
      definition: { steps: [step("one")] },
      changeSummary: summary({ stepsRemoved: ["gone"] }),
    },
  );
  assertEquals([...preview.marks], []);
  assertEquals((preview.definition as { steps: unknown[] }).steps.length, 1);
});

test("a suggestion is stale once the draft is not the one at the version it was made for", () => {
  const made = proposal("a", "2026-12-01T08:00:00.000Z");
  assertEquals(isStale(made, { id: "d", version: 3 }), false);
  assertEquals(isStale(made, { id: "d", version: 4 }), true);
  assertEquals(isStale(made, { id: "other", version: 3 }), true);
  assertEquals(isStale(made, null), true);
});

test("a refused decision is sorted into what the person is told", () => {
  assertEquals(
    refusalOf(failure(409, "workflow_edit_proposal_decided")),
    "decided",
  );
  assertEquals(refusalOf(failure(409)), "versionMoved");
  assertEquals(refusalOf(failure(412)), "versionMoved");
  assertEquals(refusalOf(failure(403)), "forbidden");
  assertEquals(refusalOf(failure(500)), "failed");
  assertEquals(refusalOf(new Error("x")), "failed");
});

test("only the lines that apply are listed, in the order of the design", () => {
  assertEquals(changeLines(summary()), []);
  assertEquals(
    changeLines(summary({
      stepsChanged: ["b"],
      stepsAdded: ["a"],
      workflowAgentsChanged: true,
      otherChanges: ["timeout"],
    })).map((line) => line.kind),
    ["adds", "changes", "agents", "other"],
  );
});
