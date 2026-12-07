import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withoutHandoverNotes } from "../../apps/server/src/modules/work/run-query.ts";

const step = (
  input: Record<string, unknown>,
  output: Record<string, unknown> | null,
) =>
  ({
    id: "step",
    input,
    output,
  }) as unknown as Parameters<typeof withoutHandoverNotes>[0];

test("a hidden handover note is removed only where a note is stored (#446)", () => {
  const shown = withoutHandoverNotes(step(
    { route: { fromSeat: "writer", fromSummary: "ok" }, verdict: "ok" },
    {
      handoff: { to: "done", summary: "ok" },
      status: "ok",
      checks: ["ok"],
    },
  ));
  assertEquals(shown.input, { route: { fromSeat: "writer" }, verdict: "ok" });
  assertEquals(shown.output, {
    handoff: { to: "done" },
    status: "ok",
    checks: ["ok"],
  });
});

test("a step with no handover note reads as stored (#446)", () => {
  const stored = step({ route: "review", note: "ok" }, null);
  assertEquals(withoutHandoverNotes(stored), stored);
});
