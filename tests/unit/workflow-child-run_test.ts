import { assertEquals } from "@std/assert";
import {
  childEnded,
  childSpendLine,
  childStepTitle,
  childStopped,
  childStoppedLine,
  childToneOf,
  firstSentence,
} from "../../apps/web/src/pages/child-run.ts";

const t =
  ((key: string, values?: Record<string, unknown>) =>
    `${key}${values === undefined ? "" : JSON.stringify(values)}`) as never;

Deno.test("a stop reason is cut to its first sentence", () => {
  assertEquals(
    firstSentence("Out of money. Add more and retry."),
    "Out of money.",
  );
  assertEquals(firstSentence("No full stop here"), "No full stop here");
  assertEquals(
    firstSentence("Version 1.2 failed to start. Retry."),
    "Version 1.2 failed to start.",
  );
  assertEquals(firstSentence("  spaced \n out.  "), "spaced out.");
});

Deno.test("a stopped child says why, or just that it stopped", () => {
  assertEquals(
    childStoppedLine(t, "Triage", "Ran out of time. More text."),
    'tasks.run.child.stopped{"workflow":"Triage","reason":"Ran out of time."}',
  );
  assertEquals(
    childStoppedLine(t, "Triage", null),
    'tasks.run.child.stoppedPlain{"workflow":"Triage"}',
  );
});

Deno.test("spend shows once the child has spent something", () => {
  assertEquals(childSpendLine(t, { spentUsd: "0.00" }), undefined);
  assertEquals(
    childSpendLine(t, { spentUsd: "1.50" })?.startsWith(
      "tasks.run.child.spent",
    ),
    true,
  );
});

Deno.test("the step names the seat, workflow and version", () => {
  assertEquals(
    childStepTitle(t, "Helper", { workflowName: "Triage", versionNumber: 3 }),
    'tasks.run.child.step{"seat":"Helper","workflow":"Triage","version":3}',
  );
});

Deno.test("only a failed or canceled child counts as stopped", () => {
  assertEquals(childStopped({ status: "failed" }), true);
  assertEquals(childStopped({ status: "canceled" }), true);
  assertEquals(childStopped({ status: "completed" }), false);
  assertEquals(childStopped({ status: "running" }), false);
  assertEquals(childEnded({ status: "canceling" }), true);
  assertEquals(childEnded({ status: "waiting_input" }), false);
  assertEquals(childToneOf({ status: "completed" }), "success");
});
