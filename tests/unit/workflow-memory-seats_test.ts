import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { routeSeatIds } from "../../packages/contracts/src/workflow-compiler/plan.ts";
import type { WorkflowSemanticDocument } from "../../packages/contracts/src/workflow-compiler/schema.ts";
import { memorySeatsOf } from "../../apps/web/src/pages/library/memory-seats.ts";

const route = (id: string, seats: readonly string[], entry = seats[0]) => ({
  kind: "route",
  id,
  entry,
  seats: seats.map((seat) => ({ step: { kind: "agent", id: seat } })),
});

const nested = {
  steps: [
    route("team", ["writer", "reviewer"]),
    {
      kind: "repeat",
      id: "again",
      seed: { form: "sequence", steps: [route("first", ["lead"])] },
      steps: [route("loop", ["fixer"])],
    },
    {
      kind: "parallel",
      id: "split",
      lanes: [{ id: "left", steps: [route("side", ["scout"])] }],
    },
    {
      kind: "branch",
      id: "gate",
      then: [route("yes", ["judge"])],
      else: [
        { kind: "forEach", id: "each", steps: [route("per", ["maker"])] },
      ],
    },
    { kind: "sequence", id: "tail", steps: [route("last", ["closer"])] },
  ],
};

test("seat memory asks for the same seat keys the compiler records", () => {
  assertEquals(
    new Set(memorySeatsOf(nested).map((seat) => seat.key)),
    routeSeatIds(nested as unknown as WorkflowSemanticDocument),
  );
});

test("seat memory lists the entry seat first under its own name", () => {
  const authored = {
    steps: [{
      id: "team",
      route: {
        entry: "writer",
        seats: [
          { step: { id: "reviewer", uses: "review.independent" } },
          { step: { id: "writer", name: "Writer", uses: "task.brief" } },
        ],
      },
    }],
  };
  assertEquals(memorySeatsOf(authored), [
    { key: "team.writer", name: "Writer", route: "team" },
    { key: "team.reviewer", name: "reviewer", route: "team" },
  ]);
});
