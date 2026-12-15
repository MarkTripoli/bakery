import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import {
  catalog,
  openRuntimeFixture,
  runtimeAssertions,
} from "./storybook-harness.ts";

const evidenceDir = resolve(
  import.meta.dirname,
  "../../../.omo/evidence/artifact-components",
);
const story = (name: string, level = "organisms") =>
  `/iframe.html?id=bakery-${level}-${name}--contract&viewMode=story`;

test("renders hostile Markdown as inert text and safe links", async ({ page }) => {
  await page.goto(story("artifactviewer"));
  const viewer = page.getByRole("region", { name: "Untrusted Markdown" });
  await expect(viewer.getByRole("heading", { name: "Safe heading" }))
    .toBeVisible();
  await expect(viewer.locator("script, img, iframe, object, embed"))
    .toHaveCount(0);
  await expect(viewer.locator('a[href^="javascript:"], a[href^="data:"]'))
    .toHaveCount(0);
  await expect(viewer.getByRole("link", { name: "Safe link" })).toHaveAttribute(
    "href",
    "https://example.test/docs",
  );
  await expect(viewer).toContainText("<script>");
  await expect(viewer.getByText("HTML is shown as text. It never runs."))
    .not.toHaveCount(0);
  await expect(viewer.getByText("Image: Remote")).toBeVisible();
  await expect(page.getByText("Must not render before verification"))
    .toHaveCount(0);
  await expect(page.getByText("Must not render after verification failure"))
    .toHaveCount(0);
  // The viewer shows a verified image twice, whole and full size (#437), so
  // both carriages must carry the blob address and neither the raw one.
  const verified = page.getByRole("img", { name: "Verified PNG fixture" });
  await expect(verified).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) {
    await expect(verified.nth(index)).toHaveAttribute("src", /^blob:/);
  }
  await viewer.screenshot({
    path: resolve(evidenceDir, "hostile-markdown.png"),
  });
});

test("keeps steps, levels and quotes and runs nothing in a preview", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(story("markdownpreview", "molecules"));
  const preview = page.locator('[data-ui-component="markdownPreview"]').first();
  await expect(preview.locator("dt")).toHaveText(["Name", "Description"]);
  await expect(preview.locator("dd").first()).toHaveText("review-a-change");
  await expect(preview.locator("ol > li")).toHaveCount(2);
  await expect(preview.locator("ol > li > ul > li")).toHaveCount(2);
  await expect(preview.locator("ol").first()).toHaveCSS(
    "list-style-type",
    "decimal",
  );
  await expect(preview.locator("ol ul").first()).toHaveCSS(
    "list-style-type",
    "disc",
  );
  const heading = preview.getByRole("heading", { name: "Review a change" });
  await expect(heading).toHaveCSS("font-size", "15px");
  await expect(heading).toHaveCSS("font-weight", "600");
  await expect(preview.locator("blockquote")).toHaveCSS("font-size", "13px");
  await expect(preview.locator("blockquote")).toContainText(
    "Say what is wrong and show the evidence.",
  );
  await expect(preview.locator("script, img")).toHaveCount(0);
  await expect(preview.locator("a")).toHaveText("Image");
  await expect(preview.locator("a")).toHaveAttribute(
    "href",
    "https://example.com/ci",
  );
  await expect(preview).toContainText(
    "Image: Local https://example.com/local.svg",
  );
  await expect(preview).not.toContainText("[!");
  await expect(preview).not.toContainText("example.com/ci");
  expect(await page.evaluate(() => "markdownExecuted" in globalThis)).toBe(
    false,
  );
  const code = preview.getByRole("group", { name: "Code" }).first();
  await expect(code).toHaveAttribute("data-fade-right", "true");
  await code.focus();
  await page.keyboard.press("ArrowRight");
  await expect(code).toHaveAttribute("data-fade-left", "true");
  expect(
    await code.evaluate((box) => {
      for (let node = box; node; node = node.parentElement!) {
        const style = getComputedStyle(node);
        if (style.outlineStyle === "solid" && style.maskImage === "none") {
          return true;
        }
      }
      return false;
    }),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <= globalThis.innerWidth
    ),
  ).toBe(true);
  await page.screenshot({
    fullPage: true,
    path: resolve(evidenceDir, "markdown-preview.png"),
  });
});

test("a cut preview cannot be scrolled and takes no keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(story("markdownpreview", "molecules"));
  const cut = page.locator(
    '[data-ui-component="markdownPreview"][data-cut="panel"]',
  );
  await expect(cut.locator("pre").first()).toBeAttached();
  await expect(cut.locator('[tabindex="0"], [role="group"]')).toHaveCount(0);
  await expect(cut.locator("a")).toHaveAttribute("tabindex", "-1");
  await expect(cut.locator("pre").first()).toHaveAttribute(
    "data-fade-right",
    "true",
  );
  expect(
    await cut.evaluate((preview) =>
      [preview, ...preview.querySelectorAll("pre")].map((box) => {
        box.scrollTop = 100;
        box.scrollLeft = 100;
        return box.scrollTop + box.scrollLeft;
      }).reduce((sum, moved) => sum + moved, 0)
    ),
  ).toBe(0);
});

