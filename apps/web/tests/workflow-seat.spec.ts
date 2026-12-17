import { expect, type Page, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still, windowStill } from "./helpers/stills.ts";
import {
  expectLabelOnTextLine,
  expectQuietButtonInTableCell,
  expectQuietHoverStandsOutInHoveredRow,
} from "./helpers/quiet-hover.ts";

registerPageHealth(test);

const TEAM = definition(10, "Draft and review", { activeVersionId: null });
const CHECK = definition(11, "Check the release", {
  activeVersionId: uuid(2003),
});
const EDIT = `/library/workflows/${TEAM.id}/edit`;

async function editor(page: Page) {
  await libraryFixture(page, {
    workflows: [{ ...TEAM }, { ...CHECK }],
    versions: [
      {
        id: uuid(1001),
        workflowId: TEAM.id,
        revision: 1,
        status: "draft",
        steps: [{
          id: "team",
          name: "Draft and review",
          route: {
            entry: "writer",
            maxHops: 4,
            exits: ["done"],
            seats: [
              {
                id: "writer",
                name: "Writer",
                uses: "agent.freeform",
                handsTo: ["reviewer"],
              },
              {
                id: "reviewer",
                name: "Reviewer",
                uses: "agent.freeform",
                handsTo: ["writer", "done"],
              },
            ],
          },
        }],
      },
      {
        id: uuid(2002),
        workflowId: CHECK.id,
        revision: 2,
        status: "published",
        steps: [{ id: "check", uses: "task.brief" }],
        inputs: { notes: { type: "string" } },
      },
      {
        id: uuid(2003),
        workflowId: CHECK.id,
        revision: 3,
        status: "published",
        steps: [{ id: "check", uses: "task.brief" }],
        inputs: {
          summary: { type: "string", required: true },
          ticket: { type: "string" },
        },
      },
    ],
  });
  await page.route(
    (url) => url.pathname.endsWith("/memberships"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      }),
  );
  await page.goto(EDIT);
  await expect(page.getByText("Team: Draft and review").first()).toBeVisible();
  await page.getByText("Team: Draft and review").first().click();
  if ((page.viewportSize()?.width ?? 0) <= 743) {
    await page.getByRole("button", { name: "Step · Team: Draft and review" })
      .click();
  }
}

const seatEditor = (page: Page) =>
  page.locator("[data-seat-editor='reviewer']");

test("a team seat can be filled by a published workflow, with its inputs", async ({ page }) => {
  await editor(page);
  await page.getByRole("button", { name: "Edit seat Reviewer" }).click();
  const form = seatEditor(page);
  await expect(form.getByText("Seat: Reviewer")).toBeVisible();
  await still(page, "seat-editor-agent");

  await form.getByRole("radio", { name: "Workflow" }).check();
  await form.getByRole("combobox", { name: "Workflow" }).selectOption({
    label: "Check the release",
  });
  await form.getByRole("combobox", { name: "Version" }).selectOption({
    label: "Version 3",
  });
  await expect(form.getByText("summary")).toBeVisible();
  await expect(form.getByText("Required")).toBeVisible();
  await form.getByRole("combobox", { name: "Comes from" }).first().selectOption(
    {
      label: "Last seat's handoff",
    },
  );
  await still(page, "seat-editor-workflow-inputs");

  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Seat Reviewer saved.")).toBeVisible();
  await expect(
    page.getByText("Workflow: Check the release, version 3").first(),
  ).toBeVisible();
  await still(page, "seat-saved-as-workflow");
});

test("the seat Edit button is quiet in the seats table and stands out on hover", async ({ page }) => {
  const wide = (page.viewportSize()?.width ?? 0) > 743;
  if (wide) await page.setViewportSize({ width: 1440, height: 900 });
  await editor(page);
  const row = page.locator("tr[data-seat='reviewer']");
  const edit = page.getByRole("button", { name: "Edit seat Reviewer" });
  await expect(edit).toBeVisible();
  await expectQuietButtonInTableCell(edit);
  await expectLabelOnTextLine(edit, row.locator("td").first());
  await edit.scrollIntoViewIfNeeded();
  if (wide) {
    const box = (await edit.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    expect(
      await page.evaluate(() =>
        document.querySelector("main")!.getBoundingClientRect().bottom <=
          document.querySelector("[data-slot=app-shell]")!
            .getBoundingClientRect()
            .bottom
      ),
    ).toBe(true);
    await expectQuietHoverStandsOutInHoveredRow(edit, row);
    await windowStill(page, "seat-table-quiet-edit-hover");
    await page.mouse.move(1439, 0);
    await windowStill(page, "seat-table-quiet-edit");
  } else {
    await still(page, "seat-table-quiet-edit");
  }
  await still(
    page,
    "seat-table-quiet-edit-table",
    page.locator("tr[data-seat]").first().locator("xpath=ancestor::table"),
  );
});

test("a workflow seat that misses a required input says so and does not save", async ({ page }) => {
  await editor(page);
  await page.getByRole("button", { name: "Edit seat Reviewer" }).click();
  const form = seatEditor(page);
  await form.getByRole("radio", { name: "Workflow" }).check();
  await form.getByRole("combobox", { name: "Workflow" }).selectOption({
    label: "Check the release",
  });
  await form.getByRole("combobox", { name: "Version" }).selectOption({
    label: "Version 3",
  });
  await form.getByRole("combobox", { name: "Comes from" }).first().selectOption(
    { value: "" },
  );
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Choose where summary comes from."))
    .toBeVisible();
  await still(page, "seat-editor-input-missing");
});
