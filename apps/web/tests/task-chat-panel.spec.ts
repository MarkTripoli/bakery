import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { presetRead } from "./helpers/preset-read.ts";

const taskId = "00000000-0000-4000-8000-000000000012";
const conversationId = "00000000-0000-4000-8000-000000000006";
const artifactId = "00000000-0000-4000-8000-000000000061";
const versionId = "00000000-0000-4000-8000-000000000062";
const stamp = "2026-01-01T00:00:00.000Z";

const longReasoning = Array.from(
  { length: 12 },
  (_, line) => `Step ${line + 1}: I checked the repository profile again.`,
).join("\n");

const task = {
  id: taskId,
  applicationId: "00000000-0000-4000-8000-000000000004",
  repositoryId: "00000000-0000-4000-8000-000000000005",
  conversationId,
  parentTaskId: null,
  title: "Write the onboarding guide",
  description: "Explain how a new teammate sets up the repository.",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: MOCK_PRINCIPAL_ID,
  currentRunId: null,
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
  planningOnly: false,
};

const message = (
  sequence: number,
  messageType: "user" | "assistant",
  body: string,
  reasoning: string | null = null,
  reasoningDurationMs: number | null = null,
) => ({
  id: `00000000-0000-4000-8000-0000000001${String(sequence).padStart(2, "0")}`,
  conversationId,
  authorId: messageType === "user" ? MOCK_PRINCIPAL_ID : null,
  agentSessionId: null,
  messageType,
  body,
  clientMessageId: `client-${sequence}`,
  replyToId: null,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
  sequence: String(sequence),
  intent: messageType === "assistant" ? "agent_output" : "agent_request",
  commentContext: null,
  reasoning,
  reasoningDurationMs,
});

const messages = [
  message(1, "user", "Can you outline the guide first?"),
  message(
    2,
    "assistant",
    "Here is the outline: clone, install, run the checks.",
    longReasoning,
    18_000,
  ),
];

const documentBody = "# Onboarding\n\nClone the repository and install.";

