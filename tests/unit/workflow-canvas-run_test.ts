import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type CanvasRunStep,
  runFocusOf,
  runMarksOf,
  runSummaryOf,
} from "../../apps/web/src/pages/library/canvas-run.ts";
import { revealRunStep } from "../../apps/web/src/pages/library/canvas-reveal.ts";
import { editorFitZoom } from "../../apps/web/src/pages/library/canvas-graph.ts";

function step(
  stepKey: string,
  status: string,
  options: Partial<CanvasRunStep> = {},
): CanvasRunStep {
  return {
    id: options.id ?? `${stepKey}-${options.iteration ?? 0}`,
    stepKey,
    iteration: options.iteration ?? 0,
    status,
    error: options.error ?? null,
  };
}

test("each canvas step reads waiting, running, done, failed or skipped", () => {
  const marks = runMarksOf(
    [
      step("draft", "completed"),
      step("review", "needs_human"),
      step("notify", "canceled"),
      step("bill", "failed", { error: { message: "The card was declined." } }),
    ],
    ["draft", "review", "notify", "bill", "archive"],
  );
  assertEquals(Object.fromEntries(marks), {
    draft: { state: "done" },
    review: { state: "running" },
    notify: { state: "skipped" },
    bill: {
      state: "failed",
      reason: { kind: "said", text: "The card was declined." },
    },
    archive: { state: "waiting" },
  });
});

test("a retried step reads its newest attempt", () => {
  const marks = runMarksOf(
    [
      step("build", "failed", { iteration: 0 }),
      step("build", "running", { iteration: 1 }),
    ],
    ["build"],
  );
  assertEquals(marks.get("build"), { state: "running" });
});

test("a live run names the step it is on, or that it is starting", () => {
  assertEquals(
    runSummaryOf({ status: "running" }, [
      step("draft", "completed"),
      step("review", "running"),
    ]),
    { kind: "running", stepKey: "review" },
  );
  assertEquals(runSummaryOf({ status: "queued" }, []), { kind: "starting" });
});

test("a stopped run names the failed step and why in plain words", () => {
  assertEquals(
    runSummaryOf({ status: "failed" }, [
      step("draft", "completed"),
      step("bill", "failed", { error: { detail: "The card was declined." } }),
    ]),
    {
      kind: "stopped",
      stepKey: "bill",
      reason: { kind: "said", text: "The card was declined." },
    },
  );
  assertEquals(
    runSummaryOf({ status: "failed" }, [
      step("bill", "failed", {
        error: { code: "x", failureKind: "skill_cache" },
      }),
    ]),
    {
      kind: "stopped",
      stepKey: "bill",
      reason: { kind: "while", failureKind: "skills" },
    },
  );
  assertEquals(runSummaryOf({ status: "failed" }, []), {
    kind: "stopped",
    stepKey: null,
    reason: { kind: "unknown" },
  });
});

test("a run a stop step ended names that step and its reason", () => {
  assertEquals(
    runSummaryOf(
      {
        status: "canceled",
        workflowStop: { stepId: "gate-0", reason: "No budget left." },
      },
      [step("gate", "completed")],
    ),
    {
      kind: "stopped",
      stepKey: "gate",
      reason: { kind: "said", text: "No budget left." },
    },
  );
  assertEquals(runSummaryOf({ status: "completed" }, []), { kind: "finished" });
});

test("a shown run fits the canvas to its width so cards read at full size", () => {
  const room = { width: 1100, height: 400 };
  const graph = { width: 320, height: 620 };
  assertEquals(editorFitZoom(room, graph, true), 1);
  assertEquals(editorFitZoom(room, graph, false) < 0.7, true);
});

test("a shown run still shrinks a canvas wider than the room, down to half size", () => {
  assertEquals(
    editorFitZoom(
      { width: 480, height: 400 },
      { width: 640, height: 200 },
      true,
    ),
    0.75,
  );
  assertEquals(
    editorFitZoom(
      { width: 100, height: 400 },
      { width: 640, height: 200 },
      true,
    ),
    0.5,
  );
});

test("the canvas scrolls to the running or failed step, not other states", () => {
  assertEquals(runFocusOf({ kind: "running", stepKey: "prepare" }), "prepare");
  assertEquals(
    runFocusOf({
      kind: "stopped",
      stepKey: "send",
      reason: { kind: "unknown" },
    }),
    "send",
  );
  assertEquals(runFocusOf({ kind: "finished" }), null);
  assertEquals(runFocusOf({ kind: "starting" }), null);
  assertEquals(runFocusOf(null), null);
});

test("a run card below the canvas scrolls up until it is fully in view", () => {
  const room = { width: 1000, height: 600, side: 16, end: 72 };
  const view = { x: 100, y: 16, zoom: 1 };
  const card = { x: 0, y: 700, width: 320, height: 120 };
  const shown = revealRunStep(card, view, room);
  assertEquals(shown, { x: 100, y: -292, zoom: 1 });
  assertEquals(shown.y + (card.y + card.height) * shown.zoom, 600 - 72);
});

test("a run card already in view leaves the canvas where it is", () => {
  const room = { width: 1000, height: 600, side: 16, end: 72 };
  const view = { x: 100, y: 16, zoom: 1 };
  const card = { x: 0, y: 200, width: 320, height: 120 };
  assertEquals(revealRunStep(card, view, room) === view, true);
});
