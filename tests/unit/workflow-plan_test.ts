import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  decidedPlanSignoff,
  planFooterPlace,
  planStepReached,
  workflowPlanDocument,
  workflowPlanPhases,
  workflowPlanStatus,
} from "../../apps/web/src/pages/task-conversation/workflow-plan.ts";

const ARTIFACT = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const NEWER = "33333333-3333-4333-8333-333333333333";

function step(
  stepKey: string,
  status: string,
  output: unknown,
  createdAt = "2026-12-13T09:00:00.000Z",
) {
  return { id: `${stepKey}-${createdAt}`, stepKey, status, output, createdAt };
}

const published = (versionId: string) => ({
  artifacts: [{ artifactId: ARTIFACT, versionId, sha256: "a".repeat(64) }],
});

test("the plan step's published artifact is the run's workflow plan", () => {
  assertEquals(
    workflowPlanDocument([
      step("brief", "completed", published(NEWER)),
      step("plan", "completed", published(VERSION)),
    ]),
    {
      stepId: "plan-2026-12-13T09:00:00.000Z",
      artifactId: ARTIFACT,
      versionId: VERSION,
    },
  );
});

test("an outline step is the plan of a lean run", () => {
  assertEquals(
    workflowPlanDocument([step("outline", "completed", published(VERSION))])
      ?.versionId,
    VERSION,
  );
});

test("the newest completed plan visit wins", () => {
  assertEquals(
    workflowPlanDocument([
      step("plan", "completed", published(VERSION)),
      step("plan", "completed", published(NEWER), "2026-12-13T10:00:00.000Z"),
      step("plan", "running", null, "2026-12-13T11:00:00.000Z"),
    ])?.versionId,
    NEWER,
  );
});

test("no plan until the plan step has published one", () => {
  assertEquals(workflowPlanDocument([step("plan", "running", null)]), null);
  assertEquals(planStepReached([step("plan", "running", null)]), true);
  assertEquals(planStepReached([step("brief", "completed", null)]), false);
});

test("phases carry their title and first line", () => {
  const text = [
    "# Plan",
    "",
    "## Phase 1: Read the config",
    "",
    "- Load the file once.",
    "",
    "## Phase 2: Write the docs",
    "## Phase 3: Ship",
    "Open the pull request.",
  ].join("\n");
  assertEquals(workflowPlanPhases(text), [
    { id: "1", title: "Read the config", detail: "Load the file once." },
    { id: "2", title: "Write the docs" },
    { id: "3", title: "Ship", detail: "Open the pull request." },
  ]);
});

test("the status follows the wait and the decision", () => {
  assertEquals(workflowPlanStatus(true, null), "proposed");
  assertEquals(workflowPlanStatus(false, "approve"), "approved");
  assertEquals(
    workflowPlanStatus(false, "request_changes"),
    "changes_requested",
  );
  assertEquals(workflowPlanStatus(false, "reject"), "rejected");
  assertEquals(workflowPlanStatus(false, null), null);
});

test("the chat plan's decision footer has one place, and none without a chat revision", () => {
  assertEquals(planFooterPlace(false, false), "plan-card");
  assertEquals(planFooterPlace(false, true), "plan-card");
  assertEquals(planFooterPlace(true, true), "chat-plan");
  assertEquals(planFooterPlace(true, false), "none");
});

test("an approve decision reads as approved before the run moves on", () => {
  assertEquals(decidedPlanSignoff("needed", false, "approve"), "approved");
  assertEquals(decidedPlanSignoff("needed", true, "approve"), "needed");
  assertEquals(decidedPlanSignoff("needed", false, "reject"), "needed");
  assertEquals(decidedPlanSignoff("needed", false, null), "needed");
  assertEquals(decidedPlanSignoff("approved", false, null), "approved");
  assertEquals(decidedPlanSignoff(undefined, false, "approve"), undefined);
});