test("selects immutable versions and excludes unavailable versions", async ({ page }) => {
  await page.goto(story("versionpicker", "molecules"));
  await page.getByRole("combobox", { name: "Version", exact: true })
    .selectOption("2");
  await expect(page.getByRole("status")).toHaveText("Selected revision 2");
  await expect(
    page.getByRole("option", { name: "Revision 1 · expired" }).first(),
  ).toHaveJSProperty("disabled", true);
  await page.getByRole("combobox", { name: "Version", exact: true }).press(
    "End",
  );
  await expect(page.getByRole("combobox", { name: "Version", exact: true }))
    .toHaveValue("2");
  await expect(page.getByRole("combobox", { name: "Unavailable versions" }))
    .toBeDisabled();
  await page.screenshot({ path: resolve(evidenceDir, "selected-version.png") });
});

test("shows a patch as a diff with its path, counts and changed lines", async ({ page }) => {
  await page.goto(story("artifactviewer"));
  const patch = page.getByRole("region", { name: "Preview · Patch" });
  await expect(patch.locator("code")).toHaveJSProperty(
    "textContent",
    "evidence.ts+1\u22121\u2212volatile\n+durable\n",
  );
});

test("submits a reply and resolves the discussion", async ({ page }) => {
  await page.goto(story("commentrail"));
  await page.getByRole("textbox", { name: "Reply to discussion" }).fill(
    "Retain these verified bytes.",
  );
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Retain these verified bytes.")).toBeVisible();
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(page.locator('[data-ui-component="artifactDiscussion"]'))
    .toHaveAttribute("data-state", "resolved");
  await page.screenshot({ path: resolve(evidenceDir, "resolved-reply.png") });
});

test("contains comment-sheet focus and returns it on Escape", async ({ page }) => {
  await page.goto(story("commentsheet"));
  const trigger = page.getByRole("button", { name: "Open comments" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Comments" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await dialog.screenshot({ path: resolve(evidenceDir, "comment-sheet.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
});

test("preserves send-dialog errors and cancels accessibly", async ({ page }) => {
  await page.goto(story("sendtoagentdialog"));
  const trigger = page.getByRole("button", {
    name: "Send to agent",
    exact: true,
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", {
    name: "Send to agent",
    exact: true,
  });
  await dialog.getByRole("button", { name: "Show failed submission" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Instruction could not be sent.",
  );
  await expect(dialog.getByRole("textbox", { name: "Instruction" }))
    .toHaveValue("Keep this revision pinned for the audit.");
  await dialog.screenshot({ path: resolve(evidenceDir, "agent-error.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
});

for (const width of [390, 1280]) {
  test(`contains artifact layout at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    await page.goto(story("artifactlayout", "templates"));
    await expect(
      page.getByRole("heading", { name: "Implementation notes", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <= innerWidth
      ),
    ).toBe(true);
    await page.screenshot({
      path: resolve(evidenceDir, `layout-${width}.png`),
      fullPage: true,
    });
  });
}

const artifactComponents = [
  "VersionPicker",
  "ArtifactViewer",
  "CommentRail",
  "CommentSheet",
  "ArtifactDiscussion",
  "ArtifactTombstone",
  "CapacityBanner",
  "SendToAgentDialog",
  "ArtifactLayout",
];
for (const name of artifactComponents) {
  test(`exposes the declared semantic contract for ${name}`, async ({ page }) => {
    const entry = catalog.entries.find((candidate) =>
      candidate.storyTitle.endsWith("/" + name)
    );
    if (!entry) throw new Error(`Missing catalog entry: ${name}`);
    const level = entry.storyTitle.split("/")[1]?.toLowerCase();
    const fixture = await openRuntimeFixture(
      page,
      `bakery-${level}-${name.toLowerCase()}--contract`,
      "desktop-light-fine",
      ["axe", "containment"],
    );
    await runtimeAssertions(page, fixture.runtimeCase, fixture.context, entry);
    await page.screenshot({
      path: resolve(evidenceDir, `contract-${name}.png`),
      fullPage: true,
    });
  });
}

for (const dismissal of ["button", "escape"] as const) {
  test(`keeps the comment sheet and draft when nested agent dialog closes by ${dismissal}`, async ({ page }) => {
    await page.goto(story("commentsheet"));
    await page.getByRole("button", { name: "Open comments" }).click();
    const sheet = page.getByRole("dialog", { name: "Comments", exact: true });
    await sheet.getByRole("textbox", { name: "Reply to discussion" }).fill(
      "Keep this draft.",
    );
    const trigger = sheet.getByRole("button", {
      name: "Send to agent",
      exact: true,
    });
    await trigger.click();
    const agent = page.getByRole("dialog", {
      name: "Send discussion to agent",
      exact: true,
    });
    await expect(agent).toBeVisible();
    if (dismissal === "button") {
      await agent.getByRole("button", { name: "Cancel agent request" }).click();
    } else await page.keyboard.press("Escape");
    await expect(agent).not.toBeVisible();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("textbox", { name: "Reply to discussion" }))
      .toHaveValue("Keep this draft.");
    await expect(trigger).toBeFocused();
    await page.screenshot({
      path: resolve(evidenceDir, `nested-agent-${dismissal}.png`),
    });
  });
}
