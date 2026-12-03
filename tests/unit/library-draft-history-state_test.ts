import { assertEquals } from "@std/assert";
import {
  changesBetween,
  historyEntries,
} from "../../apps/web/src/pages/library/draft-history-state.ts";

const spec = (...steps: Record<string, unknown>[]) => ({ steps });
const research = { id: "research", uses: "rpi.research" };
const implement = { id: "implement", uses: "harness.implement" };
const review = { id: "review", uses: "review.independent" };

Deno.test("a step only one side has is added or removed; a step with other content is changed", () => {
  assertEquals(
    changesBetween(spec(research), spec(research, implement)).map((one) => [
      one.kind,
      one.id,
    ]),
    [["added", "implement"]],
  );
  assertEquals(
    changesBetween(spec(research, implement), spec(research)).map((one) => [
      one.kind,
      one.id,
    ]),
    [["removed", "implement"]],
  );
  assertEquals(
    changesBetween(
      spec(research),
      spec({ ...research, name: "Look around" }),
    ).map((one) => [one.kind, one.id, one.name]),
    [["changed", "research", "Look around"]],
  );
});

Deno.test("moving a step is not a change to the step, and equal drafts have no changes", () => {
  assertEquals(
    changesBetween(spec(research, implement), spec(implement, research)),
    [],
  );
  assertEquals(changesBetween(spec(research), spec(research)), []);
});

Deno.test("steps inside a group count one by one, and the group's own settings are one change", () => {
  const group = (...steps: Record<string, unknown>[]) => ({
    id: "loop",
    steps,
  });
  assertEquals(
    changesBetween(spec(group(research)), spec(group(research, review))).map(
      (one) => [one.kind, one.id],
    ),
    [["added", "review"]],
  );
  assertEquals(
    changesBetween(
      spec({ ...group(research), max: 2 }),
      spec({ ...group(research), max: 3 }),
    ).map((one) => [one.kind, one.id]),
    [["changed", "loop"]],
  );
});

const revision = (
  id: string,
  digest: string,
  steps: Record<string, unknown>[],
  replacedAt: string,
) => ({
  id,
  workflowId: "w",
  draftId: "d",
  draftVersion: 1,
  sourceYaml: "",
  definition: spec(...steps),
  digest,
  starts: [],
  writtenBy: "p",
  originKind: "person" as const,
  originProposalId: null,
  originConversationId: null,
  replacedBy: "p",
  replacedAt,
});

Deno.test("each row compares what it replaced with what replaced it; the newest meets the current draft", () => {
  const entries = historyEntries(
    [
      revision("r2", "d2", [research, implement], "2026-02-02T00:00:00.000Z"),
      revision("r1", "d1", [research], "2026-02-01T00:00:00.000Z"),
    ],
    { definition: spec(research, implement, review), digest: "d3" },
  );
  assertEquals(
    entries.map((one) => [one.id, one.changes.map((change) => change.id)]),
    [["r2", ["review"]], ["r1", ["implement"]]],
  );
  assertEquals(entries.map((one) => one.undone), [null, null]);
});

Deno.test("a row that put back the content from before the change before it is an undo of that change", () => {
  const entries = historyEntries(
    [
      revision("r2", "d2", [research, implement], "2026-02-02T00:00:00.000Z"),
      revision("r1", "d1", [research], "2026-02-01T00:00:00.000Z"),
    ],
    { definition: spec(research), digest: "d1" },
  );
  assertEquals(entries[0]?.undone?.map((one) => [one.kind, one.id]), [[
    "added",
    "implement",
  ]]);
  assertEquals(entries[1]?.undone, null);
});

Deno.test("the newest row takes its origin from the draft that replaced it", () => {
  const entries = historyEntries(
    [revision("r1", "d1", [research], "2026-02-01T00:00:00.000Z")],
    {
      definition: spec(research, implement),
      digest: "d2",
      originKind: "definition_proposal",
      originConversationId: "c9",
    },
  );
  assertEquals(entries[0]?.origin, {
    kind: "definition_proposal",
    conversationId: "c9",
  });
  const person = historyEntries(
    [revision("r1", "d1", [research], "2026-02-01T00:00:00.000Z")],
    {
      definition: spec(research, implement),
      digest: "d2",
      originKind: null,
      originConversationId: null,
    },
  );
  assertEquals(person[0]?.origin, { kind: "person", conversationId: null });
});

Deno.test("a row takes its origin from the content that replaced it: the next newer revision, or the draft for the newest", () => {
  const proposed = {
    ...revision("r2", "d2", [research, implement], "2026-02-02T00:00:00.000Z"),
    originKind: "edit_proposal" as const,
    originConversationId: "c1",
  };
  const entries = historyEntries(
    [proposed, revision("r1", "d1", [research], "2026-02-01T00:00:00.000Z")],
    { definition: spec(research, implement, review), digest: "d3" },
  );
  assertEquals(entries.map((one) => one.origin), [
    { kind: "person", conversationId: null },
    { kind: "edit_proposal", conversationId: "c1" },
  ]);
});

Deno.test("an unnamed team or repeat is labelled by its block word", () => {
  const changes = changesBetween({ steps: [] }, {
    steps: [
      {
        id: "team",
        route: { entry: "a", maxHops: 2, exits: ["done"], seats: [] },
      },
      { id: "again", repeat: { max: 2, steps: [] } },
    ],
  });
  assertEquals(changes.map((change) => [change.id, change.label]), [
    ["team", "library.editor.group.team"],
    ["again", "library.editor.group.repeat"],
  ]);
});

Deno.test("an unnamed group, choice or plan approval is labelled by its block word", () => {
  const changes = changesBetween({ steps: [] }, {
    steps: [
      { id: "group", steps: [research] },
      {
        id: "choice",
        branch: { when: "$input.ready", then: [implement], else: [] },
      },
      {
        id: "gate",
        branch: {
          when: '$input.gates == "plan"',
          then: [{ id: "ask", uses: "human.approval" }],
        },
      },
    ],
  });
  assertEquals(
    changes.filter((change) => change.label !== undefined).map((change) => [
      change.id,
      change.label,
    ]),
    [
      ["group", "library.editor.group.steps"],
      ["choice", "library.editor.group.if"],
      ["gate", "library.workflow.action.humanApproval"],
    ],
  );
});
