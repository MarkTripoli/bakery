import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
  uuid,
  type VersionRow,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const CONVERSATION = uuid(4001);
const WORKFLOW = definition(10, "Release train", {
  activeVersionId: null,
  visibility: "unlisted",
  origin: {
    kind: "coordinator",
    conversationId: CONVERSATION,
    turnId: uuid(4002),
  },
});
const EDIT = `/library/workflows/${WORKFLOW.id}/edit`;
const STEPS = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
];
const version = (
  revision: number,
  status: VersionRow["status"] = "published",
): VersionRow => ({
  id: uuid(1000 + revision),
  workflowId: WORKFLOW.id,
  revision,
  status,
  steps: STEPS,
});
const savedCopy = (revision: number) =>
  definition(20, "Release train", {
    activeVersionId: null,
    origin: {
      kind: "copy",
      sourceWorkflowId: WORKFLOW.id,
      sourceVersionId: uuid(1000 + revision),
    },
  });

const NOT_SAVED =
  "This workflow came from a conversation and is not in the Library yet. Publish it, then save it to the Library to use it elsewhere.";
const PUBLISHED_NOT_SAVED =
  "This workflow came from a conversation and is not in the Library yet. Save it to the Library to use it elsewhere.";
const SAVED = "It is already in the Library.";
const EARLIER = "An earlier version is in the Library.";
const SAVE = "Save to the Library…";
const MEMBER_NOT_SAVED =
  "This workflow came from a conversation and is not in the Library yet. An administrator can save it to the Library.";
const MEMBER_NOT_PUBLISHED =
  "This workflow came from a conversation and is not in the Library yet. An administrator can publish it and save it to the Library.";

async function open(page: Page, options: Options = {}) {
  const seen = await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [version(1)],
    ...options,
  });
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
  return seen;
}

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
const more = (page: Page) =>
  page.getByRole("button", { name: "More", exact: true });