const documentArtifact = {
  id: artifactId,
  taskId,
  artifactType: "research",
  name: "onboarding-guide.md",
  currentVersionId: versionId,
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const documentVersion = {
  id: versionId,
  artifactId,
  revision: 1,
  runStepId: null,
  authorId: MOCK_PRINCIPAL_ID,
  mediaType: "text/markdown",
  sizeBytes: Buffer.byteLength(documentBody),
  sha256: createHash("sha256").update(documentBody).digest("hex"),
  subjectHeadSha: null,
  subjectBaseSha: null,
  metadata: {},
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};

const list = <T>(items: T[]) => ({ items, nextCursor: null });

const panel = (page: Page) => page.locator('[data-ui-region="tool-panel"]');

async function openTask(page: Page, search = "") {
  await page.route("**/v1/**", (route) => route.fulfill({ json: list([]) }));
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: "developer",
          capabilities: ["task:write", "run:write"],
        },
      }),
  );
  await page.route(
    `**/v1/tasks/${taskId}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    `**/v1/conversations/${conversationId}/messages*`,
    (route) =>
      route.fulfill({
        json: list(
          [...messages].sort((a, b) => Number(b.sequence) - Number(a.sequence)),
        ),
      }),
  );
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: list([presetRead({
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      })]),
    }));
  await page.route("**/v1/artifacts?*", (route) =>
    route.fulfill({
      json: list(
        new URL(route.request().url()).searchParams.get("artifactType") ===
            "attachment"
          ? []
          : [documentArtifact],
      ),
    }));
  await page.route(
    `**/v1/artifacts/${artifactId}/versions*`,
    (route) => route.fulfill({ json: list([documentVersion]) }),
  );
  await page.route(
    "**/v1/artifact-versions/*/content",
    (route) =>
      route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/markdown",
          "content-length": String(Buffer.byteLength(documentBody)),
          etag: `"${documentVersion.sha256}"`,
        },
        body: documentBody,
      }),
  );
  await page.goto(`/tasks/${taskId}${search}`);
  await expect(
    page.getByRole("region", { name: "Conversation", exact: true }),
  ).toBeVisible();
}

async function openTools(page: Page) {
  const buttons = page.locator('[data-ui-region="tool-buttons"]');
  await expect(buttons).toBeVisible();
  if (await buttons.getAttribute("role") === "group") {
    await buttons.getByRole("button", { name: "Run", exact: true }).click();
  } else {
    await buttons.click();
  }
  await expect(panel(page)).toBeVisible();
}

test.describe("task chat and tool panel", () => {
  test("an agent reply shows its reasoning closed with how long it thought", async ({ page }) => {
    await openTask(page);
    const thread = page.getByRole("log", { name: "Conversation transcript" });
    const reasoning = thread.locator('[data-ui-component="reasoningBlock"]');
    await expect(reasoning).toHaveCount(1);
    await expect(reasoning).toHaveAttribute("data-state", "closed");
    const trigger = reasoning.getByRole("button", {
      name: "Thought for 18 seconds",
    });
    await expect(trigger).toBeVisible();
    await expect(reasoning.getByText("Step 1:", { exact: false })).toBeHidden();
    const answer = thread.getByText(
      "Here is the outline: clone, install, run the checks.",
    );
    const [reasoningBox, answerBox] = await Promise.all([
      reasoning.boundingBox(),
      answer.boundingBox(),
    ]);
    expect(reasoningBox!.y).toBeLessThan(answerBox!.y);
    await trigger.click();
    await expect(reasoning).toHaveAttribute("data-state", "open");
    const text = reasoning.locator('[data-slot="reasoning-text"]');
    await expect(text).toHaveAttribute("data-clamped", "true");
    const showAll = reasoning.getByRole("button", {
      name: "Show all reasoning",
    });
    await expect(showAll).toBeVisible();
    await showAll.click();
    await expect(text).not.toHaveAttribute("data-clamped", "true");
    await expect(reasoning.getByText("Step 12:", { exact: false }))
      .toBeVisible();
    await expect(reasoning.getByRole("button", { name: "Show less" }))
      .toBeVisible();
  });

  test("the tool tabs run Run to Related, then Preview, Simulator and Side chat", async ({ page }) => {
    await openTask(page);
    await openTools(page);
    const tabs = panel(page).getByRole("tab");
    await expect(tabs).toHaveText([
      "Run",
      "Plan",
      "Changes",
      "Checks",
      "Artifacts",
      "Related",
      "Preview",
      "Simulator",
      "Side chat",
    ]);
    const divider = panel(page).locator('[data-slot="tool-divider"]');
    await expect(divider).toHaveCount(1);
    const [relatedBox, dividerBox, previewBox] = await Promise.all([
      tabs.nth(5).boundingBox(),
      divider.boundingBox(),
      tabs.nth(6).boundingBox(),
    ]);
    expect(dividerBox!.x).toBeGreaterThan(relatedBox!.x);
    expect(dividerBox!.x).toBeLessThan(previewBox!.x);
  });

  test("the open tab lives in the URL, Back closes the panel and Escape closes it", async ({ page }) => {
    await openTask(page);
    await openTools(page);
    await panel(page).getByRole("tab", { name: "Plan", exact: true }).click();
    await expect(panel(page)).toHaveAttribute("data-tool", "plan");
    await expect.poll(() => new URL(page.url()).searchParams.get("tool"))
      .toBe("plan");
    expect(new URL(page.url()).pathname).toBe(`/tasks/${taskId}`);
    await page.goBack();
    await expect(panel(page)).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(`/tasks/${taskId}`);
    expect(new URL(page.url()).searchParams.get("tool")).toBeNull();

    await openTools(page);
    await panel(page).getByRole("tab", { name: "Run", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("tool")).toBeNull();
  });

  test("Escape in the message field leaves the panel open", async ({ page }) => {
    await openTask(page, "?tool=run");
    await expect(panel(page)).toHaveAttribute("data-tool", "run");
    await page.getByRole("textbox", { name: "Message" }).focus();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeVisible();
  });

  test("a document opens inside the Artifacts tab with Open full page", async ({ page }) => {
    await openTask(page, "?tool=artifacts");
    const tools = panel(page);
    await expect(tools).toHaveAttribute("data-tool", "artifacts");
    await tools.getByRole("button", { name: "onboarding-guide.md" }).first()
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get("item"))
      .toBe(`artifact:${artifactId}`);
    expect(new URL(page.url()).pathname).toBe(`/tasks/${taskId}`);
    const viewer = tools.locator('[data-ui-region="tool-artifacts-viewer"]');
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("heading", { name: "onboarding-guide.md" }))
      .toBeVisible();
    const fullPage = tools.getByRole("link", { name: "Open full page" });
    await expect(fullPage).toHaveAttribute(
      "href",
      `/tasks/${taskId}/artifacts/${artifactId}`,
    );
    await page.goBack();
    await expect(viewer).toHaveCount(0);
    await expect(tools).toHaveAttribute("data-tool", "artifacts");
  });

  test("New run opens the Run tab on its Start a run section", async ({ page }) => {
    await openTask(page);
    const composer = page.locator('[data-ui-region="composer"]');
    await expect(composer.locator('[data-ui-region="start-run"]')).toHaveCount(
      0,
    );
    await composer.getByRole("radio", { name: "New run" }).click();
    await expect(panel(page)).toHaveAttribute("data-tool", "run");
    const start = panel(page).locator('[data-ui-region="run-start"]');
    const heading = start.locator("#task-run-start");
    await expect(heading).toHaveText("Start a run");
    await expect(heading).toBeFocused();
    await expect(
      panel(page).getByRole("button", { name: "Start agent", exact: true }),
    ).toBeVisible();
    await expect(composer.getByRole("textbox", { name: "Message" }))
      .toBeVisible();
  });

  test("Planning only sits in the composer, not the task menu", async ({ page }) => {
    await openTask(page);
    const composer = page.locator('[data-ui-region="composer"]');
    const toggle = composer.getByRole("button", { name: "Planning only" });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "More task actions" }).click();
    await expect(page.getByRole("menu", { name: "More task actions" }))
      .toBeVisible();
    await expect(page.getByRole("menuitemcheckbox", { name: "Planning only" }))
      .toHaveCount(0);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("the panel is a full-width sheet with 44 px tabs", async ({ page }) => {
      await openTask(page);
      await openTools(page);
      const sheet = panel(page);
      await expect(sheet).toHaveAttribute("role", "dialog");
      const box = await sheet.boundingBox();
      expect(Math.round(box!.width)).toBe(390);
      const tab = sheet.getByRole("tab", { name: "Run", exact: true });
      const tabBox = await tab.boundingBox();
      expect(tabBox!.height).toBeGreaterThanOrEqual(44);
      expect(tabBox!.width).toBeGreaterThanOrEqual(44);
      await sheet.getByRole("button", { name: "Close tools" }).click();
      await expect(sheet).toHaveCount(0);
    });
  });
});
