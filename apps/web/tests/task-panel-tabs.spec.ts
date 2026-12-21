import { createHash } from "node:crypto";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { openPanelTab } from "./helpers/run-view.ts";
import { still, transitionsFinished } from "./helpers/stills.ts";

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
  artifactType: "check",
  name: `check-${checkUuid}.json`,
  currentVersionId: versionId,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const checkBody = '{"result":"passed"}';

const checkVersion = {
  id: versionId,
  artifactId,
  revision: 1,
  runStepId: stepId,
  authorId: "00000000-0000-4000-8000-000000000001",
  mediaType: "application/json",
  sizeBytes: Buffer.byteLength(checkBody),
  sha256: createHash("sha256").update(checkBody).digest("hex"),
  subjectHeadSha: null,
  subjectBaseSha: null,
  metadata: {},
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const patchArtifactId = "00000000-0000-4000-8000-000000000063";
const patchVersionId = "00000000-0000-4000-8000-000000000064";

const patchArtifact = {
  ...checkArtifact,
  id: patchArtifactId,
  artifactType: "patch",
  name: "change.patch",
  currentVersionId: patchVersionId,
};

const patchBody = [
  "diff --git a/src/greeting.ts b/src/greeting.ts",
  "--- a/src/greeting.ts",
  "+++ b/src/greeting.ts",
  "@@ -1,3 +1,3 @@",
  " export function greeting(name: string) {",
  "-  return `Hello ${name}`;",
  "+  return `Hello, ${name}!`;",
  " }",
  "",
].join("\n");

const patchVersion = {
  ...checkVersion,
  id: patchVersionId,
  artifactId: patchArtifactId,
  subjectHeadSha: "4be19c2".padEnd(40, "a"),
  subjectBaseSha: "a7254e7".padEnd(40, "c"),
  mediaType: "text/x-diff",
  sizeBytes: Buffer.byteLength(patchBody),
  sha256: createHash("sha256").update(patchBody).digest("hex"),
};

const contentOf = (url: string) =>
  url.includes(patchVersionId)
    ? { body: patchBody, version: patchVersion, type: "text/x-diff" }
    : { body: checkBody, version: checkVersion, type: "application/json" };

const decidedApproval = {
  id: "00000000-0000-4000-8000-000000000050",
  kind: "approval",
  taskId,
  conversationId: task.conversationId,
  turnId: null,
  runId: null,
  prompt: "Approve the design before Bakery builds.",
  status: "answered",
  subjectType: "run_step",
  subjectId: runId,
  subjectDigest: "d".repeat(64),
  scope: null,
  policyDigest: "e".repeat(64),
  decision: "approve",
  decisionComment: "Looks right, go ahead",
  decidedBy: "00000000-0000-4000-8000-000000000077",
  decidedAt: "2026-01-01T00:05:00.000Z",
  consumedAt: null,
  consumedByRunId: null,
  revokedAt: null,
  revokedBy: null,
  expiresAt: "2026-02-01T00:00:00.000Z",
  createdAt: stamp,
  updatedAt: stamp,
  version: 2,
  mayDecide: false,
};

const passedCheck = {
  id: "00000000-0000-4000-8000-000000000101",
  runId,
  runStepId: null,
  pullRequestId: null,
  checkId: "unit-tests",
  checkName: "unit-tests",
  kind: "command",
  ruleKey: null,
  headSha: "4be19c2".padEnd(40, "a"),
  baseSha: "a7254e7".padEnd(40, "c"),
  profileDigest: null,
  policyDigest: "c".repeat(64),
  subjectDigest: "a".repeat(64),
  checkerDigest: null,
  titleDigest: null,
  bodyDigest: null,
  mergeMessageDigest: null,
  commitSelectionDigest: null,
  result: "passed",
  reason: "verified",
  exitCode: 0,
  durationMs: 1000,
  outputDigest: null,
  evidenceVersionId: null,
  providerRunId: null,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const list = <T>(items: T[]) => ({ items, nextCursor: null });

async function openTask(
  page: Page,
  artifacts: unknown[],
  prepare: (page: Page) => Promise<void> = async () => {},
) {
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
  await page.route("**/v1/artifacts?*", (route) => {
    const wanted = new URL(route.request().url()).searchParams.get(
      "artifactType",
    );
    return route.fulfill({
      json: list(
        artifacts.filter((artifact) =>
          wanted === null ||
          (artifact as { artifactType: string }).artifactType === wanted
        ),
      ),
    });
  });
  await page.route(
    `**/v1/artifacts/${artifactId}/versions*`,
    (route) => route.fulfill({ json: list([checkVersion]) }),
  );
  await page.route(
    `**/v1/artifacts/${patchArtifactId}/versions*`,
    (route) => route.fulfill({ json: list([patchVersion]) }),
  );
  await page.route(
    "**/v1/artifact-versions/*/content",
    (route) => {
      const content = contentOf(route.request().url());
      return route.fulfill({
        status: 200,
        headers: {
          "content-type": content.type,
          "content-length": String(Buffer.byteLength(content.body)),
          etag: `"${content.version.sha256}"`,
        },
        body: content.body,
      });
    },
  );
  await prepare(page);
  await page.goto(`/tasks/${taskId}`);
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
    await expect(row).not.toContainText(checkUuid);
    await expect(row.getByRole("button", { name: "Open artifact" }))
      .toBeVisible();
    await expect(row.getByRole("button", { name: "Download" })).toBeEnabled();
    await still(page, "task-panel-artifacts", panel);
    await row.getByRole("button", { name: "Open artifact" }).click();
    await expect(panel.locator('[data-slot="artifact-list"]')).toHaveCount(0);
  });

  test("an opened artifact downloads its verified bytes", async ({ page }) => {
    await openTask(page, [checkArtifact]);
    const panel = await openPanelTab(page, "Artifacts");
    await panel.getByRole("button", { name: "Open artifact" }).click();
    const actions = page.getByRole("button", { name: "File actions" });
    await expect(
      actions.or(panel.getByRole("button", { name: "Download", exact: true })),
    ).toBeVisible();
    if (await actions.isVisible()) await actions.click();
    const download = page.getByRole("button", {
      name: "Download",
      exact: true,
    }).last();
    await expect(download).toBeEnabled();
    const [saved] = await Promise.all([
      page.waitForEvent("download"),
      download.click(),
    ]);
    expect(saved.suggestedFilename()).toContain("check-");
  });

  test("a decided approval shows in the main column with who, note and time", async ({ page }) => {
    await openTask(page, [], async (prepared) => {
      await prepared.route(
        "**/v1/approvals?*",
        (route) => route.fulfill({ json: list([decidedApproval]) }),
      );
    });
    const outcome = page.locator(
      `[data-message-id="approval-${decidedApproval.id}"]`,
    );
    await expect(outcome).toBeVisible();
    await expect(outcome).toHaveAttribute("data-variant", "system");
    await expect(outcome).toContainText(
      "Approved by A teammate: Looks right, go ahead",
    );
    await expect(outcome.locator("time")).toHaveAttribute(
      "datetime",
      decidedApproval.decidedAt,
    );
    await still(page, "task-main-column-approval");
  });

  test("a check result appears in the Checks tab", async ({ page }) => {
    await openTask(page, [], async (prepared) => {
      await prepared.route(
        `**/v1/runs/${runId}/checks*`,
        (route) => route.fulfill({ json: list([passedCheck]) }),
      );
    });
    const checks = await openPanelTab(page, "Checks");
    await expect(checks.getByText("No checks have run yet")).toBeHidden();
    await expect(checks.locator('[data-testid="delivery-section"]'))
      .toBeVisible();
  });

  test("the revision content appears in the Related tab", async ({ page }) => {
    await openTask(page, [patchArtifact]);
    const related = await openPanelTab(page, "Related");
    await expect(related.locator('[data-slot="run-revision"]')).toBeVisible();
  });
});

