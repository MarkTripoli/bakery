import { expect, type Page, test } from "@playwright/test";
import { uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { lastCard, savedInput, stepEditor } from "./helpers/step-editor.ts";
import { still, wideWindow } from "./helpers/stills.ts";
import { openStepSheet } from "./helpers/workflow-step-sheet.ts";

registerPageHealth(test);

const SLACK = uuid(7100);
const CHANNEL = uuid(7101);
const STAMP = "2026-12-01T10:00:00.000Z";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function slackWorkspace(page: Page) {
  await page.route(
    (url) => url.pathname === "/v1/integration-connections",
    (route) =>
      route.fulfill(json({
        items: [{
          id: SLACK,
          provider: "slack",
          label: "Acme",
          externalAccountId: "T0001",
          installationSettingsUrl: null,
          config: {},
          secretId: null,
          health: "healthy",
          grantedScopeNames: null,
          removedBy: null,
          grantedScopes: {},
          createdBy: uuid(1),
          status: "enabled",
          lastCheckedAt: STAMP,
          createdAt: STAMP,
          updatedAt: STAMP,
          version: 1,
        }],
        nextCursor: null,
      })),
  );
  await page.route(
    (url) => url.pathname === `/v1/integration-connections/${SLACK}/resources`,
    (route) =>
      route.fulfill(json({
        items: [{
          id: CHANNEL,
          organizationId: uuid(1),
          connectionId: SLACK,
          installationId: uuid(7102),
          externalId: "C024BE91L",
          kind: "channel",
          displayName: "releases",
          safeUrl: null,
          selected: true,
          available: true,
          enabled: true,
          capabilitySnapshot: {},
          defaultBranch: null,
          latestCheckState: null,
          latestCheckConclusion: null,
          latestCheckAt: null,
          lastDiscoveryGeneration: 1,
          archivedAt: null,
          createdAt: STAMP,
          updatedAt: STAMP,
          version: 1,
        }],
        nextCursor: null,
      })),
  );
}

async function addStep(page: Page, uses: string) {
  await page.getByRole("button", { name: /Add a step after/ }).last().click();
  const picker = page.getByTestId("step-picker");
  await expect(picker.locator("[data-picker-group='actions']")).toBeVisible();
  await picker.locator(`[data-pick-step='${uses}']`).click();
  await openStepSheet(page);
}

test.describe("workflow editor: new action steps", () => {
  test("the picker groups steps and searches the new actions", async ({ page }) => {
    await wideWindow(page);
    await stepEditor(page);
    await page.getByRole("button", { name: /Add a step after/ }).last().click();
    const picker = page.getByTestId("step-picker");
    for (const chip of ["agents", "actions", "people", "logic"]) {
      await expect(picker.locator(`[data-picker-chip='${chip}']`))
        .toBeVisible();
    }
    await picker.getByRole("searchbox").fill("web address");
    await expect(picker.locator("[data-pick-step]")).toHaveCount(1);
    await expect(picker.locator("[data-pick-step='http.request']"))
      .toContainText("Call a web address");
    await still(page, "action-picker-search");
  });

  test("a web address step says what is missing, then saves its settings", async ({ page }) => {
    await wideWindow(page);
    const server = await stepEditor(page);
    await addStep(page, "http.request");
    await expect(lastCard(page)).toContainText("Not set up yet");
    await expect(
      page.getByText("The HTTP request step is missing the address.").first(),
    )
      .toBeVisible();
    await page.getByRole("combobox", { name: "Method" }).selectOption("POST");
    await page.getByRole("textbox", { name: "Address" })
      .fill("http://api.example.com/items");
    await expect(page.getByText(/must start with https:\/\//).first())
      .toBeVisible();
    await page.getByRole("textbox", { name: "Address" })
      .fill("https://api.example.com/items");
    await page.getByRole("textbox", { name: "Body" }).fill('{"ok":true}');
    await expect(lastCard(page)).toContainText(
      "Sends a POST request to api.example.com and keeps the answer.",
    );
    await expect.poll(() => savedInput(server.saves.at(-1), "http.request"))
      .toEqual({
        method: "POST",
        url: "https://api.example.com/items",
        body: '{"ok":true}',
      });
    await still(page, "action-http-filled");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(lastCard(page)).not.toContainText('{"ok":true}');
  });

  test("a message step picks a Slack channel by name", async ({ page }) => {
    await wideWindow(page);
    const server = await stepEditor(page);
    await slackWorkspace(page);
    await addStep(page, "message.send");
    await page.getByRole("combobox", { name: "Channel" })
      .selectOption({ label: "#releases in Acme" });
    await page.getByRole("textbox", { name: "Message" }).fill("Build is ready");
    await expect(lastCard(page)).toContainText(
      'Posts "Build is ready" in C024BE91L.',
    );
    await expect.poll(() => savedInput(server.saves.at(-1), "message.send"))
      .toEqual({
        connectionId: SLACK,
        resourceId: CHANNEL,
        channel: "C024BE91L",
        text: "Build is ready",
      });
    await still(page, "action-message-filled");
  });

  test("a message step with no Slack workspace says where to connect one", async ({ page }) => {
    await wideWindow(page);
    await stepEditor(page);
    await page.route(
      (url) => url.pathname === "/v1/integration-connections",
      (route) => route.fulfill(json({ items: [], nextCursor: null })),
    );
    await addStep(page, "message.send");
    await expect(page.getByText(/No Slack workspace is connected yet/))
      .toBeVisible();
    await expect(page.getByRole("link", { name: "Open integrations" }))
      .toBeVisible();
    await still(page, "action-message-no-workspace");
  });
});
