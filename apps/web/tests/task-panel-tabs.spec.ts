import { expect, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

const taskId = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000020";
const stepId = "00000000-0000-4000-8000-000000000021";
const artifactId = "00000000-0000-4000-8000-000000000061";
const versionId = "00000000-0000-4000-8000-000000000062";
const checkUuid = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const stamp = "2026-01-01T00:00:00.000Z";

const task = {
  id: taskId,
  applicationId: "00000000-0000-4000-8000-000000000004",
  repositoryId: "00000000-0000-4000-8000-000000000005",
  conversationId: "00000000-0000-4000-8000-000000000006",
  parentTaskId: null,
  title: "Authoritative task",
  description: "Persisted description",
  taskType: "feature",
  status: "active",
  priority: 50,
  createdBy: "00000000-0000-4000-8000-000000000001",
  currentRunId: runId,
  archivedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
};

const run = {
  id: runId,
  taskId,
  workflowVersionId: "00000000-0000-4000-8000-000000000023",
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
  workspaceBaseSha: null,
  requestedBy: "00000000-0000-4000-8000-000000000001",
  inngestRunId: null,
  environment: "live",
  status: "running",
  budgetLimitUsd: "10.00",
  startedAt: stamp,
  finishedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId,
      periodStart: null,
      periodEnd: null,
      limitUsd: "10",
      reservedUsd: "0",
      settledUsd: "1",
      availableUsd: "9",
      unknownCount: 0,
    },
  },
};

const step = {
  id: stepId,
  runId,
  stepKey: "implement",
  iteration: 1,
  seatMemory: null,
  status: "running",
  input: {},
  output: null,
  error: null,
  startedAt: stamp,
  finishedAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
  handoffManifest: null,
};

const checkArtifact = {
  id: artifactId,
  taskId,
  artifactType: "report",
  name: `check-${checkUuid}.json`,
  currentVersionId: versionId,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const checkVersion = {
  id: versionId,
  artifactId,
  revision: 1,
  runStepId: stepId,
  authorId: "00000000-0000-4000-8000-000000000001",
  mediaType: "application/json",
  sizeBytes: 40,
  sha256: "a".repeat(64),
  subjectHeadSha: null,
  subjectBaseSha: null,
  metadata: {},
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const list = <T>(items: T[]) => ({ items, nextCursor: null });

async function openTask(page: Page, artifacts: unknown[]) {
  await page.route("**/v1/**", (route) => route.fulfill({ json: list([]) }));
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/tasks/${taskId}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: run }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: list([step]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (route) => route.fulfill({ json: { runId, actions: [] } }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: list(artifacts) }),
  );
  await page.route(
    `**/v1/artifacts/${artifactId}/versions*`,
    (route) => route.fulfill({ json: list([checkVersion]) }),
  );
  await page.goto(`/tasks/${taskId}`);
}

async function openPanelTab(page: Page, name: string) {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  if (await panel.count() === 0) {
    const buttons = page.locator('[data-ui-region="tool-buttons"]');
    await expect(buttons).toBeVisible();
    if (await buttons.getAttribute("role") === "group") {
      await buttons.getByRole("button", { name, exact: true }).click();
    } else {
      await buttons.click();
    }
  }
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name, exact: true }).click();
  await expect(panel.getByRole("tab", { name, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return panel;
}

test.describe("task page main column and right panel", () => {
  test("the main column holds no artifact list or changes card", async ({ page }) => {
    await openTask(page, [checkArtifact]);
    await expect(page.locator('[data-ui-region="task-files"]')).toHaveCount(0);
    await expect(page.locator('[data-ui-region="task-changes"]')).toHaveCount(
      0,
    );
    await expect(page.locator('[data-ui-region="task-content"]')).toHaveCount(
      0,
    );
    await still(page, "task-main-column");
  });

  test("the right panel has Changes, Checks, Artifacts and Related tabs", async ({ page }) => {
    await openTask(page, [checkArtifact]);
    const panel = await openPanelTab(page, "Changes");
    for (const name of ["Changes", "Checks", "Artifacts", "Related"]) {
      await expect(panel.getByRole("tab", { name, exact: true })).toBeVisible();
    }
    await still(page, "task-panel-changes", panel);
  });

  test("Checks and Related say what will appear when empty", async ({ page }) => {
    await openTask(page, []);
    const checks = await openPanelTab(page, "Checks");
    await expect(checks.getByText("No checks have run yet")).toBeVisible();
    await still(page, "task-panel-checks", checks);
    const related = await openPanelTab(page, "Related");
    await expect(related.getByText("Nothing related yet")).toBeVisible();
    await still(page, "task-panel-related", related);
  });

  test("a UUID-named artifact has a readable label and still opens and downloads", async ({ page }) => {
    await openTask(page, [checkArtifact]);
    const panel = await openPanelTab(page, "Artifacts");
    const row = panel.locator(`[data-artifact="${artifactId}"]`);
    await expect(row.getByRole("button", { name: "Check", exact: true }))
      .toBeVisible();
    await expect(row.locator('[data-slot="artifact-file-name"]'))
      .toHaveText(`check-${checkUuid}.json`);
    await expect(row.getByRole("button", { name: "Open artifact" }))
      .toBeVisible();
    await expect(row.getByRole("button", { name: "Download" })).toBeEnabled();
    await still(page, "task-panel-artifacts", panel);
    await row.getByRole("button", { name: "Open artifact" }).click();
    await expect(panel.locator('[data-slot="artifact-list"]')).toHaveCount(0);
  });
});