const saveItem = (page: Page) =>
  page.getByRole("button", { name: SAVE, exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Save to the Library" });
const submit = (page: Page) =>
  dialog(page).getByRole("button", {
    name: "Save to the Library",
    exact: true,
  });
const openIt = (page: Page) =>
  page.getByRole("link", { name: "Open it", exact: true });

async function openDialog(page: Page) {
  await more(page).click();
  await saveItem(page).click();
  await expect(dialog(page)).toBeVisible();
}

async function offersNoSave(page: Page) {
  if (!phone(page)) {
    await expect(more(page)).toHaveCount(0);
    return;
  }
  await more(page).click();
  await expect(
    page.getByRole("button", { name: "View as code", exact: true }),
  ).toBeVisible();
  await expect(saveItem(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
}

test("before publishing, the editor says it is not in the Library and links back", async ({ page }) => {
  await open(page, { versions: [version(1, "draft")] });
  await expect(page.getByText(NOT_SAVED)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open the conversation" }),
  ).toHaveAttribute("href", `/shared/conversations/${CONVERSATION}`);
  await still(page, "unlisted-draft");
  await offersNoSave(page);
});

test("Save to the Library copies the published version under the name given", async ({ page }) => {
  const seen = await open(page);
  await expect(page.getByText(PUBLISHED_NOT_SAVED)).toBeVisible();
  await openDialog(page);
  await expect(dialog(page).getByLabel("Name")).toHaveValue("Release train");
  await expect(dialog(page)).toContainText(
    "This makes a copy in the Library that everyone in Fixture Org can use. The one in the conversation stays as it is.",
  );
  await still(page, "unlisted-save-dialog");
  await dialog(page).getByLabel("Name").fill("Weekly release");
  await submit(page).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(page.getByText(PUBLISHED_NOT_SAVED)).toHaveCount(0);
  await expect(openIt(page)).toHaveAttribute(
    "href",
    `/library/workflows/${uuid(501)}`,
  );
  expect(seen.listings).toHaveLength(1);
  expect(seen.listings[0]?.ifMatch).toBe('"v1"');
  expect(seen.listings[0]?.body).toEqual({
    versionId: uuid(1001),
    name: "Weekly release",
    slug: "weekly-release",
  });
  await still(page, "unlisted-saved");
  await offersNoSave(page);
});

test("an empty name is asked for and nothing is sent", async ({ page }) => {
  const seen = await open(page);
  await openDialog(page);
  await dialog(page).getByLabel("Name").fill("  ");
  await submit(page).click();
  await expect(dialog(page).getByText("Enter a name.")).toBeVisible();
  expect(seen.listings).toHaveLength(0);
});

test("saved from somewhere else meanwhile: the dialog offers that copy", async ({ page }) => {
  await open(page, { listing: "exists" });
  await openDialog(page);
  await submit(page).click();
  await expect(dialog(page).getByText(SAVED)).toBeVisible();
  await expect(dialog(page).getByRole("link", { name: "Open it" }))
    .toHaveAttribute("href", `/library/workflows/${uuid(501)}`);
  await expect(submit(page)).toHaveCount(0);
});

test("a version already saved says so on opening and is not offered again", async ({ page }) => {
  await open(page, { workflows: [{ ...WORKFLOW }, savedCopy(1)] });
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(openIt(page)).toHaveAttribute(
    "href",
    `/library/workflows/${uuid(20)}`,
  );
  await offersNoSave(page);
});

test("a newer published version reads as earlier in the Library and can be saved", async ({ page }) => {
  const seen = await open(page, {
    workflows: [{ ...WORKFLOW }, savedCopy(1)],
    versions: [version(2), version(1)],
  });
  await expect(page.getByText(EARLIER)).toBeVisible();
  await expect(openIt(page)).toHaveAttribute(
    "href",
    `/library/workflows/${uuid(20)}`,
  );
  await still(page, "unlisted-earlier");
  await openDialog(page);
  await submit(page).click();
  await expect(page.getByText(SAVED)).toBeVisible();
  expect(seen.listings[0]?.body.versionId).toBe(uuid(1002));
  expect(seen.listings[0]?.body.slug).toBe("release-train-2");
});

test("a save with no answer says so and the retry is the same request", async ({ page }) => {
  const seen = await open(page, { listing: "drop-once" });
  await openDialog(page);
  await submit(page).click();
  await expect(
    dialog(page).getByText(
      "You are offline. Try again when you are back online.",
    ),
  ).toBeVisible();
  await submit(page).click();
  await expect(dialog(page)).toBeHidden();
  expect(seen.listings).toHaveLength(2);
  expect(seen.listings[1]?.key).toBe(seen.listings[0]?.key);
});

test("a workflow changed meanwhile is read again before the retry", async ({ page }) => {
  const seen = await open(page, { listing: "stale-once" });
  await openDialog(page);
  await submit(page).click();
  await expect(
    dialog(page).getByText(
      "This workflow changed since you opened it. Try again.",
    ),
  ).toBeVisible();
  await expect(submit(page)).toBeEnabled();
  await submit(page).click();
  await expect(dialog(page)).toBeHidden();
  expect(seen.listings[1]?.ifMatch).toBe('"v2"');
  expect(seen.listings[1]?.key).not.toBe(seen.listings[0]?.key);
});

test("a refusal for permission is said in the dialog", async ({ page }) => {
  await open(page, { listing: "forbidden" });
  await openDialog(page);
  await submit(page).click();
  await expect(
    dialog(page).getByText(
      "Only organization administrators can save to the Library.",
    ),
  ).toBeVisible();
});

test("someone who cannot manage workflows is told an administrator can save it", async ({ page }) => {
  await open(page, { role: "developer" });
  await expect(page.getByText(MEMBER_NOT_SAVED)).toBeVisible();
  await expect(page.getByText("to use it elsewhere")).toHaveCount(0);
  await expect(more(page)).toHaveCount(0);
  await still(page, "unlisted-member-editor");
  await page.goto(PAGE);
  await expect(page.getByTestId("workflow-steps")).toBeVisible();
  await expect(page.getByText(MEMBER_NOT_SAVED)).toBeVisible();
  await pageMore(page).click();
  await expect(menuEntry(page, "Export")).toBeVisible();
  await expect(menuEntry(page, SAVE)).toHaveCount(0);
});

test("someone who cannot manage workflows is told an administrator publishes and saves a draft", async ({ page }) => {
  await open(page, { role: "developer", versions: [version(1, "draft")] });
  await expect(page.getByText(MEMBER_NOT_PUBLISHED)).toBeVisible();
  await expect(page.getByText("Publish it, then")).toHaveCount(0);
  await still(page, "unlisted-member-draft");
});

test("the workflow page saves a published conversation workflow to the Library", async ({ page }) => {
  const seen = await open(page);
  await page.goto(PAGE);
  await expect(page.getByTestId("workflow-steps")).toBeVisible();
  await pageMore(page).click();
  await still(page, "unlisted-page-menu");
  await menuEntry(page, SAVE).click();
  await expect(dialog(page)).toBeVisible();
  await still(page, "unlisted-page-save-dialog");
  await submit(page).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(openIt(page)).toBeVisible();
  await expect(pageMore(page)).toBeFocused();
  expect(seen.listings).toHaveLength(1);
  expect(seen.listings[0]?.body).toMatchObject({ versionId: uuid(1001) });
  await pageMore(page).click();
  await expect(menuEntry(page, "Export")).toBeVisible();
  await expect(menuEntry(page, SAVE)).toHaveCount(0);
});

test("the workflow page offers no save before a version is published", async ({ page }) => {
  await open(page, { versions: [version(1, "draft")] });
  await page.goto(PAGE);
  await expect(page.getByTestId("workflow-steps")).toBeVisible();
  await pageMore(page).click();
  await expect(menuEntry(page, "Export")).toBeVisible();
  await expect(menuEntry(page, SAVE)).toHaveCount(0);
});

test("a Library workflow shows no notice and no Save", async ({ page }) => {
  await open(page, {
    workflows: [{ ...WORKFLOW, visibility: "listed", origin: {} }],
  });
  await expect(page.getByText("came from a conversation")).toHaveCount(0);
  await offersNoSave(page);
});

const USE = /^(Publish and use|Publish only|Use this version|Use version \d+)$/;
const PAGE = `/library/workflows/${WORKFLOW.id}`;
const publish = (page: Page) =>
  page.getByRole("button", { name: "Publish", exact: true });
const useControls = (page: Page) => page.getByRole("button", { name: USE });
const pageMore = (page: Page) =>
  page.getByRole("button", { name: "More actions for Release train" });
const menuEntry = (page: Page, name: string) =>
  page.locator(".ui-popover__content").getByRole("button", {
    name,
    exact: true,
  });

test("publishing from a conversation offers publishing only, and nothing after it offers use", async ({ page }) => {
  const seen = await open(page, {
    versions: [
      { ...version(2, "draft"), steps: STEPS.slice(0, 1) },
      version(1),
    ],
  });
  await publish(page).click();
  const asked = page.getByRole("alertdialog", { name: "Publish version 2" });
  await expect(asked).toContainText(
    "This saves the steps as a new version. It stays with the conversation until you save it to the Library.",
  );
  await expect(asked).toContainText("Changes since version 1");
  await expect(asked).not.toContainText("new tasks");
  await expect(useControls(page)).toHaveCount(0);
  await still(page, "unlisted-publish-dialog");
  await asked.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(asked).toBeHidden();
  await expect(page.getByText("Version 2 is published.", { exact: true }))
    .toBeVisible();
  await expect(page.getByText("Version 2 published", { exact: true }))
    .toBeVisible();
  await expect(useControls(page)).toHaveCount(0);
  await still(page, "unlisted-published");
  expect(seen.activations).toHaveLength(0);
});

test("a published conversation workflow with no edits has nothing to publish or use", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Version 1 published", { exact: true }))
    .toBeVisible();
  await expect(page.getByText(/not in use|in use yet/)).toHaveCount(0);
  await publish(page).click();
  await expect(page.getByRole("alertdialog", { name: "Nothing to publish" }))
    .toBeVisible();
  await expect(useControls(page)).toHaveCount(0);
});

test("the workflow page of a conversation workflow points to the Library and offers no use", async ({ page }) => {
  await open(page);
  await page.goto(PAGE);
  await expect(page.getByTestId("workflow-steps")).toBeVisible();
  await expect(page.getByText(PUBLISHED_NOT_SAVED)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open the conversation" }),
  ).toBeVisible();
  await expect(useControls(page)).toHaveCount(0);
  await expect(page.getByText("No version in use")).toHaveCount(0);
  await expect(page.getByText("new tasks")).toHaveCount(0);
  await still(page, "unlisted-page");
});

test("the workflow page of an unpublished conversation workflow says to publish, then save", async ({ page }) => {
  await open(page, { versions: [version(1, "draft")] });
  await page.goto(PAGE);
  await expect(page.getByTestId("workflow-steps")).toBeVisible();
  await expect(page.getByText(NOT_SAVED)).toBeVisible();
  await expect(page.getByText("publish a version in the editor")).toHaveCount(
    0,
  );
});

test("the workflow page of a saved conversation workflow offers the copy", async ({ page }) => {
  await open(page, { workflows: [{ ...WORKFLOW }, savedCopy(1)] });
  await page.goto(PAGE);
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(openIt(page)).toHaveAttribute(
    "href",
    `/library/workflows/${uuid(20)}`,
  );
  await expect(useControls(page)).toHaveCount(0);
});
