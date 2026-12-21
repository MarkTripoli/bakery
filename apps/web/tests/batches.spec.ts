import { loadFailed } from "./helpers/load-failed.ts";
import { expect, type Page, test } from "@playwright/test";
import {
  ANA,
  batch,
  batchesFixture,
  batchId,
  extraRepositoryId,
  RUNNING,
  STOREFRONT,
  taskOf,
  WEB,
} from "./helpers/batches-fixture.ts";
import { MOCK_PRINCIPAL_ID } from "./helpers/mock-session.ts";
import { uuid } from "./helpers/issues-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectListState } from "./helpers/list-state.ts";
import { still, wideWindow } from "./helpers/stills.ts";

registerPageHealth(test);

const banner = (page: Page) => page.getByTestId("batch-banner");

/** Batches (#58, UX revision 2): the list, the start page and a batch's own page. */
for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: batches`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("the list shows one row per batch with its state, merged count, spend, starter and why it ended", async ({ page }) => {
      await batchesFixture(page, {
        batches: [
          RUNNING(),
          batch({
            id: batchId(2),
            repositoryId: STOREFRONT.id,
            state: "finished",
            finishReason: "spend_exhausted",
            issuesDone: 3,
            spentUsd: "43.5000",
            finishedAt: "2026-11-19T17:00:00.000Z",
          }),
          batch({
            id: batchId(3),
            state: "waiting",
            continueMode: "ask_first",
            issuesDone: 1,
          }),
        ],
      });
      await page.goto("/tasks/issues/batches");
      await expect(page.getByRole("heading", { name: "Batches", level: 1 }))
        .toBeVisible();
      await expect(
        page.getByText(/^A batch works through several ready issues/),
      )
        .toBeVisible();
      const running = page.locator(`[data-batch-id="${batchId(1)}"]`);
      await expect(running).toContainText("acme/web");
      await expect(running).toContainText("Running");
      const finished = page.locator(`[data-batch-id="${batchId(2)}"]`);
      await expect(finished).toContainText("acme/storefront");
      await expect(finished).toContainText("Finished");
      await expect(page.locator('[data-slot="data-table"]')).toHaveCount(1);
      await expect(running).toContainText("3 of 5");
      await expect(running).toContainText("Ana Reyes");
      await expect(running).toContainText("$22.40 of $40");
      await expect(running).toContainText("Still going");
      await expect(finished).toContainText("It reached the spend limit");
      await expect(page.locator(`[data-batch-id="${batchId(3)}"]`))
        .toContainText("Asks before each next issue");
      await expect(page.getByText("3 batches · newest first")).toBeVisible();
      await still(page, "batches-list");
    });

    test("choosing a repository narrows the list and is kept in the address", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        batches: [
          RUNNING(),
          batch({ id: batchId(2), repositoryId: STOREFRONT.id }),
        ],
      });
      await page.goto(`/tasks/issues/batches?repository=${STOREFRONT.id}`);
      await expect(page.locator(`[data-batch-id="${batchId(2)}"]`))
        .toBeVisible();
      await expect(page.locator(`[data-batch-id="${batchId(1)}"]`))
        .toHaveCount(0);
      expect(
        seen.lists.some((q) => q.includes(`repositoryId=${STOREFRONT.id}`)),
      )
        .toBe(true);
    });

    test("an empty list offers Start a batch, a failed one offers Try again, and 26 batches load 25 first", async ({ page }) => {
      await batchesFixture(page, { batches: [] });
      await page.goto("/tasks/issues/batches");
      await expect(page.getByText("No batches yet")).toBeVisible();
      await expect(page.getByRole("button", { name: "Start a batch" }))
        .toHaveCount(1);
      await expect(page.getByText(
        "A batch works through several ready issues in a row, within limits you set.",
      )).toHaveCount(1);
      await still(page, "batches-empty");

      const failing = await page.context().newPage();
      await batchesFixture(failing, { listFails: 500 });
      await failing.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await failing.goto("/tasks/issues/batches");
      await expect(failing.getByText("Batches could not be loaded."))
        .toBeVisible();
      await expectListState(loadFailed(failing), "error", "server-error");
      await expect(failing.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      await failing.close();
    });

    test("more than a page of batches shows the newest 25 and loads the rest on request", async ({ page }) => {
      const many = Array.from(
        { length: 26 },
        (_, index) => batch({ id: batchId(100 + index), state: "finished" }),
      );
      await batchesFixture(page, { batches: many });
      await page.goto("/tasks/issues/batches");
      await expect(page.getByText("Showing the newest 25")).toBeVisible();
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(page.getByText("26 batches · newest first")).toBeVisible();
      await expect(page.getByRole("button", { name: "Load more" }))
        .toHaveCount(0);
    });

    test("a repository beyond the first page of issue sources can still be picked and is named", async ({ page }) => {
      // 132 repositories take issues: the last is on the second page of sources.
      const last = extraRepositoryId(129);
      await batchesFixture(page, {
        extraRepositories: 130,
        batches: [
          batch({ id: batchId(1), repositoryId: last, state: "finished" }),
        ],
      });
      await page.goto("/tasks/issues/batches");
      await expect(page.locator(`[data-batch-id="${batchId(1)}"]`))
        .toContainText("acme/extra-129");
      await page.goto(`/tasks/issues/batches/new?repository=${last}`);
      await expect(page.getByLabel("Repository")).toHaveValue(last);
      await expect(page.getByRole("option", { name: "acme/extra-129" }))
        .toHaveCount(1);
    });

    test("a person who may only read sees the list without Start a batch", async ({ page }) => {
      await batchesFixture(page, { canControl: false });
      await page.goto("/tasks/issues/batches");
      await expect(page.locator(`[data-batch-id="${batchId(1)}"]`))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Start a batch" }))
        .toHaveCount(0);
    });

    test("the From issues tab links to Batches for someone who may read them, and back through the breadcrumb", async ({ page }) => {
      await batchesFixture(page);
      await page.goto("/tasks/issues");
      await page.getByRole("link", { name: "View all" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches$/);
      if (viewport.width <= 743) {
        await page.goBack();
      } else {
        await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole(
          "link",
          { name: "From issues" },
        ).click();
      }
      await expect(page).toHaveURL(/\/tasks\/issues$/);
    });

    test("an address under /issues lands on its twin under From issues, keeping its search", async ({ page }) => {
      await batchesFixture(page);
      await page.goto(`/issues/batches/new?repository=${WEB.id}`);
      await expect(page).toHaveURL(
        new RegExp(`/tasks/issues/batches/new\\?repository=${WEB.id}$`),
      );
    });

    test("the bare /issues address lands on /tasks/issues", async ({ page }) => {
      await batchesFixture(page);
      await page.goto("/issues");
      await expect(page).toHaveURL(/\/tasks\/issues$/);
    });

    test("an issue's address under /issues lands on its twin under From issues", async ({ page }) => {
      await batchesFixture(page);
      await page.goto(`/issues/${batchId(7)}`);
      await expect(page).toHaveURL(
        new RegExp(`/tasks/issues/${batchId(7)}$`),
      );
    });

    test("the start page begins with five issues, eight hours, no spend and no choice, and the summary follows the fields", async ({ page }) => {
      await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await expect(
        page.getByRole("heading", { name: "Start a batch", level: 1 }),
      )
        .toBeVisible();
      await expect(page.getByLabel("Repository")).toHaveValue(WEB.id);
      await expect(page.getByLabel("Workflow for every issue in this batch"))
        .toHaveValue("");
      await expect(page.getByLabel("Issues merged")).toHaveValue("5");
      await expect(page.getByLabel("Time", { exact: true })).toHaveValue("8");
      await expect(page.getByLabel("Spend")).toHaveValue("");
      await expect(page.getByRole("radio", { name: "Carry on by itself" }))
        .not.toBeChecked();
      await expect(page.getByRole("radio", { name: "Ask me first" }))
        .not.toBeChecked();
      const outline = await page.getByRole("radio", { name: "Ask me first" })
        .evaluate((radio) => {
          const probe = document.createElement("span");
          probe.className = "border border-input";
          radio.parentElement!.append(probe);
          const colours = {
            drawn: getComputedStyle(radio).borderTopColor,
            token: getComputedStyle(probe).borderTopColor,
          };
          probe.remove();
          return colours;
        });
      expect(outline.drawn).toBe(outline.token);
      const fieldLabel = await page.locator("label[for='batch-repository']")
        .getByText("Repository", { exact: true }).boundingBox();
      expect(fieldLabel!.height).toBeLessThanOrEqual(1);
      const plan = page.getByTestId("batch-plan");
      await expect(plan).toContainText(
        "Stop starting new issues after 5 are merged or after 8 hours.",
      );
      await expect(plan).toContainText("Choose what happens after each merge.");
      await expect(plan).not.toContainText("…");
      await expect(plan).toContainText(
        "Each issue runs the workflow you choose.",
      );
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await expect(plan).toContainText(
        "Stop starting new issues after 5 are merged, after 8 hours, or once $40 is spent.",
      );
      await expect(plan).toContainText("Carry on by itself after each merge.");
      await page.getByLabel("Issues merged").fill("");
      await expect(plan).toContainText(
        "Stop starting new issues after 8 hours or once $40 is spent.",
      );
      await page.getByLabel("Time", { exact: true }).fill("");
      await expect(plan).toContainText(
        "Stop starting new issues once $40 is spent.",
      );
      await page.getByLabel("Spend").fill("");
      await expect(plan).toContainText("Choose when the batch stops.");
      await expect(plan).not.toContainText("…");
      await still(page, "batch-new");
    });

    test("the start page lists the issues a batch would take, the smallest spend and a summary that names the first", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      const list = page.getByTestId("batch-startable");
      await expect(list.getByText("It would start with")).toBeVisible();
      await expect(list.getByRole("listitem")).toHaveCount(5);
      await expect(list.getByRole("listitem").first()).toContainText(
        /^1\.\s*#409 Retry the address lookup when it times out$/,
      );
      await expect(list).toContainText(
        "Checked 12 minutes ago: Bakery reads GitHub again before each issue, so the order can change.",
      );
      await expect(
        page.getByText("From $12.50, up to $4,000", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("$12.50 is the least that starts one issue."),
      ).toBeVisible();
      // One row: the three limits share a line on a wide screen.
      if (viewport.width >= 1280) {
        const tops = await Promise.all(
          ["Issues merged", "Time", "Spend"].map(async (label) =>
            (await page.getByLabel(label, { exact: true }).boundingBox())!.y
          ),
        );
        expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(4);
      }
      await expect(page.getByTestId("batch-plan")).toContainText(
        "one at a time, starting with #409.",
      );
      expect(seen.startable).toHaveLength(1);
      expect(seen.startable[0]).toContain(`repositoryId=${WEB.id}`);
      expect(seen.startable[0]).toContain("limit=20");
      await still(page, "batch-new-startable");
      await list.getByRole("link", { name: /#409/ }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/issues/${uuid(409)}$`));
    });

    test("the issues asked for in the address are all kept, and the server refusal of one it cannot start shows a clear error", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
        create: "notStartable",
      });
      const asked = [uuid(409), uuid(999)];
      await page.goto(
        `/tasks/issues/batches/new?repository=${WEB.id}&issues=${
          asked.join(",")
        }`,
      );
      const list = page.getByTestId("batch-startable");
      await expect(list.getByRole("listitem")).toHaveCount(5);
      await expect(list.getByRole("checkbox", { checked: true })).toHaveCount(
        1,
      );
      await expect(list.getByRole("checkbox", { name: /#409/ })).toBeChecked();
      await expect(page.getByTestId("batch-startable-unlisted")).toHaveText(
        "Also picked: 1 more from the Issues page. Bakery checks each one when you start.",
      );
      await expect(page.getByTestId("batch-plan")).toContainText(
        "starting with #409.",
      );
      await expect(page.getByTestId("batch-plan")).toContainText(
        "after 2 are merged",
      );
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(
        page.getByRole("alert").filter({
          hasText:
            "Bakery cannot start one or more of the picked issues: they are closed or no longer come from this repository. Pick the issues again, then start.",
        }),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/new/);
      expect(seen.created).toHaveLength(1);
      expect(seen.created[0]!.externalTicketIds).toEqual([
        uuid(409),
        uuid(999),
      ]);
      expect(seen.created[0]!.maxIssues).toBe(2);
    });

    test("two startable issues asked for are both selected and both sent", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
      });
      await page.goto(
        `/tasks/issues/batches/new?repository=${WEB.id}&issues=${uuid(409)},${
          uuid(412)
        }`,
      );
      const list = page.getByTestId("batch-startable");
      await expect(list.getByRole("checkbox", { checked: true })).toHaveCount(
        2,
      );
      await expect(list.getByRole("checkbox", { name: /#409/ })).toBeChecked();
      await expect(list.getByRole("checkbox", { name: /#412/ })).toBeChecked();
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created[0]!.externalTicketIds).toEqual([
        uuid(409),
        uuid(412),
      ]);
      expect(seen.created[0]!.maxIssues).toBe(2);
    });

    test("more than five startable issues show five and say more can start", async ({ page }) => {
      await batchesFixture(page, {
        startable: { numbers: [401, 402, 403, 404, 405, 406, 407] },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      const list = page.getByTestId("batch-startable");
      await expect(list.getByRole("listitem")).toHaveCount(5);
      await expect(list).toContainText("More can start after these.");
      await expect(list.getByRole("listitem").last()).toContainText("#405");
    });

    test("with nothing startable the list is a warning, the summary names no issue, and Start batch stays enabled", async ({ page }) => {
      await batchesFixture(page, { startable: { numbers: [] } });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      const nothing = page.getByTestId("batch-startable-nothing");
      await expect(nothing).toContainText(
        "Nothing in acme/web can start right now",
      );
      await expect(nothing).toContainText(
        "A batch started now would end at once unless an issue becomes ready first.",
      );
      await expect(page.getByTestId("batch-startable")).toHaveCount(0);
      await expect(page.getByTestId("batch-plan")).not.toContainText(
        "starting with",
      );
      await expect(page.getByRole("button", { name: "Start batch" }))
        .toBeEnabled();
      await still(page, "batch-new-nothing");
      await nothing.getByRole("link", {
        name: "See the issues in acme/web",
      }).click();
      await expect(page).toHaveURL(/\/tasks\/issues$/);
    });

    test("a repository that cannot run work says so under the select and keeps the plain spend hint", async ({ page }) => {
      await batchesFixture(page, { startable: { smallestSpendUsd: null } });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await expect(page.getByText("Work cannot start in acme/web right now"))
        .toBeVisible();
      await expect(
        page.getByText("A batch started now would pause until that is fixed."),
      ).toBeVisible();
      await expect(page.getByText("Up to $4,000", { exact: true }))
        .toBeVisible();
      await page.getByRole("link", { name: "Open Issue settings" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/settings$/);
    });

    test("a spend below the smallest is named under Spend and nothing is sent", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await expect(page.getByTestId("batch-startable")).toBeVisible();
      await page.getByLabel("Spend").fill("10");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(
        page.getByText(
          "Use at least $12.50. That is the least that starts one issue.",
        ),
      ).toBeVisible();
      // The error says it; the plain note is not repeated beside it.
      await expect(
        page.getByText("$12.50 is the least that starts one issue."),
      ).toHaveCount(0);
      await still(page, "batch-new-below-smallest");
      expect(seen.created).toEqual([]);
      await page.getByLabel("Spend").fill("12.50");
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created).toHaveLength(1);
    });

    test("an amount the server refuses as too low is named under Spend", async ({ page }) => {
      await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
        create: "spendLow",
        startable: { smallestSpendUsd: null, smallestAfterRefusal: "12.5000" },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await page.getByLabel("Spend").fill("1");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(
        page.getByText(
          "Use at least $12.50. That is the least that starts one issue.",
        ),
      ).toBeVisible();
      await expect(
        page.getByText("$12.50 is the least that starts one issue."),
      ).toHaveCount(0);
      await expect(
        page.getByRole("alert").filter({
          hasText: "The batch could not be started",
        }),
      ).toHaveCount(0);
    });

    test("when the list cannot be read the form still works and Try again reads it again", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        startable: { failsOnce: 500 },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await expect(page.getByTestId("batch-startable-failed")).toContainText(
        "The issues that can start could not be loaded.",
      );
      await page.getByLabel("Spend").fill("40");
      await expect(page.getByLabel("Spend")).toHaveValue("40");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("batch-startable").getByRole("listitem"))
        .toHaveCount(5);
      expect(seen.startable).toHaveLength(2);
    });

    test("Start batch names each problem under its field and sends nothing until the form is right", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto("/tasks/issues/batches/new");
      await page.getByLabel("Issues merged").fill("21");
      await page.getByLabel("Time", { exact: true }).fill("0");
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page.getByText("Choose a repository.")).toBeVisible();
      await expect(page.getByTestId("batch-plan")).toContainText(
        "Work through ready issues one at a time.",
      );
      await expect(page.getByTestId("batch-plan")).not.toContainText("…");
      const plan = page.getByTestId("batch-plan");
      await expect(plan).not.toContainText(
        "Each issue runs the workflow you choose.",
      );
      await expect(plan).not.toContainText(
        "Choose what happens after each merge.",
      );
      await expect(plan).toContainText("Choose when the batch stops.");
      await expect(page.getByText("Choose a workflow first.")).toBeVisible();
      await expect(page.getByText("Use a number from 1 to 20.")).toBeVisible();
      await expect(page.getByText("Use 1 to 24 hours.")).toBeVisible();
      await expect(page.getByText("Use an amount above 0, up to $4,000."))
        .toBeVisible();
      await expect(page.getByText("Choose what happens after each issue."))
        .toBeVisible();
      expect(seen.created).toEqual([]);
      await still(page, "batch-new-errors");
    });

    test("without spend limits a batch starts with no spend amount", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        startable: { spendRequired: false, smallestSpendUsd: null },
      });
      await page.goto("/tasks/issues/batches/new");
      await page.getByLabel("Repository").selectOption(STOREFRONT.id);
      await page.getByLabel("Workflow for every issue in this batch")
        .selectOption("fixed-coding-reviewed");
      await expect(page.getByText("so the last one can run past the time."))
        .toBeVisible();
      await expect(page.getByLabel("Spend")).toHaveCount(0);
      await page.getByRole("radio", { name: "Ask me first" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created).toEqual([{
        repositoryId: STOREFRONT.id,
        presetId: "fixed-coding-reviewed",
        maxIssues: 5,
        maxHours: 8,
        continueMode: "ask_first",
      }]);
    });

    test("with no repository taking issues the start page says why and offers Issue settings", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        noSources: true,
        role: "admin",
      });
      await page.goto("/tasks/issues/batches/new");
      await expect(
        page.getByText("No repository is taking issues", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "A batch works through issues from one repository. Turn issues on for a repository first.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Open Issue settings" }),
      ).toHaveAttribute("href", "/tasks/issues/settings");
      await expect(page.getByLabel("Repository")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Start batch" }))
        .toHaveCount(0);
      expect(seen.created).toEqual([]);
    });

    test("someone who cannot change issue settings is told to ask an administrator", async ({ page }) => {
      await batchesFixture(page, { noSources: true, role: "developer" });
      await page.goto("/tasks/issues/batches/new");
      await expect(
        page.getByText("No repository is taking issues", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Ask an administrator to turn issues on for a repository.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Issue settings" }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "Start batch" }))
        .toHaveCount(0);
    });

    test("an administrator never reads the member wording while access is loading", async ({ page }) => {
      await batchesFixture(page, {
        noSources: true,
        role: "admin",
        accessDelayMs: 2500,
      });
      await page.goto("/tasks/issues/batches/new");
      await expect(
        page.getByText("No repository is taking issues", { exact: true }),
      ).toBeVisible();
      const memberWording = page.getByText(
        "Ask an administrator to turn issues on for a repository.",
      );
      expect(await memberWording.count()).toBe(0);
      await expect(
        page.getByText(
          "A batch works through issues from one repository. Turn issues on for a repository first.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Issue settings" }))
        .toBeVisible();
      expect(await memberWording.count()).toBe(0);
    });

    test("starting a batch sends the limits and the choice and opens the new batch's page", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto("/tasks/issues/batches/new");
      await page.getByLabel("Repository").selectOption(STOREFRONT.id);
      await page.getByLabel("Workflow for every issue in this batch")
        .selectOption("fixed-coding-reviewed");
      await page.getByLabel("Spend").fill("$40");
      await page.getByRole("radio", { name: "Ask me first" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created).toEqual([{
        repositoryId: STOREFRONT.id,
        presetId: "fixed-coding-reviewed",
        maxIssues: 5,
        maxHours: 8,
        maxSpendUsd: "40.00",
        continueMode: "ask_first",
      }]);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Batch in acme/storefront",
      );
    });

    test("a repository with a workflow set has it chosen for the person, and a different choice applies to this batch only", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [STOREFRONT.id]: "fixed-coding-reviewed" },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${STOREFRONT.id}`);
      const field = page.getByLabel("Workflow for every issue in this batch");
      await expect(field).toHaveValue("fixed-coding-reviewed");
      const section = page.getByTestId("batch-workflow-choice");
      await expect(section).toContainText(
        "acme/storefront is set to this workflow; a different choice applies to this batch only.",
      );
      const plan = page.getByTestId("batch-plan");
      await expect(plan).toContainText(
        "Each issue runs Coding with independent review.",
      );
      await still(page, "batch-new-workflow-set");
      await field.selectOption("fixed-coding");
      await expect(plan).toContainText("Each issue runs Fixed coding.");
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created.map((body) => body.presetId)).toEqual([
        "fixed-coding",
      ]);
    });

    test("a batch can run Written content, which says it changes no code and is sent as chosen", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [STOREFRONT.id]: "fixed-coding-reviewed" },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${STOREFRONT.id}`);
      const field = page.getByLabel("Workflow for every issue in this batch");
      await expect(field.getByRole("option", { name: "Written content" }))
        .toHaveCount(1);
      await field.selectOption("content-factory");
      const section = page.getByTestId("batch-workflow-choice");
      await expect(section).toContainText(
        "Bakery writes a document from each issue in this batch. It doesn't change code in acme/storefront.",
      );
      await expect(section).not.toContainText("set to this workflow");
      await still(page, "batch-new-written-content");
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/[0-9a-f-]{36}$/);
      expect(seen.created.map((body) => body.presetId)).toEqual([
        "content-factory",
      ]);
    });

    test("Start batch with nothing chosen asks for a workflow under its field, focuses it and sends nothing", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await expect(page.getByTestId("batch-workflow-choice")).toContainText(
        "acme/web has none set, so people choose one each time they start work.",
      );
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page.getByText("Choose a workflow first.")).toBeVisible();
      await expect(
        page.getByLabel("Workflow for every issue in this batch"),
      ).toBeFocused();
      expect(seen.created).toEqual([]);
      await still(page, "batch-new-workflow-unset-error");
    });

    test("a workflow that cannot start here says so under its field, is not sent, and a press focuses the notice", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
        presetAvailability: {
          "fixed-coding": {
            status: "setup_required",
            reasons: ["no_active_profile"],
          },
        },
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      const notice = page.locator("#batch-workflow-setup");
      await expect(notice).toContainText("This workflow cannot start here yet");
      await expect(notice.locator("[data-reason='no_active_profile']"))
        .toBeVisible();
      await expect(notice.getByRole("listitem")).toHaveCount(0);
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await still(page, "batch-new-workflow-cannot-start");
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(notice).toBeFocused();
      await still(page, "batch-new-workflow-cannot-start-focused");
      expect(seen.created).toEqual([]);
      await page.getByLabel("Workflow for every issue in this batch")
        .selectOption("fixed-coding-reviewed");
      await expect(notice).toHaveCount(0);
    });

    test("a batch's page names its workflow, and a batch paused because it can no longer start says what to do", async ({ page }) => {
      await batchesFixture(page, {
        batches: [
          batch({ id: batchId(1), presetId: "fixed-coding-reviewed" }),
          batch({
            id: batchId(2),
            repositoryId: STOREFRONT.id,
            presetId: "fixed-coding",
            state: "paused",
            pauseReason: "workflow_cannot_start",
          }),
        ],
      });
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(page.getByTestId("batch-workflow")).toHaveText(
        "Workflow: Coding with independent review",
      );
      await expect(
        page.getByTestId("batch-workflow").getByRole("link", {
          name: "Coding with independent review",
        }),
      ).toHaveAttribute("href", "/library/built-in/fixed-coding-reviewed");
      await still(page, "batch-workflow-link");
      await page.goto(`/tasks/issues/batches/${batchId(2)}`);
      await expect(banner(page)).toContainText(
        "Paused: Fixed coding can no longer start in acme/storefront",
      );
      await expect(banner(page)).toContainText(
        "Stop this batch and start a new one with another workflow.",
      );
      await still(page, "batch-paused-workflow");
    });

    for (const role of ["admin", "developer"] as const) {
      test(`a Written content batch paused for default agents names them and offers Resume${role === "admin" ? " and Set default agents" : ""}`, async ({ page }) => {
        await batchesFixture(page, {
          role,
          batches: [
            batch({
              id: batchId(1),
              repositoryId: STOREFRONT.id,
              presetId: "content-factory",
              state: "paused",
              pauseReason: "default_agents_required",
            }),
          ],
        });
        await page.goto(`/tasks/issues/batches/${batchId(1)}`);
        await expect(banner(page)).toContainText(
          "Paused: Written content needs default agents.",
        );
        await expect(banner(page)).not.toContainText("can no longer start");
        await expect(banner(page).getByRole("button", { name: "Resume" }))
          .toBeVisible();
        if (role === "admin") {
          await expect(banner(page)).toContainText(
            "Set default agents, then resume this batch.",
          );
          await expect(
            banner(page).getByRole("link", { name: "Set default agents" }),
          ).toHaveAttribute("href", "/settings/organization/default-agents");
          await still(page, "batch-paused-default-agents");
        } else {
          await expect(banner(page)).toContainText(
            "Ask an administrator to set default agents, then resume this batch.",
          );
          await expect(
            banner(page).getByRole("link", { name: "Set default agents" }),
          ).toHaveCount(0);
        }
      });
    }

    for (const answer of ["500", "409", "offline"] as const) {
      test(`a refused Resume (${answer}) of a batch paused for default agents does not say they are still unset`, async ({ page }) => {
        await batchesFixture(page, {
          role: "admin",
          batches: [
            batch({
              id: batchId(1),
              repositoryId: STOREFRONT.id,
              presetId: "content-factory",
              state: "paused",
              pauseReason: "default_agents_required",
            }),
          ],
          ...(answer === "409" ? { conflictOnce: true } : {}),
        });
        let hits = 0;
        await page.route(
          (url) => /^\/v1\/batches\/[^/]+\/resume$/.test(url.pathname),
          (route) => {
            hits += 1;
            if (answer === "409") return route.fallback();
            return answer === "offline"
              ? route.abort("internetdisconnected")
              : route.fulfill({
                status: 500,
                contentType: "application/problem+json",
                body: JSON.stringify({
                  type: "about:blank",
                  title: "Internal",
                  status: 500,
                  code: "INTERNAL",
                  requestId: "spec",
                  traceId: "spec",
                  retryable: true,
                }),
              });
          },
        );
        await page.goto(`/tasks/issues/batches/${batchId(1)}`);
        await banner(page).getByRole("button", { name: "Resume" }).click();
        await expect.poll(() => hits).toBe(1);
        await expect(banner(page).getByRole("button", { name: "Resume" }))
          .toBeEnabled();
        await expect(page.getByText("Default agents still aren't set."))
          .toHaveCount(0);
      });
    }

    test("a repository with a batch already running says so and opens it", async ({ page }) => {
      await batchesFixture(page, {
        workflows: { [WEB.id]: "fixed-coding" },
        create: "alreadyRunning",
      });
      await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await expect(page.getByText("A batch is already running in acme/web."))
        .toBeVisible();
      await page.getByRole("button", { name: "Open it" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks/issues/batches/${batchId(1)}$`),
      );
    });

    for (
      const [create, name, text] of [
        [
          "notTaking",
          "stopped taking issues",
          "acme/web is not taking issues. Turn that on in Issue settings.",
        ],
        [
          "notFound",
          "is gone",
          "That repository is no longer available. Choose another.",
        ],
      ] as const
    ) {
      test(`a repository that ${name} is named under the Repository field`, async ({ page }) => {
        await batchesFixture(page, {
          workflows: { [WEB.id]: "fixed-coding" },
          create,
        });
        await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
        await page.getByLabel("Spend").fill("40");
        await page.getByRole("radio", { name: "Carry on by itself" }).check();
        await page.getByRole("button", { name: "Start batch" }).click();
        await expect(page.getByText(text)).toBeVisible();
      });
    }

    test("an unknown batch has one page heading naming the not-found state", async ({ page }) => {
      await batchesFixture(page);
      await page.goto(
        "/tasks/issues/batches/0b9e7d1c-5a3f-4e2b-9c11-7f00a1b2c3d4",
      );
      await expect(page.getByTestId("batch-not-found")).toBeVisible();
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "This batch is not here",
      );
      await expect(
        page.getByText(
          "This batch was not found, or you do not have access to it.",
        ),
      ).toBeVisible();
      if ((page.viewportSize()?.width ?? 0) >= 1024) {
        await expect(
          page.locator('[aria-current="page"]', { hasText: "Tasks" }).first(),
        ).toBeVisible();
      }
      await expect(
        page.getByRole("button", { name: "Back to batches" }),
      ).toBeVisible();
      if (test.info().project.name === "desktop") await wideWindow(page);
      await still(page, "batch-not-found");
    });

    const refuseBatch = (page: Page, status: number, code: string) =>
      page.route(
        (url) => /^\/v1\/batches\/[^/]+$/.test(url.pathname),
        (route) =>
          route.fulfill({
            status,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Request refused",
              detail: "Request refused.",
              status,
              code,
              retryable: false,
              requestId: crypto.randomUUID(),
              traceId: crypto.randomUUID(),
            }),
          }),
      );

    test("a batch that has considered no issue shows the shared empty state in place of the table", async ({ page }) => {
      await batchesFixture(page, {
        batches: [batch({
          id: batchId(1),
          state: "finished",
          finishReason: "spend_exhausted",
          issues: [],
        })],
      });
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      const empty = page.locator('[data-state="empty"]');
      await expectListState(empty, "empty");
      await expect(empty.getByRole("heading", {
        name: "No issues considered yet",
      })).toBeVisible();
      await expect(page.locator('[data-slot="data-table"]')).toHaveCount(0);
    });

    test("a batch page whose read fails shows the shared failed state with Try again", async ({ page }) => {
      await batchesFixture(page, { batches: [RUNNING()] });
      await refuseBatch(page, 500, "INTERNAL");
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(page.getByText("This batch could not be loaded."))
        .toBeVisible();
      await expectListState(loadFailed(page), "error", "server-error");
      await expect(page.getByRole("button", { name: "Try again" }))
        .toBeVisible();
    });

    test("a batch page the person may not read shows the shared no-access state", async ({ page }) => {
      await batchesFixture(page, { batches: [RUNNING()] });
      await refuseBatch(page, 403, "AUTH_FORBIDDEN");
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      const state = page.getByTestId("no-access");
      await expect(state).toContainText("You don’t have access to Batches");
      await expectListState(state, "no-access");
      await expect(page.getByRole("button", { name: "Try again" }))
        .toHaveCount(0);
    });

    test("leaving the start page with changes asks first, and Keep editing stays", async ({ page }) => {
      await batchesFixture(page);
      await page.goto("/tasks/issues/batches/new");
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toContainText(
        "Leave without starting?",
      );
      await page.getByRole("button", { name: "Keep editing" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches\/new$/);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Leave" }).click();
      await expect(page).toHaveURL(/\/tasks\/issues\/batches$/);
    });

    test("a running batch names the issue, its place and the three meters, with the issues in a table", async ({ page }) => {
      await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Batch in acme/web",
      );
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Running",
      );
      await expect(page.getByText(/^Started by Ana Reyes/)).toBeVisible();
      await expect(banner(page)).toContainText(
        "Working on #421, the 4th of up to 5",
      );
      await expect(banner(page).getByRole("button", { name: "Open task" }))
        .toBeVisible();
      // The page never reads the task's stage, so it does not say there is nothing to do.
      await expect(banner(page)).toContainText(
        "Bakery is working on it. Open the task to see where it is.",
      );
      if (viewport.width <= 743) {
        // On a phone the banner's buttons are the full width of the banner.
        const box = await banner(page).boundingBox();
        const button = await banner(page).getByRole("button", {
          name: "Open task",
        }).boundingBox();
        expect(button!.width).toBeGreaterThan(box!.width * 0.8);
      }
      const issues = page.getByTestId("batch-meter-issues");
      await expect(issues.getByRole("meter", { name: "Issues merged" }))
        .toHaveAttribute("aria-valuetext", "3 of 5");
      await expect(page.getByTestId("batch-meter-time").getByRole("meter"))
        .toHaveAttribute("aria-valuetext", "3 h 41 min of 8 h");
      await expect(page.getByTestId("batch-meter-spend").getByRole("meter"))
        .toHaveAttribute("aria-valuetext", "$22.40 of $40");
      await expect(page.getByText("3 merged · 1 passed over")).toBeVisible();
      await expect(page.getByText("Cart total ignores the gift-card balance"))
        .toBeVisible();
      await expect(page.getByText("Depends on #470, which is still open."))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
      await still(page, "batch-running");
    });

    test("Pause acts at once and the page shows who paused it, with Resume", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await page.getByRole("button", { name: "Pause" }).click();
      await expect(banner(page)).toContainText("Paused by Fixture Admin");
      await expect(banner(page)).toContainText(
        "Nothing new starts. #421 is still running and will finish.",
      );
      expect(seen.actions.map((a) => a.action)).toEqual(["pause"]);
      await banner(page).getByRole("button", { name: "Resume" }).click();
      await expect(banner(page)).toContainText("Working on #421");
      expect(seen.actions.map((a) => a.action)).toEqual(["pause", "resume"]);
    });

    test("Stop offers stopping after the issue or cancelling it, and sends the choice made", async ({ page }) => {
      const { seen } = await batchesFixture(page);
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Stop this batch?");
      await expect(dialog).toContainText("A stopped batch cannot be resumed.");
      await expect(dialog.getByRole("radio", { name: "Stop after #421" }))
        .toBeChecked();
      await still(page, "batch-stop");
      await dialog.getByRole("button", { name: "Stop batch" }).click();
      await expect(banner(page)).toContainText("Stopping after #421");
      expect(seen.actions).toMatchObject([{
        action: "stop",
        body: { cancelCurrent: false },
      }]);
      await page.getByRole("button", { name: "Cancel #421 now" }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Cancel #421",
        exact: true,
      }).click();
      await expect(banner(page)).toContainText("Cancelling #421");
      expect(seen.actions[1]).toMatchObject({
        action: "stop",
        body: { cancelCurrent: true },
      });
    });

    test("a batch waiting for a yes offers Finish here and Start the next issue", async ({ page }) => {
      const { seen } = await batchesFixture(page, {
        batches: [batch({
          id: batchId(1),
          state: "waiting",
          continueMode: "ask_first",
          elapsedSeconds: 3600,
          spentUsd: "14.1500",
          issues: [{
            position: 1,
            number: 412,
            state: "merged",
            costUsd: "7.8500",
          }],
        })],
      });
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(banner(page)).toContainText(
        "#412 is merged. Start the next issue?",
      );
      await expect(page.getByText(/asks before each next issue/)).toBeVisible();
      // Both banner buttons keep one line: a wrapped label makes one taller than the other.
      const finish = (await banner(page).getByRole("button", {
        name: "Finish here",
      }).boundingBox())!;
      const next = (await banner(page).getByRole("button", {
        name: "Start the next issue",
      }).boundingBox())!;
      expect(Math.abs(next.height - finish.height)).toBeLessThanOrEqual(1);
      await still(page, "batch-waiting");
      await banner(page).getByRole("button", { name: "Start the next issue" })
        .click();
      await expect(banner(page)).toContainText("Choosing the next issue");
      expect(seen.actions.map((a) => a.action)).toEqual(["start-next"]);
    });

    test("a working batch waiting for the reader's approval says so, names who was asked and opens the task", async ({ page }) => {
      const running = RUNNING();
      await batchesFixture(page, {
        batches: [batch({
          ...running,
          issues: running.issues.map((issue) => ({
            position: issue.position,
            number: Number(issue.issueNumber),
            state: issue.state as "started",
            costUsd: issue.costUsd,
            ...(issue.reason === null ? {} : { reason: issue.reason }),
          })),
          elapsedSeconds: 3 * 3600 + 41 * 60,
          spentUsd: "22.4000",
          waitingOn: {
            kind: "approval",
            askedOf: [
              { principalId: MOCK_PRINCIPAL_ID, displayName: "Mock Person" },
              { principalId: ANA, displayName: "Ana Reyes" },
            ],
          },
        })],
      });
      await page.goto(`/tasks/issues/batches/${running.id}`);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Waiting for you",
      );
      await expect(banner(page)).toContainText(
        "#421 is waiting for your approval",
      );
      await expect(banner(page)).toContainText(
        "Asked 5 minutes ago, of you and Ana Reyes.",
      );
      await expect(banner(page)).toContainText(
        "The batch carries on when it is approved. Time keeps counting while it waits.",
      );
      await expect(page.getByTestId("batch-meter-time")).toContainText(
        "time spent paused or waiting included",
      );
      await expect(
        page.locator("[data-batch-issue][data-selected]").or(
          page.getByRole("listitem").filter({ hasText: "#421" }),
        ).first(),
      ).toContainText("Waiting");
      await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
      // The one thing the reader must do is the primary button.
      await expect(banner(page).getByRole("button", { name: "Open task" }))
        .toHaveAttribute("data-variant", "default");
      await still(page, "batch-waiting-approval");
      await banner(page).getByRole("button", { name: "Open task" }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${taskOf(421)}$`));
    });

    test("a question put to no one by name says anyone on the task can answer, and the badge says someone", async ({ page }) => {
      const running = RUNNING();
      await batchesFixture(page, {
        batches: [batch({
          ...running,
          issues: running.issues.map((issue) => ({
            position: issue.position,
            number: Number(issue.issueNumber),
            state: issue.state as "started",
            costUsd: issue.costUsd,
            ...(issue.reason === null ? {} : { reason: issue.reason }),
          })),
          waitingOn: { kind: "question", askedOf: [] },
        })],
      });
      await page.goto(`/tasks/issues/batches/${running.id}`);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Waiting for someone",
      );
      await expect(banner(page)).toContainText("Bakery has a question on #421");
      await expect(banner(page)).toContainText(
        "Asked 5 minutes ago. Anyone working on the task can answer.",
      );
      await expect(banner(page)).toContainText(
        "The batch carries on when it is answered.",
      );
      await expect(banner(page).getByRole("button", { name: "Open task" }))
        .toHaveAttribute("data-variant", "default");
      await still(page, "batch-waiting-question");
    });

    test("a paused batch keeps its banner and adds what #421 waits for; the list shows the badge and the issue", async ({ page }) => {
      const running = RUNNING();
      const issues = running.issues.map((issue) => ({
        position: issue.position,
        number: Number(issue.issueNumber),
        state: issue.state as "started",
        costUsd: issue.costUsd,
        ...(issue.reason === null ? {} : { reason: issue.reason }),
      }));
      const asked = [{
        principalId: MOCK_PRINCIPAL_ID,
        displayName: "Mock Person",
      }];
      await batchesFixture(page, {
        batches: [
          batch({
            id: batchId(1),
            issues,
            elapsedSeconds: 3 * 3600 + 41 * 60,
            spentUsd: "22.4000",
            waitingOn: { kind: "approval", askedOf: asked },
          }),
          batch({
            id: batchId(2),
            elapsedSeconds: 3 * 3600 + 41 * 60,
            spentUsd: "22.4000",
            state: "paused",
            pauseReason: "paused_by_person",
            pausedBy: ANA,
            issues,
            waitingOn: { kind: "approval", askedOf: asked },
          }),
        ],
      });
      await page.goto("/tasks/issues/batches");
      const waiting = page.locator(`[data-batch-id="${batchId(1)}"]`);
      await expect(waiting).toContainText("Waiting for you");
      if (viewport.width > 743) {
        await expect(waiting).toContainText("Waiting on #421");
      }
      await expect(page.locator(`[data-batch-id="${batchId(2)}"]`))
        .toContainText("Paused");
      await still(page, "batches-list-waiting");
      await page.goto(`/tasks/issues/batches/${batchId(2)}`);
      await expect(banner(page)).toContainText("Paused by Ana Reyes");
      await expect(page.getByTestId("batch-banner-waiting")).toHaveText(
        "#421 is waiting for your approval.",
      );
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "Paused",
      );
      // Beside Resume, Open task stays secondary, and the row agrees with the sentence.
      await expect(banner(page).getByRole("button", { name: "Open task" }))
        .toHaveAttribute("data-variant", "outline");
      await expect(
        page.getByRole("listitem").filter({ hasText: "#421" }).or(
          page.locator("[data-batch-issue][data-selected]"),
        ).first(),
      ).toContainText("Waiting");
      await still(page, "batch-paused-waiting");
    });

    test("a finished batch over its spend limit says so, shows the bar full and offers another batch", async ({ page }) => {
      await batchesFixture(page, {
        batches: [batch({
          id: batchId(1),
          state: "finished",
          finishReason: "spend_exhausted",
          finishedAt: "2026-11-20T15:00:00.000Z",
          issuesDone: 3,
          elapsedSeconds: 5 * 3600,
          spentUsd: "43.5000",
          issues: [
            { position: 1, number: 412, state: "merged", costUsd: "20.0000" },
            { position: 2, number: 415, state: "merged", costUsd: "10.0000" },
            { position: 3, number: 409, state: "merged", costUsd: "13.5000" },
          ],
        })],
      });
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(banner(page)).toContainText(
        "Finished: it reached the spend limit",
      );
      await expect(banner(page)).toContainText(
        "The batch spent $43.50 of $40.",
      );
      await expect(page.getByTestId("batch-meter-spend").getByRole("meter"))
        .toHaveAttribute("aria-valuetext", "$43.50 of $40 · $3.50 over");
      await expect(
        banner(page).getByRole("button", { name: "Start another batch" }),
      )
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
      await still(page, "batch-finished");
    });

    test("a refused action because someone changed the batch says so and reads it again", async ({ page }) => {
      const { seen } = await batchesFixture(page, { conflictOnce: true });
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      const before = seen.gets;
      await page.getByRole("button", { name: "Pause" }).click();
      await expect(page.getByText("Someone already changed this batch."))
        .toBeVisible();
      await expect.poll(() => seen.gets).toBeGreaterThan(before);
    });

    test("a batch that does not exist shows the not-found banner, and a person who may only read has no buttons", async ({ page }) => {
      await batchesFixture(page, { canControl: false });
      await page.goto(`/tasks/issues/batches/${batchId(999)}`);
      await expect(page.getByText(/This batch was not found/)).toBeVisible();
      await page.goto(`/tasks/issues/batches/${batchId(1)}`);
      await expect(banner(page)).toContainText("Working on #421");
      await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    });
  });
}

test.describe("tablet: batch start", () => {
  test.use({ viewport: { width: 1100, height: 900 } });

  test("between 744px and 1279px the start form is one column no wider than 620px, and the buttons end at its edge", async ({ page }) => {
    await batchesFixture(page);
    await page.goto(`/tasks/issues/batches/new?repository=${WEB.id}`);
    const layout = page.getByTestId("batch-start-form");
    await expect(layout).toBeVisible();
    const box = (await layout.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(620.5);
    const start = (await page.getByRole("button", { name: "Start batch" })
      .boundingBox())!;
    const edge = box.x + box.width;
    expect(start.x + start.width).toBeLessThanOrEqual(edge + 0.5);
    expect(start.x + start.width).toBeGreaterThan(edge - 24);
    await still(page, "batch-new-tablet");
  });
});