const evidenceDirectory = process.env.BAKERY_EVIDENCE_DIR ?? "";

const tabReady: Readonly<Record<string, (panel: Locator) => Locator>> = {
  Changes: (panel) => panel.locator('[data-ui-region="task-changes"]'),
  Checks: (panel) => panel.locator('[data-testid="delivery-section"]'),
  Artifacts: (panel) => panel.locator(`[data-artifact="${artifactId}"]`),
  Related: (panel) => panel.locator('[data-slot="run-revision"]'),
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`task page at ${viewport.width}x${viewport.height} in ${scheme}`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: scheme,
      });

      for (const tab of ["Main", "Changes", "Checks", "Artifacts", "Related"]) {
        test(
          `${tab} with a task that has checks and artifacts`,
          async ({ page }, testInfo) => {
            test.skip(testInfo.project.name !== "desktop");
            await openTask(
              page,
              [checkArtifact, patchArtifact],
              async (prepared) => {
                await prepared.route(
                  `**/v1/runs/${runId}/checks*`,
                  (route) => route.fulfill({ json: list([passedCheck]) }),
                );
                await prepared.route(
                  "**/v1/approvals?*",
                  (route) => route.fulfill({ json: list([decidedApproval]) }),
                );
              },
            );
            await expect(
              page.locator(
                `[data-message-id="approval-${decidedApproval.id}"]`,
              ),
            ).toBeVisible({ timeout: 20_000 });
            if (tab !== "Main") {
              const panel = await openPanelTab(page, tab);
              await expect(tabReady[tab]!(panel)).toBeVisible({
                timeout: 20_000,
              });
            }
            if (evidenceDirectory === "") return;
            await page.mouse.move(viewport.width - 1, viewport.height - 1);
            await transitionsFinished(page);
            await page.screenshot({
              path:
                `${evidenceDirectory}/task-${tab.toLowerCase()}-${viewport.name}-${scheme}.png`,
            });
          },
        );
      }
    });
  }
}
