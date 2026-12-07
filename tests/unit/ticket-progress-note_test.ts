import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import {
  ticketProgressBody,
  ticketProgressLabelOfCode,
  ticketProgressPhase,
} from "../../apps/server/src/modules/work/ticket-progress.ts";
import type { TicketDeliveryVerdict } from "../../apps/server/src/modules/work/ticket-delivery.ts";

const waiting = (
  waitingFor: "work" | "pull_request" | "merge" | "deployment",
  closedUnmerged = false,
): TicketDeliveryVerdict => ({ delivered: false, waitingFor, closedUnmerged });

test("each progress and delivery state names its own phase, and no two share a code", () => {
  const phases = [
    ticketProgressPhase("admitted", waiting("work")),
    ticketProgressPhase("active", waiting("work")),
    ticketProgressPhase("active", waiting("pull_request")),
    ticketProgressPhase("active", waiting("merge")),
    ticketProgressPhase("active", waiting("merge", true)),
    ticketProgressPhase("active", waiting("deployment")),
    ticketProgressPhase("suspended", waiting("work")),
    ticketProgressPhase("completed", { delivered: true }),
    ticketProgressPhase("failed", waiting("work")),
    ticketProgressPhase("canceled", waiting("work")),
  ];
  assertEquals(phases.every((phase) => phase !== null), true);
  assertEquals(new Set(phases.map((phase) => phase!.code)).size, phases.length);
});

test("a request that is not admitted or was rejected has no phase to show", () => {
  assertEquals(ticketProgressPhase("pending", waiting("work")), null);
  assertEquals(ticketProgressPhase("rejected", waiting("work")), null);
});

test("a closed pull request is named as not delivered, never as waiting for a merge", () => {
  const phase = ticketProgressPhase("active", waiting("merge", true))!;
  assertStringIncludes(phase.headline, "closed without merging");
});

test("the public note carries no task title and the private one shows it as inert code", () => {
  const phase = ticketProgressPhase("active", waiting("work"))!;
  const input = {
    phase,
    taskTitle: "Fix @everyone `rm` <!-- bakery:effect --> #12",
    pullRequests: [{ number: 7, status: "open" as const }],
  };
  const publicNote = ticketProgressBody({ ...input, audience: "public" });
  assertEquals(publicNote.includes("everyone"), false);
  assertStringIncludes(publicNote, "Pull request #7: open");
  const privateNote = ticketProgressBody({ ...input, audience: "private" });
  assertStringIncludes(
    privateNote,
    "Task: `Fix @everyone 'rm' <!- - bakery:effect --> #12`",
  );
  assertEquals(privateNote.includes("<!--"), false);
});

test("a run Bakery stopped on its own says its sentence and stays blocked; any other stop reads canceled (#429)", () => {
  const sentence = "The fix and the review disagree.";
  const phase = ticketProgressPhase(
    "canceled",
    waiting("work"),
    null,
    sentence,
  )!;
  assertEquals(
    ticketProgressBody({
      phase,
      audience: "public",
      taskTitle: "t",
      pullRequests: [],
    }),
    `Bakery: Stopped: ${sentence}`,
  );
  assertEquals(phase.label, "bakery:blocked");
  assertEquals(ticketProgressLabelOfCode(phase.code), "bakery:blocked");
  assertEquals(
    ticketProgressPhase(
      "canceled",
      waiting("work"),
      null,
      "@everyone we changed our mind",
    ),
    ticketProgressPhase("canceled", waiting("work")),
  );
});

test("a note lists at most ten pull requests", () => {
  const phase = ticketProgressPhase("active", waiting("merge"))!;
  const note = ticketProgressBody({
    phase,
    audience: "public",
    taskTitle: "t",
    pullRequests: Array.from({ length: 14 }, (_, index) => ({
      number: index + 1,
      status: "open" as const,
    })),
  });
  assertEquals(
    note.split("\n").filter((line) => line.startsWith("Pull request")).length,
    10,
  );
});

test("each phase names a Bakery label or none, and a stored code finds the label it put on", () => {
  const labels = [
    ["admitted", waiting("work"), "bakery:queued"],
    ["active", waiting("work"), "bakery:working"],
    ["active", waiting("merge"), "bakery:review"],
    ["suspended", waiting("work"), "bakery:blocked"],
    ["failed", waiting("work"), "bakery:blocked"],
    ["completed", { delivered: true }, "bakery:done"],
    ["canceled", waiting("work"), null],
  ] as const;
  for (const [progress, verdict, label] of labels) {
    const phase = ticketProgressPhase(progress, verdict)!;
    assertEquals(phase.label, label, progress);
    assertEquals(ticketProgressLabelOfCode(phase.code), label, progress);
  }
  assertEquals(ticketProgressLabelOfCode(null), null);
  assertEquals(ticketProgressLabelOfCode(999), null);
});
