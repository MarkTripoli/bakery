import { expect, type Page, test } from "@playwright/test";
import {
  PATH,
  stubArtifactPage,
  version,
} from "./helpers/artifact-page-fixture.ts";
import { definition, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { type Step, stepEditor } from "./helpers/step-editor.ts";
import { still } from "./helpers/stills.ts";
import { closeStepSheet, selectStep } from "./helpers/workflow-step-sheet.ts";

registerPageHealth(test);

const TASK = "agent.freeform";
const CLAUDE_VERSION = uuid(4001);
const CODEX_VERSION = uuid(4002);
const CLAUDE_AGENT = definition(3001, "Designer", {
  activeVersionId: CLAUDE_VERSION,
});
const CODEX_AGENT = definition(3002, "Reviewer", {
  activeVersionId: CODEX_VERSION,
});
const AGENTS = {
  agents: [CLAUDE_AGENT, CODEX_AGENT],
  agentVersions: [{
    id: CLAUDE_VERSION,
    agentId: CLAUDE_AGENT.id,
    revision: 1,
    config: { harness: "claude_code" },
  }, {
    id: CODEX_VERSION,
    agentId: CODEX_AGENT.id,
    revision: 1,
    config: { harness: "codex" },
  }],
};
const DESIGN_TOOLS = ["Read", "Write", "Edit", "RenderMock"];
const FILE_TOOLS = [
  "Create files in its out folder",
  "Change files in its out folder",
  "Render HTML mocks to pictures",
];

const designStep = (
  agentVersionId: string,
  allowedTools: readonly string[],
): Step => ({
  id: "design",
  uses: TASK,
  agentVersionId,
  with: {
    prompt: "Design the settings page.",
    maxTurns: 20,
    timeout: "PT30M",
    maxCostUsd: 5,
    allowedTools: [...allowedTools],
  },
});

async function openTools(page: Page) {
  const read = page.getByRole("checkbox", { name: "Read files" });
  if (!await read.isVisible()) {
    await page.getByText("Advanced", { exact: true }).click();
  }
  await expect(read).toBeVisible();
}

const claudeOnly = (page: Page) => page.getByTestId("task-tools-claude-only");

test.describe("design step: files and mocks", () => {
  test("a Claude step lists the file and render tools with no warning", async ({ page }) => {
    await stepEditor(page, {
      steps: [designStep(CLAUDE_VERSION, DESIGN_TOOLS)],
      agents: AGENTS,
    });
    await selectStep(page, "design");
    await openTools(page);
    for (const name of FILE_TOOLS) {
      await expect(page.getByRole("checkbox", { name })).toBeChecked();
    }
    await expect(
      page.getByText(
        "It can write files only in its out folder, and each one is saved with the run. It cannot run commands.",
      ),
    ).toBeVisible();
    await expect(claudeOnly(page)).toHaveCount(0);
    await still(page, "design-step-files-claude");
  });

  test("a step on another harness hides the file and render tools until a saved step lists them", async ({ page }) => {
    await stepEditor(page, {
      steps: [designStep(CODEX_VERSION, ["Read"])],
      agents: AGENTS,
    });
    await selectStep(page, "design");
    await openTools(page);
    await expect(page.getByRole("checkbox", { name: "Search the web" }))
      .toBeVisible();
    for (const name of FILE_TOOLS) {
      await expect(page.getByRole("checkbox", { name })).toHaveCount(0);
    }
    await expect(claudeOnly(page)).toHaveCount(0);
  });

  test("a saved step that lists the file and render tools on another harness is warned and cannot be published", async ({ page }) => {
    await stepEditor(page, {
      steps: [designStep(CODEX_VERSION, DESIGN_TOOLS)],
      agents: AGENTS,
    });
    await selectStep(page, "design");
    await openTools(page);
    for (const name of FILE_TOOLS) {
      await expect(page.getByRole("checkbox", { name })).toBeChecked();
    }
    await expect(claudeOnly(page)).toBeVisible();
    await expect(claudeOnly(page)).toContainText(
      "Only Claude Code can use these, and this step's agent runs on another harness",
    );
    await expect(claudeOnly(page)).toContainText(
      "Create files in its out folder",
    );
    await expect(claudeOnly(page)).toContainText(
      "Render HTML mocks to pictures",
    );
    await still(page, "design-step-files-claude-only");
    await closeStepSheet(page);
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(
      page.getByText(/This step asks for tools only Claude Code offers/)
        .first(),
    ).toBeVisible();
  });

  test("an HTML design artifact opens as a rendered mock in a closed frame", async ({ page }) => {
    const mock = [
      "<!doctype html><html><head><title>Settings</title>",
      "<style>body{font:16px system-ui;margin:24px}",
      "@media (prefers-color-scheme: dark){body{background:#111;color:#eee}}",
      "</style></head><body><h1>Settings</h1>",
      "<p>Choose how Bakery tells you about finished runs.</p>",
      "</body></html>",
    ].join("");
    await stubArtifactPage(page, {
      current: version(mock, "text/html"),
      content: mock,
    });
    await page.goto(PATH);
    const frame = page.locator("iframe[data-slot='artifact-mock']");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("sandbox", "");
    await expect(frame).toHaveAttribute("srcdoc", /<h1>Settings<\/h1>/);
    await expect(frame).toHaveAttribute("title", /\S/);
    await still(page, "design-mock-preview");
  });
});
