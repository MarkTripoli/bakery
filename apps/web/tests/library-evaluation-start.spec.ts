import { expect, type Page, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import {
  evaluationsFixture,
  type EvaluationsOptions,
  IDS,
} from "./helpers/evaluations-fixture.ts";

registerPageHealth(test);

const TAB = "/library?tab=evaluations";

async function openDialog(page: Page, options: EvaluationsOptions = {}) {
  const fixture = await evaluationsFixture(page, options);
  await page.goto(TAB);
  await page.getByRole("button", { name: "Start a run" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a run" });
  await expect(dialog.getByRole("combobox", { name: /What to measure/ }))
    .toBeVisible();
  return { fixture, dialog };
}

async function fillValid(dialog: ReturnType<Page["getByRole"]>) {
  await dialog.getByRole("combobox", { name: /What to measure/ }).selectOption({
    label: "Reviewed coding · workflow",
  });
  await dialog.getByRole("combobox", { name: /Version/ }).selectOption({
    label: "Version 6",
  });
  await dialog.getByRole("combobox", { name: /Test cases/ }).selectOption({
    label: "Support questions · 5 test cases · fixed on Nov 20, 2026",
  });
  await dialog.getByRole("checkbox", { name: "exact-answer" }).check();
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name + ": start an evaluation run", () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a person who may write runs sees Start a run, a viewer does not", async ({ page }) => {
      await evaluationsFixture(page, { viewer: true });
      await page.goto(TAB);
      await expect(page.getByTestId("library-evaluations")).toBeVisible();
      await expect(page.getByRole("button", { name: "Start a run" }))
        .toHaveCount(0);
    });

    test("pressing Start run with nothing chosen says what is missing and sends nothing", async ({ page }) => {
      const { fixture, dialog } = await openDialog(page);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(dialog.getByText("Choose what to measure.")).toBeVisible();
      await expect(dialog.getByText("Choose a set of test cases."))
        .toBeVisible();
      await expect(dialog.getByText("Choose at least one scorer."))
        .toBeVisible();
      await still(page, "evaluation-start-errors");
      expect(fixture.seen.filter((entry) => entry.method === "POST"))
        .toHaveLength(0);
    });

    test("the version list holds published versions only, newest first", async ({ page }) => {
      const { dialog } = await openDialog(page);
      await dialog.getByRole("combobox", { name: /What to measure/ })
        .selectOption({ label: "Reviewed coding · workflow" });
      const options = await dialog.getByRole("combobox", { name: /Version/ })
        .locator("option").allTextContents();
      expect(options).toEqual(["Choose a version", "Version 6", "Version 5"]);
    });

    test("the older-version switch keeps its label beside it, and the chosen set's whole name shows under the field on a phone only", async ({ page }) => {
      const { dialog } = await openDialog(page);
      const beside = await dialog.getByRole("switch", {
        name: "Also measure an older version, to compare",
      }).evaluate((input) => {
        const label = input.closest("label");
        const text = [...(label?.childNodes ?? [])].find((node) =>
          node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
        );
        if (!text) return false;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect().top <
          input.getBoundingClientRect().bottom;
      });
      expect(beside).toBe(true);
      await dialog.getByRole("combobox", { name: /Test cases/ })
        .selectOption({ index: 1 });
      const name = dialog.getByTestId("evaluation-start-set-name");
      if (viewport.name === "phone") {
        await expect(name).toHaveText(
          "Support questions · 5 test cases · fixed on Nov 20, 2026",
        );
      } else {
        await expect(name).toHaveCount(0);
      }
    });

    test("a scorer read by a model, a check that is turned off, and an older version are shown disabled with the reason", async ({ page }) => {
      const { dialog } = await openDialog(page);
      await expect(dialog.getByRole("checkbox", { name: "polite-tone" }))
        .toBeDisabled();
      await expect(
        dialog.getByText("Read by a model. Bakery cannot run these yet."),
      ).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "length-limit" }))
        .toBeDisabled();
      await expect(
        dialog.getByText("Turned off. It cannot be used in a new run."),
      ).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "exact-answer" }))
        .toBeEnabled();
      await expect(
        dialog.getByRole("switch", {
          name: "Also measure an older version, to compare",
        }),
      ).toBeDisabled();
      await expect(
        dialog.getByText(
          "Not available yet. Start a run on each version, then compare the two runs.",
        ),
      ).toBeVisible();
    });

    test("the summary counts the measurements and leaves out a factor of one", async ({ page }) => {
      const { dialog } = await openDialog(page);
      await fillValid(dialog);
      const summary = dialog.getByTestId("evaluation-start-summary");
      await expect(summary).toHaveText(
        "This run makes 5 measurements: 5 test cases.",
      );
      await dialog.getByText("More options").click();
      await dialog.getByLabel("Repeats").fill("3");
      await expect(summary).toHaveText(
        "This run makes 15 measurements: 5 test cases × 3 repeats.",
      );
      await still(page, "evaluation-start-filled");
    });

    test("Start run creates the run, measures it, and opens its page", async ({ page }) => {
      const { fixture, dialog } = await openDialog(page);
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      await expect(page.getByTestId("evaluation-page")).toBeVisible();
      await expect(page.getByTestId("evaluation-measuring")).toHaveCount(0);
      const posts = fixture.seen.filter((entry) => entry.method === "POST");
      expect(posts.map((entry) => entry.path.replace(/[0-9a-f-]{36}/, "{id}")))
        .toEqual([
          "/v1/evaluation-batches",
          "/v1/evaluation-batches/{id}/run",
        ]);
      expect(posts[0].body).toEqual({
        datasetId: IDS.dataset,
        candidate: { kind: "workflowVersion", id: IDS.workflow, version: 6 },
        scorerIds: [IDS.scorerExact],
        requireAllPassed: true,
        repetitions: 1,
      });
      expect(posts[0].idempotencyKey).not.toBeNull();
      expect(posts[1].idempotencyKey).not.toBeNull();
      expect(posts[1].idempotencyKey).not.toEqual(posts[0].idempotencyKey);
    });

    test("a share of results can gate the run, and a bad share is refused before anything is sent", async ({ page }) => {
      const { fixture, dialog } = await openDialog(page);
      await fillValid(dialog);
      await dialog.getByRole("radio", {
        name: "Only a share of results must pass",
      })
        .check();
      await dialog.getByLabel("Share that must pass, in percent").fill("150");
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(dialog.getByText("Enter a whole number from 1 to 100."))
        .toBeVisible();
      expect(fixture.seen.filter((entry) => entry.method === "POST"))
        .toHaveLength(0);
      await dialog.getByLabel("Share that must pass, in percent").fill("80");
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      const created = fixture.seen.find((entry) =>
        entry.method === "POST" && entry.path === "/v1/evaluation-batches"
      );
      expect(created?.body).toMatchObject({
        minPassRate: 0.8,
        requireAllPassed: false,
      });
    });

    test("a run too large to hold is explained under the summary and the dialog stays open", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: {
          createFails: {
            status: 422,
            code: "UNPROCESSABLE",
            issues: [{
              path: "/datasetId",
              code: "batch_too_large",
              message: "batch_too_large",
            }],
          },
        },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(
        dialog.getByText(
          "That is more than one run can hold. Choose fewer scorers or repeats, or a smaller set.",
        ),
      ).toBeVisible();
      await expect(dialog).toBeVisible();
    });

    test("a scorer turned off just now is explained and the choice is cleared", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: {
          createFails: {
            status: 422,
            code: "UNPROCESSABLE",
            issues: [{
              path: "/scorerIds",
              code: "scorer_disabled",
              message: "scorer_disabled",
            }],
          },
        },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(
        dialog.getByText(
          "A scorer you chose was turned off just now. Choose again.",
        ),
      ).toBeVisible();
      await expect(dialog.getByRole("checkbox", { name: "exact-answer" }))
        .not.toBeChecked();
    });

    test("a set of test cases that no longer exists is explained under the field", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: {
          createFails: { status: 404, code: "RESOURCE_NOT_FOUND" },
          lostAfterRefusal: "dataset",
        },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(dialog.getByText("That set of test cases no longer exists."))
        .toBeVisible();
    });

    test("a scorer that no longer exists is explained under Scorers, not under the test cases", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: {
          createFails: { status: 404, code: "RESOURCE_NOT_FOUND" },
          lostAfterRefusal: "scorer",
        },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(
        dialog.getByText(
          "A scorer you chose was deleted just now. Choose again.",
        ),
      ).toBeVisible();
      await expect(dialog.getByText("That set of test cases no longer exists."))
        .toHaveCount(0);
      await expect(dialog.getByRole("combobox", { name: /Test cases/ }))
        .toHaveValue(IDS.dataset);
      await still(page, "evaluation-start-scorer-gone");
    });

    test("a version that cannot be measured is explained under Version", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: {
          createFails: {
            status: 422,
            code: "UNPROCESSABLE",
            issues: [{
              path: "/candidate",
              code: "not_published",
              message: "not_published",
            }],
          },
        },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(
        dialog.getByText("That version cannot be measured. Choose another."),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          "The run was not started. Nothing changed. Try again.",
        ),
      ).toHaveCount(0);
    });

    test("a list cut short says so", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: { moreSetsThanListed: true },
      });
      await expect(
        dialog.getByText(
          "Only the first test-case sets and scorers are listed. Some may be missing.",
        ),
      ).toBeVisible();
    });

    test("with every error showing, the footer can still be scrolled to and pressed", async ({ page }) => {
      const { dialog } = await openDialog(page, {});
      await dialog.getByRole("button", { name: "Start run" }).click();
      const start = dialog.getByRole("button", { name: "Start run" });
      await start.scrollIntoViewIfNeeded();
      await expect(start).toBeInViewport();
      await still(page, "evaluation-start-errors-scrolled");
    });

    test("any other refusal says nothing changed and the same press can be tried again", async ({ page }) => {
      const { fixture, dialog } = await openDialog(page, {
        start: { createFails: { status: 500, code: "SERVER_ERROR" } },
      });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(
        dialog.getByText(
          "The run was not started. Nothing changed. Try again.",
        ),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect.poll(() =>
        fixture.seen.filter((entry) => entry.method === "POST").length
      ).toBe(2);
      const keys = fixture.seen.filter((entry) => entry.method === "POST")
        .map((entry) => entry.idempotencyKey);
      expect(keys[0]).toEqual(keys[1]);
    });

    test("with no test case set and no check, the dialog says so and Start run explains on press", async ({ page }) => {
      const { dialog } = await openDialog(page, {
        start: { noDatasets: true, noChecks: true },
      });
      await expect(
        dialog.getByText(
          "There are no test case sets yet. They are made through the API today.",
        ),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          "There are no checks yet. They are made through the API today.",
        ),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(dialog.getByText("There are no checks to choose."))
        .toBeVisible();
      await still(page, "evaluation-start-empty");
    });

    test("when measuring did not start, the run page says so and Start measuring finishes it", async ({ page }) => {
      const { dialog } = await openDialog(page, { start: { runFails: true } });
      await fillValid(dialog);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      const notice = page.getByTestId("evaluation-measuring");
      await expect(notice.getByText("This run has not started measuring."))
        .toBeVisible();
      await still(page, "evaluation-not-started");
      await notice.getByRole("button", { name: "Start measuring" }).click();
      await expect(page.getByTestId("evaluation-measuring")).toHaveCount(0);
    });

    test("a run measured only in part offers the next batch", async ({ page }) => {
      const { dialog } = await openDialog(page, { start: { runLimit: 6 } });
      await fillValid(dialog);
      await dialog.getByText("More options").click();
      await dialog.getByLabel("Repeats").fill("2");
      await dialog.getByRole("button", { name: "Start run" }).click();
      const notice = page.getByTestId("evaluation-measuring");
      await expect(
        notice.getByText(
          "6 of 10 measured. Bakery measures up to 2,000 at a time.",
        ),
      ).toBeVisible();
      await still(page, "evaluation-measure-next");
      await notice.getByRole("button", { name: "Measure the next 4" }).click();
      await expect(page.getByTestId("evaluation-measuring")).toHaveCount(0);
    });

    test("a waiting run says Bakery cannot run a scorer read by a model, and not that it is not run yet", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto("/library/evaluations/" + IDS.queued);
      const results = page.getByTestId("evaluation-results");
      await expect(
        results.getByText(
          "polite-tone: Not run: Bakery cannot run scorers read by a model yet.",
        ).first(),
      ).toBeVisible();
      await expect(results.getByText("polite-tone: Not run yet")).toHaveCount(
        0,
      );
      await expect(results.getByText("exact-answer: Not run yet").first())
        .toBeVisible();
    });

    test("Run again opens the dialog filled in from the run, and starts a new run with the same inputs", async ({ page }) => {
      const fixture = await evaluationsFixture(page, { repeatRun: true });
      await page.goto("/library/evaluations/" + IDS.again);
      await page.getByRole("button", { name: "Run again" }).click();
      const dialog = page.getByRole("dialog", { name: "Start a run" });
      await expect(dialog.getByRole("combobox", { name: /What to measure/ }))
        .toHaveValue("workflow:" + IDS.workflow);
      await expect(dialog.getByRole("combobox", { name: /Version/ }))
        .toHaveValue("5");
      await expect(dialog.getByRole("combobox", { name: /Test cases/ }))
        .toHaveValue(IDS.dataset);
      await expect(dialog.getByRole("checkbox", { name: "exact-answer" }))
        .toBeChecked();
      await expect(
        dialog.getByRole("radio", {
          name: "Only a share of results must pass",
        }),
      ).toBeChecked();
      await expect(dialog.getByLabel("Share that must pass, in percent"))
        .toHaveValue("70");
      await expect(dialog.getByLabel("Repeats")).toHaveValue("3");
      await expect(dialog.getByLabel("Stop at, in US dollars")).toHaveValue(
        "12.5",
      );
      await expect(dialog.getByTestId("evaluation-start-summary")).toHaveText(
        "This run makes 15 measurements: 5 test cases × 3 repeats.",
      );
      await still(page, "evaluation-run-again");
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      await expect(page.getByTestId("evaluation-page")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const created = fixture.seen.find((entry) =>
        entry.method === "POST" && entry.path === "/v1/evaluation-batches"
      );
      expect(created?.body).toEqual({
        datasetId: IDS.dataset,
        candidate: { kind: "workflowVersion", id: IDS.workflow, version: 5 },
        scorerIds: [IDS.scorerExact],
        requireAllPassed: false,
        minPassRate: 0.7,
        repetitions: 3,
        budgetLimitUsd: "12.5",
      });
    });

    test("without spend limits Run again asks for no amount and sends none", async ({ page }) => {
      const fixture = await evaluationsFixture(page, {
        repeatRun: true,
        spendLimits: false,
      });
      await page.goto("/library/evaluations/" + IDS.again);
      await page.getByRole("button", { name: "Run again" }).click();
      const dialog = page.getByRole("dialog", { name: "Start a run" });
      await expect(dialog.getByLabel("Repeats")).toHaveValue("3");
      await expect(dialog.getByLabel("Stop at, in US dollars")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const created = fixture.seen.find((entry) =>
        entry.method === "POST" && entry.path === "/v1/evaluation-batches"
      );
      expect(created?.body).not.toHaveProperty("budgetLimitUsd");
    });

    test("Back from the new run returns to the first run without reopening the dialog", async ({ page }) => {
      await evaluationsFixture(page, { repeatRun: true });
      await page.goto("/library/evaluations/" + IDS.again);
      await page.getByRole("button", { name: "Run again" }).click();
      await page.getByRole("dialog", { name: "Start a run" })
        .getByRole("button", { name: "Start run" }).click();
      await expect(page).toHaveURL(/\/library\/evaluations\/[0-9a-f-]+$/);
      await expect(page).not.toHaveURL(new RegExp(IDS.again));
      await expect(page.getByTestId("evaluation-page")).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(IDS.again + "$"));
      await expect(page.getByTestId("evaluation-page")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("Run again drops a scorer Bakery cannot run, and Cancel returns focus to the button", async ({ page }) => {
      await evaluationsFixture(page, { costRuns: true });
      await page.goto("/library/evaluations/" + IDS.sampled);
      const opener = page.getByRole("button", { name: "Run again" });
      await opener.click();
      const dialog = page.getByRole("dialog", { name: "Start a run" });
      await expect(dialog.getByRole("checkbox", { name: "exact-answer" }))
        .toBeChecked();
      await expect(dialog.getByRole("checkbox", { name: "polite-tone" }))
        .not.toBeChecked();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    });

    test("Run again with a set that no longer exists leaves it empty and says so on press", async ({ page }) => {
      const fixture = await evaluationsFixture(page, {
        repeatRun: true,
        start: { noDatasets: true },
      });
      await page.goto("/library/evaluations/" + IDS.again);
      await page.getByRole("button", { name: "Run again" }).click();
      const dialog = page.getByRole("dialog", { name: "Start a run" });
      await dialog.getByRole("button", { name: "Start run" }).click();
      await expect(dialog.getByText("Choose a set of test cases."))
        .toBeVisible();
      expect(fixture.seen.filter((entry) => entry.method === "POST"))
        .toHaveLength(0);
    });

    test("a person who may not write runs has no Run again", async ({ page }) => {
      await evaluationsFixture(page, { viewer: true });
      await page.goto("/library/evaluations/" + IDS.met);
      await expect(page.getByTestId("evaluation-page")).toBeVisible();
      await expect(page.getByRole("button", { name: "Run again" })).toHaveCount(
        0,
      );
    });

    test("a person who may not write runs is told who can start a waiting run", async ({ page }) => {
      await evaluationsFixture(page, { viewer: true });
      await page.goto("/library/evaluations/" + IDS.queued);
      const notice = page.getByTestId("evaluation-measuring");
      await expect(notice.getByText("This run has not started measuring."))
        .toBeVisible();
      await expect(
        notice.getByText("Someone who can start runs must start it."),
      ).toBeVisible();
      await expect(notice.getByRole("button")).toHaveCount(0);
    });
  });
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name + ": built-in workflows", () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("each is offered once by its plain name, and copies keep their own", async ({ page }) => {
      await evaluationsFixture(page);
      const origin = (kind: string, catalogKey: string | null) => ({
        kind,
        catalogKey,
        catalogVersion: catalogKey === null ? null : 1,
        sourceWorkflowId: null,
        sourceVersionId: null,
        sourceDigest: null,
      });
      const row = (
        n: number,
        name: string,
        kind: string,
        catalogKey: string | null,
      ) => ({
        id: `00000000-0000-4000-8000-0000000009${n}`,
        slug: catalogKey === null ? `workflow-${n}` : `preset:${catalogKey}`,
        name,
        description: "A workflow.",
        activeVersionId: null,
        enabled: true,
        createdAt: "2026-11-20T12:00:00.000Z",
        updatedAt: "2026-11-20T12:00:00.000Z",
        version: 1,
        origin: origin(kind, catalogKey),
      });
      await page.route(
        (url) => url.pathname === "/v1/workflows",
        (route) =>
          route.fulfill({
            json: {
              items: [
                row(11, "content-factory", "catalog", "content-factory"),
                row(12, "fixed-coding", "catalog", "fixed-coding"),
                row(13, "Release notes copy", "copy", "content-factory"),
              ],
              nextCursor: null,
            },
          }),
      );
      await page.goto(TAB);
      await page.getByRole("button", { name: "Start a run" }).click();
      const subjects = page.getByRole("dialog", { name: "Start a run" })
        .getByRole("combobox", { name: /What to measure/ });
      await expect(subjects.locator("option", { hasText: "Written content" }))
        .toHaveCount(1);
      const options = await subjects.locator("option").allTextContents();
      expect(options.filter((option) => option.endsWith("· workflow"))).toEqual(
        [
          "Written content · workflow",
          "Fixed coding · workflow",
          "Release notes copy · workflow",
        ],
      );
      expect(options.join("\n")).not.toContain("content-factory");
      await subjects.selectOption({ label: "Written content · workflow" });
      await still(page, "evaluation-start-built-ins");
    });

    test("a run of one is titled by the plain name", async ({ page }) => {
      const { runs } = await evaluationsFixture(page);
      for (const run of runs) {
        Object.assign(run, {
          candidateDefinition: {
            definitionId: IDS.workflow,
            name: "content-factory",
            catalogKey: "content-factory",
          },
        });
      }
      await page.goto(TAB);
      const list = page.getByTestId("library-evaluations");
      await expect(list.getByText(/^Written content/).first()).toBeVisible();
      await expect(list).not.toContainText("content-factory");
      await still(page, "evaluation-list-built-in");
    });
  });
}
