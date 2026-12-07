import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  runArtifactCard,
  runArtifactsInStepOrder,
} from "../../apps/web/src/pages/task-timeline.ts";

const runId = "00000000-0000-4000-8000-0000000000a0";
const steps = [
  { id: "s-brief", stepKey: "brief" },
  { id: "s-draft", stepKey: "draft" },
  { id: "s-review", stepKey: "review" },
  { id: "s-revise", stepKey: "revise" },
];
const runs = [{ steps, labels: new Map(steps.map((s) => [s.id, s.stepKey])) }];
const names = [
  { stepKey: "brief", label: "Task brief" },
  { stepKey: "draft", label: "Draft 1" },
  { stepKey: "review", label: "Review" },
  { stepKey: "revise", label: "Draft 2 (revised)" },
];
const job = "11111111-2222-4333-8444-555555555555";

const card = (name: string, runStepId: string | null, metadata = {}) =>
  runArtifactCard({ name }, { runStepId, metadata }, runs, names);

test("each run artifact is named by its step, never by a file id (#442)", () => {
  assertEquals(card(`task-brief-${job}-1.json`, "s-brief"), {
    hidden: false,
    name: "Task brief",
    published: false,
  });
  assertEquals(card(`freeform-${job}-1.md`, "s-draft").name, "Draft 1");
  assertEquals(card(`freeform-${job}-2.md`, "s-review").name, "Review");
  assertEquals(
    card(`freeform-${job}-3.md`, "s-revise").name,
    "Draft 2 (revised)",
  );
});

test("the published document keeps its file name and is marked published (#442)", () => {
  assertEquals(
    card("Newsletter.md", "s-revise", { publishedFromVersionId: "v-9" }),
    { hidden: false, name: "Newsletter.md", published: true },
  );
});

test("transcript segments and manifests stay out of the artifact list (#442)", () => {
  assertEquals(
    runArtifactCard(
      { name: `output-transcript/${job}/segment/000001` },
      undefined,
      runs,
      names,
    ).hidden,
    true,
  );
  assertEquals(
    runArtifactCard(
      { name: `output-transcript/${job}/manifest` },
      undefined,
      runs,
      names,
    ).hidden,
    true,
  );
});

test("run artifacts are listed in the order their steps made them (#442)", () => {
  const at = (name: string, createdAt: string) => ({ name, createdAt, runId });
  assertEquals(
    runArtifactsInStepOrder([
      at("Newsletter.md", "2026-12-05T10:05:00Z"),
      at("c", "2026-12-05T10:03:00Z"),
      at("brief", "2026-12-05T10:00:00Z"),
      at(`output-transcript/${job}/manifest`, "2026-12-05T10:02:00Z"),
      at("a", "2026-12-05T10:01:00Z"),
    ]).map((artifact) => artifact.name),
    ["brief", "a", "c", "Newsletter.md"],
  );
});

test("a restarted task lists one Task brief, the newest (#442 L1)", () => {
  const at = (name: string, createdAt: string) => ({ name, createdAt, runId });
  const second = "22222222-2222-4333-8444-555555555555";
  assertEquals(
    runArtifactsInStepOrder([
      at(`task-brief-${job}-1.json`, "2026-12-05T10:00:00Z"),
      at(`freeform-${job}-1.md`, "2026-12-05T10:01:00Z"),
      at(`task-brief-${second}-1.json`, "2026-12-05T11:00:00Z"),
      at(`freeform-${second}-1.md`, "2026-12-05T11:01:00Z"),
    ]).map((artifact) => artifact.name),
    [
      `freeform-${job}-1.md`,
      `task-brief-${second}-1.json`,
      `freeform-${second}-1.md`,
    ],
  );
});
