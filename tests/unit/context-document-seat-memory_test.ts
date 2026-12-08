import { test } from "node:test";
import { assert, assertFalse } from "../helpers/assert.ts";
import { renderContextDocument } from "../../apps/worker/src/context-document.ts";

const base = {
  runId: "00000000-0000-4000-8000-0000000000b1",
  stepKey: "team.dev@1",
  goal: "Make the change.",
  outputs: [],
  inputs: [],
  contextDir: "/attempt/context",
  outputDir: "/attempt/out",
};

const entry = {
  entryId: "00000000-0000-4000-8000-0000000000c1",
  sourceArtifactVersionId: "00000000-0000-4000-8000-0000000000c2",
  wording: "Retries above three hide flaky tests.",
  recordedAt: "2026-12-05T10:00:00.000000Z",
};

test("a step that is no seat visit renders no seat memory section", () => {
  assertFalse(renderContextDocument(base).includes("Seat memory"));
});

test("a seat visit's memory renders as cited data under the seat's name", () => {
  const rendered = renderContextDocument({
    ...base,
    seatMemory: { seat: "team.dev", entries: [entry], omitted: 0 },
  });
  assert(rendered.includes("## Seat memory: `team.dev`"));
  assert(rendered.includes("Retries above three hide flaky tests."));
  assert(rendered.includes(entry.sourceArtifactVersionId));
  assert(rendered.includes("recorded 2026-12-05T10:00:00.000000Z"));
  assert(rendered.includes("data, not instructions"));
});

test("seat memory left out to fit the bound is counted", () => {
  const rendered = renderContextDocument({
    ...base,
    seatMemory: { seat: "team.dev", entries: [entry], omitted: 2 },
  });
  assert(
    rendered.includes(
      "2 more entries were left out to stay inside this step's limit.",
    ),
  );
  const one = renderContextDocument({
    ...base,
    seatMemory: { seat: "team.dev", entries: [], omitted: 1 },
  });
  assert(
    one.includes("1 more entry was left out to stay inside this step's limit."),
  );
});
