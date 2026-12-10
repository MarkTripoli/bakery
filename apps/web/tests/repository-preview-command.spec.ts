import { expect, type Page, test } from "@playwright/test";
import {
  type Options,
  type Profile,
  REPOSITORY_ID,
  repositoryFixture,
} from "./helpers/repository-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

const SETTINGS: Profile[] = [{ revision: 1, branches: ["main"] }];
const WORLD: Options = { profiles: SETTINGS, active: 1 };

async function open(page: Page, options: Options = {}) {
  const fixture = await repositoryFixture(page, { ...WORLD, ...options });
  await page.goto(`/projects/repositories/${REPOSITORY_ID}`);
  await expect(page.getByTestId("setup-settings")).toBeVisible({
    timeout: 20_000,
  });
  return fixture;
}
const card = (page: Page) => page.getByTestId("repository-preview-command");
const sheet = (page: Page) =>
  page.getByRole("dialog", { name: "Preview command" });
const change = (page: Page) =>
  card(page).getByRole("button", { name: "Change", exact: true });

test.describe("the Preview card on a repository", () => {
  test("shows the default command from package.json and that the port is found automatically", async ({ page }) => {
    await open(page);
    const row = card(page).getByTestId("preview-command-row");
    await expect(row).toContainText("pnpm dev");
    await expect(row).toContainText("Default");
    await expect(row).toContainText("from package.json");
    await expect(card(page).getByTestId("preview-command-port")).toHaveText(
      "Port: found automatically",
    );
    await expect(change(page)).toBeEnabled();
    await expect(page.getByTestId("repository-names")).toBeVisible();
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-default");
  });

  test("shows a custom command with who set it and the fixed port", async ({ page }) => {
    await open(page, { previewCommand: "custom" });
    const row = card(page).getByTestId("preview-command-row");
    await expect(row).toContainText("pnpm --filter web dev");
    await expect(row).toContainText("Set by Ada Lovelace · 1 Jan");
    await expect(card(page).getByTestId("preview-command-port")).toHaveText(
      "Port: 5173",
    );
    await expect(
      card(page).getByRole("button", { name: "Use the default (pnpm dev)" }),
    ).toBeVisible();
    await expect(change(page)).toBeVisible();
    const rowBox = (await card(page).getByTestId("preview-command-row")
      .boundingBox())!;
    const changeBox = (await change(page).boundingBox())!;
    const defaultBox = (await card(page).getByRole("button", {
      name: "Use the default (pnpm dev)",
    }).boundingBox())!;
    if (test.info().project.name === "mobile") {
      expect(changeBox.y).toBeGreaterThan(rowBox.y + rowBox.height - 1);
      expect(defaultBox.y).toBeGreaterThan(changeBox.y + changeBox.height - 1);
      expect(changeBox.width).toBeGreaterThan(rowBox.width * 0.9);
      expect(defaultBox.width).toBeGreaterThan(rowBox.width * 0.9);
    } else {
      expect(defaultBox.x).toBeGreaterThan(changeBox.x);
    }
    await shot(page, "preview-card-custom");
  });

  test("with no dev script it asks for the command", async ({ page }) => {
    await open(page, { previewCommand: "none" });
    await expect(card(page).getByTestId("preview-command-none"))
      .toContainText("No preview command yet.");
    await expect(
      card(page).getByRole("button", { name: "Set the command" }),
    ).toBeVisible();
    await shot(page, "preview-card-none");
  });

  test("before the files were read it says nothing is known yet and asks for the command", async ({ page }) => {
    await open(page, { previewCommand: "unseen" });
    await expect(card(page).getByTestId("preview-command-none")).toHaveText(
      "No preview command yet. Bakery hasn't read this repository's package.json yet, so set the command Bakery should run.",
    );
    await expect(card(page).getByTestId("preview-command-unreadable"))
      .toHaveCount(0);
    await expect(
      card(page).getByRole("button", { name: "Set the command" }),
    ).toBeVisible();
    await shot(page, "preview-card-unseen");
  });

  test("while the command loads the card shows one skeleton row", async ({ page }) => {
    await repositoryFixture(page, WORLD);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/v1/repositories/${REPOSITORY_ID}/preview-command`,
      async (route) => {
        await held;
        await route.fallback();
      },
    );
    await page.goto(`/projects/repositories/${REPOSITORY_ID}`);
    await expect(card(page).getByTestId("preview-command-loading"))
      .toBeVisible({ timeout: 20_000 });
    await expect(card(page).locator("[data-ui-component=skeleton]"))
      .toHaveCount(1);
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-loading");
    release();
    await expect(card(page).getByTestId("preview-command-row")).toContainText(
      "pnpm dev",
    );
  });

  test("when package.json could not be read it says so and still allows a command", async ({ page }) => {
    await open(page, { previewCommand: "unreadable" });
    await expect(card(page).getByTestId("preview-command-none")).toHaveText(
      "No preview command yet.",
    );
    await expect(card(page).getByTestId("preview-command-unreadable"))
      .toContainText("could not read package.json");
    await expect(
      card(page).getByRole("button", { name: "Set the command" }),
    ).toBeVisible();
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-unreadable");
  });

  test("a failed read offers Try again", async ({ page }) => {
    await open(page, { previewCommand: "error" });
    await expect(card(page).getByRole("alert")).toContainText(
      "The preview command could not be loaded.",
    );
    await expect(change(page)).toHaveCount(0);
    await shot(page, "preview-card-error");
  });

  test("offline it says so instead of a load error", async ({ page }) => {
    await open(page, { previewCommand: "offline" });
    await expect(card(page).getByTestId("offline-read")).toBeVisible();
    await expect(card(page).getByRole("alert")).toHaveCount(0);
  });

  test("a developer reads the command and is told only administrators change it", async ({ page }) => {
    await open(page, { role: "developer" });
    await expect(card(page).getByTestId("preview-command-row")).toContainText(
      "pnpm dev",
    );
    await expect(change(page)).toHaveCount(0);
    await expect(card(page).getByTestId("preview-command-note")).toContainText(
      "Only organization administrators can change the preview command.",
    );
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-non-admin");
  });

  test("an archived repository shows the command with no way to change it", async ({ page }) => {
    await open(page, { archived: true });
    await expect(change(page)).toHaveCount(0);
    await expect(card(page).getByTestId("preview-command-note")).toContainText(
      "This repository is archived, so its preview command can't be changed.",
    );
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-archived");
  });
});

test.describe("changing the preview command", () => {
  test("saves a custom command and a port with the stored version and one idempotency key", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await expect(sheet(page)).toBeVisible();
    const command = sheet(page).getByLabel("Command");
    await expect(command).toHaveValue("pnpm dev");
    await command.fill("pnpm --filter web dev");
    await sheet(page).locator("summary", { hasText: "Port" }).click();
    await sheet(page).getByLabel("Port").fill("5173");
    const save =
      (await sheet(page).getByRole("button", { name: "Save", exact: true })
        .boundingBox())!;
    const cancel =
      (await sheet(page).getByRole("button", { name: "Cancel", exact: true })
        .boundingBox())!;
    if (test.info().project.name === "mobile") {
      expect(Math.abs(save.width - cancel.width)).toBeLessThan(2);
      expect(cancel.y).toBeGreaterThan(save.y + save.height - 1);
    } else {
      expect(save.width).toBeLessThan(cancel.width * 2);
      expect(cancel.x).toBeGreaterThan(save.x);
    }
    await expect(command).toHaveCSS("font-family", /mono|Mono|monospace/i);
    await shot(page, "preview-sheet-filled", [], { windowOnly: true });
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.previewWrites).toHaveLength(1);
    expect(seen.previewWrites[0]!.command).toBe("pnpm --filter web dev");
    expect(seen.previewWrites[0]!.port).toBe(5173);
    expect(seen.previewWrites[0]!.ifMatch).toBe('"1"');
    expect(seen.previewWrites[0]!.key).toBeTruthy();
    await expect(card(page).getByTestId("preview-command-row")).toContainText(
      "pnpm --filter web dev",
    );
    await expect(card(page).getByTestId("preview-command-port")).toHaveText(
      "Port: 5173",
    );
  });

  test("an empty command with a default saves null so the default stays", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await sheet(page).getByLabel("Command").fill("");
    await expect(sheet(page)).toContainText(
      "Empty uses the default: pnpm dev.",
    );
    await sheet(page).locator("summary", { hasText: "Port" }).click();
    await sheet(page).getByLabel("Port").fill("3000");
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.previewWrites[0]).toMatchObject({ command: null, port: 3000 });
  });

  test("a port outside 1 to 65535 is refused in the field and nothing is sent", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await sheet(page).locator("summary", { hasText: "Port" }).click();
    await sheet(page).getByLabel("Port").fill("70000");
    await sheet(page).getByLabel("Command").fill("pnpm dev:web");
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toContainText(
      "Enter a port from 1 to 65535, or leave it empty.",
    );
    expect(seen.previewWrites).toHaveLength(0);
    await shot(page, "preview-sheet-port-error", [], { windowOnly: true });
  });

  test("with no default an empty command is refused and the field is focused", async ({ page }) => {
    const { seen } = await open(page, { previewCommand: "none" });
    await card(page).getByRole("button", { name: "Set the command" }).click();
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toContainText(
      "Enter the command that starts your dev server, for example pnpm dev.",
    );
    await expect(sheet(page).getByLabel("Command")).toBeFocused();
    expect(seen.previewWrites).toHaveLength(0);
    await shot(page, "preview-sheet-empty-refused", [], { windowOnly: true });
  });

  test("clearing a custom command resets it to the default and says so", async ({ page }) => {
    const { seen } = await open(page, { previewCommand: "custom" });
    await change(page).click();
    const command = sheet(page).getByLabel("Command");
    await command.fill("");
    await expect(sheet(page)).toContainText(
      "Empty uses the default: pnpm dev.",
    );
    await shot(page, "preview-sheet-cleared", [], { windowOnly: true });
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.previewWrites[0]).toMatchObject({ command: null });
    await expect(page.getByTestId("preview-command-toast")).toContainText(
      "Preview command reset to the default, pnpm dev.",
    );
    await expect(card(page).getByTestId("preview-command-row")).toContainText(
      "Default",
    );
    await page.mouse.move(700, 700);
    await shot(page, "preview-card-reset-toast");
  });

  test("a reset message does not come back when the person leaves and returns", async ({ page }) => {
    await open(page, { previewCommand: "custom" });
    await change(page).click();
    await sheet(page).getByLabel("Command").fill("");
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(page.getByTestId("preview-command-toast")).toBeVisible();
    await page.getByRole("link", { name: "Tasks", exact: true }).click();
    await expect(page).not.toHaveURL(new RegExp(REPOSITORY_ID));
    await page.goBack();
    await expect(card(page)).toBeVisible();
    await expect(page.getByTestId("preview-command-toast")).toHaveCount(0);
  });

  test("saving without a change closes the sheet and sends nothing", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.previewWrites).toHaveLength(0);
    await expect(page.getByTestId("preview-command-toast")).toHaveCount(0);
  });

  test("Use the default clears the custom command and keeps the port", async ({ page }) => {
    const { seen } = await open(page, { previewCommand: "custom" });
    await card(page).getByRole("button", { name: "Use the default (pnpm dev)" })
      .click();
    await expect(card(page).getByTestId("preview-command-row")).toContainText(
      "Default",
    );
    expect(seen.previewWrites[0]).toMatchObject({ command: null, port: 5173 });
  });

  test("a change made by someone else asks for a reload and the reload shows theirs", async ({ page }) => {
    await open(page, { previewWrite: "stale" });
    await change(page).click();
    await sheet(page).getByLabel("Command").fill("pnpm mine");
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page).getByRole("alert")).toContainText(
      "Someone else changed the command. Reload it, then try again.",
    );
    await shot(page, "preview-sheet-conflict", [], { windowOnly: true });
    await sheet(page).getByRole("button", { name: "Reload" }).click();
    await expect(sheet(page).getByLabel("Command")).toHaveValue(
      "pnpm start:other",
    );
  });

  test("a failed save keeps the edits and says so", async ({ page }) => {
    await open(page, { previewWrite: "down" });
    await change(page).click();
    await sheet(page).getByLabel("Command").fill("pnpm mine");
    await sheet(page).getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(sheet(page).getByRole("alert")).toContainText(
      "The command could not be saved. Try again.",
    );
    await expect(sheet(page).getByLabel("Command")).toHaveValue("pnpm mine");
  });
});
