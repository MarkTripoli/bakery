import { loadFailed } from "./helpers/load-failed.ts";
import { expect, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectScene } from "./helpers/scene.ts";
import { still } from "./helpers/stills.ts";
import { evaluationsFixture, IDS } from "./helpers/evaluations-fixture.ts";

registerPageHealth(test);

const run = (id: string) => "/library/evaluations/" + id;
const compare = (id: string, other: string) =>
  "/library/evaluations/" + id + "/compare?other=" + other;

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name + ": compare two evaluation runs", () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a run offers the other runs, and choosing one opens the comparison with the older run first", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(run(IDS.gaps));
      await page.getByRole("button", { name: "Compare with another run" })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Compare with another run",
      });
      await expect(dialog.getByText("On the same test cases")).toBeVisible();
      await expect(
        dialog.locator('[data-run="' + IDS.met + '"]').getByText(
          /Support questions, 5 test cases · /,
        ),
      ).toBeVisible();
      await expect(dialog.locator('[data-run="' + IDS.gaps + '"]')).toHaveCount(
        0,
      );
      await still(page, "evaluation-compare-picker");
      await dialog.getByRole("button", {
        name: "Compare with Reviewed coding, version 4",
      }).click();
      await expect(page).toHaveURL(
        new RegExp(
          "/library/evaluations/" + IDS.met + "/compare\\?other=" + IDS.gaps +
            "$",
        ),
      );
      await expect(
        page.getByRole("heading", {
          name: "Reviewed coding: version 4 and version 5",
          level: 1,
        }),
      ).toBeVisible();
    });

    test("each scorer shows both pass rates and the change, and what changed is grouped worst news first", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(compare(IDS.met, IDS.gaps));
      await expect(
        page.getByText(
          "Both measured on Support questions, 5 test cases, with the same 2 scorers",
        ),
      ).toBeVisible();
      const measures = page.getByTestId("evaluation-compare-measures");
      await expect(measures.getByText("exact-answer").first()).toBeVisible();
      await expect(measures.getByText("100% passed").first()).toBeVisible();
      await expect(measures.getByText("75% passed")).toBeVisible();
      await expect(measures.getByText("4 of 5 measured")).toBeVisible();
      await expect(measures.getByText("Down 25 points")).toBeVisible();
      await expect(measures.getByText("Up 20 points")).toBeVisible();
      await expect(
        page.getByText("A pass rate counts only results that were measured."),
      ).toBeVisible();
      const changes = page.getByTestId("evaluation-compare-changes");
      const order = await changes.locator("[data-group]").evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-group"))
      );
      expect(order).toEqual([
        "nowFailing",
        "nowPassing",
        "notMeasured",
        "stillFailing",
        "passingBoth",
      ]);
      for (
        const title of [
          "Now failing (1)",
          "Now passing (1)",
          "Not measured in one of them (1)",
        ]
      ) {
        await expect(changes.getByRole("heading", { level: 3, name: title }))
          .toBeVisible();
      }
      await expect(changes.getByText("Still failing (1)")).toBeVisible();
      await expect(changes.getByText("Passing in both (6)")).toBeVisible();
      const failing = changes.locator('[data-group="nowFailing"]');
      await expect(failing.getByText("Refund for a duplicate charge"))
        .toBeVisible();
      await expect(failing.getByText("exact-answer · Passed, then Failed"))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "evaluation-compare-ready");
    });

    test("the groups with nothing to act on are closed until opened", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(compare(IDS.met, IDS.gaps));
      const both = page.locator('[data-group="passingBoth"]');
      await expect(both.getByText("Change the delivery address")).toBeHidden();
      await both.getByText("Passing in both (6)").click();
      await expect(both.getByText("Change the delivery address").first())
        .toBeVisible();
    });

    test("a group shows ten rows and Show more reveals the rest", async ({ page }) => {
      await evaluationsFixture(page, { compare: { unchanged: true } });
      await page.goto(compare(IDS.met, IDS.gaps));
      const both = page.locator('[data-group="passingBoth"]');
      await both.getByText("Passing in both (24)").click();
      await expect(both.locator("[data-case]")).toHaveCount(10);
      await both.getByRole("button", { name: "Show 14 more" }).click();
      await expect(both.locator("[data-case]")).toHaveCount(24);
      await expect(both.getByRole("button", { name: /Show .* more/ }))
        .toHaveCount(0);
      await expect(both.locator("[data-case]").nth(10)).toBeFocused();
    });

    test("nothing changed reads No change on every scorer", async ({ page }) => {
      await evaluationsFixture(page, { compare: { unchanged: true } });
      await page.goto(compare(IDS.met, IDS.gaps));
      await expect(page.getByText("No change")).toHaveCount(2);
      await expect(page.locator('[data-group="nowFailing"]')).toHaveCount(0);
    });

    test("test cases only one run has are listed apart, with no match in the other", async ({ page }) => {
      await evaluationsFixture(page, { compare: { unmatched: true } });
      await page.goto(compare(IDS.met, IDS.gaps));
      await expect(
        page.getByText(
          "Both measured on Support questions, 5 test cases, with the same 2 scorers",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 3, name: "Only in version 4 (1)" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 3, name: "Only in version 5 (1)" }),
      ).toBeVisible();
      await expect(page.getByText(/No match in the other run\./)).toHaveCount(
        2,
      );
      await expect(page.getByText("Close an account")).toBeVisible();
      await expect(page.getByText("Move to a new plan")).toBeVisible();
      await expect(page.getByText("00000000")).toHaveCount(0);
      await still(page, "evaluation-compare-unmatched");
    });

    test("a rate that rounds to 0 or 100 is shown as 1 or 99, in the cell and in the change", async ({ page }) => {
      await evaluationsFixture(page, {
        compare: {
          measures: [
            {
              scorerId: IDS.scorerExact,
              left: { passRate: 0.996, cases: 5 },
              right: { passRate: 1, cases: 5 },
              change: 0.004,
            },
            {
              scorerId: IDS.scorerTone,
              left: { passRate: 0.004, cases: 5 },
              right: { passRate: 0, cases: 5 },
              change: -0.004,
            },
          ],
        },
      });
      await page.goto(compare(IDS.met, IDS.gaps));
      const measures = page.getByTestId("evaluation-compare-measures");
      await expect(measures.getByText("99% passed")).toBeVisible();
      await expect(measures.getByText("100% passed")).toBeVisible();
      await expect(measures.getByText("Up 1 point")).toBeVisible();
      await expect(measures.getByText("1% passed", { exact: true }))
        .toBeVisible();
      await expect(measures.getByText("0% passed", { exact: true }))
        .toBeVisible();
      await expect(measures.getByText("Down 1 point")).toBeVisible();
    });

    test("a side that measured nothing says so and shows no change", async ({ page }) => {
      await evaluationsFixture(page, {
        compare: {
          measures: [
            {
              scorerId: IDS.scorerExact,
              left: { passRate: null, cases: 0 },
              right: { passRate: 0.75, cases: 4 },
              change: null,
            },
            {
              scorerId: IDS.scorerTone,
              left: { passRate: 0.6, cases: 5 },
              right: { passRate: 0.8, cases: 5 },
              change: 0.2,
            },
          ],
        },
      });
      await page.goto(compare(IDS.met, IDS.gaps));
      const measures = page.getByTestId("evaluation-compare-measures");
      await expect(measures.getByText("Nothing measured")).toBeVisible();
      await expect(measures.getByText("No change can be shown")).toBeVisible();
      await expect(measures.getByText("Up 20 points")).toBeVisible();
    });

    test("closing the chooser with Escape or Cancel returns focus to the Compare button", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(run(IDS.gaps));
      const open = page.getByTestId("evaluation-compare-opener");
      await expect(open).toHaveAccessibleName("Compare with another run");
      const dialog = page.getByRole("dialog", {
        name: "Compare with another run",
      });
      await open.dispatchEvent("click");
      await expect(dialog).toBeVisible();
      await expect(open).not.toBeFocused();
      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
      await open.blur();
      await open.dispatchEvent("click");
      await dialog.getByRole("button", { name: "Cancel" }).last().click();
      await expect(open).toBeFocused();
    });

    test("a run that is still going says the comparison is of what is measured so far", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(compare(IDS.notMet, IDS.running));
      await expect(
        page.getByText(
          "Version 3 is still running. This compares what is measured so far.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", {
          name: "Reviewer: version 2 and version 3",
          level: 1,
        }),
      ).toBeVisible();
      await still(page, "evaluation-compare-live");
    });

    test("two different things read as two titles", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto(compare(IDS.notMet, IDS.met));
      await expect(
        page.getByRole("heading", {
          name: "Reviewer, version 2 and Reviewed coding, version 4",
          level: 1,
        }),
      ).toBeVisible();
    });

    for (
      const refusal of [
        {
          reason: "different_dataset" as const,
          text:
            "They used different test cases: Support questions and Billing questions. A change between them would mean nothing.",
        },
        {
          reason: "different_case_revision" as const,
          text: "A test case was changed between the two runs.",
        },
        {
          reason: "different_scorer_version" as const,
          text: "They used different scorers, or different revisions of one.",
        },
      ]
    ) {
      test(
        "a pair refused as " + refusal.reason +
          " says why and offers another run",
        async ({ page }) => {
          const { runs } = await evaluationsFixture(page, {
            compare: { reason: refusal.reason },
          });
          const other = runs.find((entry) => entry.id === IDS.gaps);
          if (other !== undefined) {
            Object.assign(other, { datasetName: "Billing questions" });
          }
          await page.goto(compare(IDS.met, IDS.gaps));
          const refused = page.getByTestId("evaluation-compare-refused");
          await expect(refused.getByText("These runs cannot be compared"))
            .toBeVisible();
          await expect(refused.getByText(refusal.text)).toBeVisible();
          await expect(page.getByTestId("evaluation-compare-measures"))
            .toHaveCount(0);
          if (refusal.reason === "different_dataset") {
            await page.mouse.move(700, 700);
            await still(page, "evaluation-compare-refused");
          }
          const choose = refused.getByRole("button", {
            name: "Choose another run",
          });
          await choose.click();
          const dialog = page.getByRole("dialog", {
            name: "Compare with another run",
          });
          await expect(dialog).toBeVisible();
          await dialog.getByRole("button", { name: "Cancel" }).last().click();
          await expect(choose).toBeFocused();
          await choose.click();
          await page.keyboard.press("Escape");
          await expect(choose).toBeFocused();
          await choose.click();
          await dialog.getByRole("button", {
            name: "Compare with Reviewer, version 2",
          }).click();
          await expect(page).toHaveURL(/\/compare\?other=/);
          await expect(page.getByTestId("evaluation-compare-refused"))
            .toBeVisible();
        },
      );
    }

    test("a comparison that cannot be read says so and Try again reads it again", async ({ page }) => {
      const { seen } = await evaluationsFixture(page, {
        compare: { status: 500 },
      });
      await page.goto(compare(IDS.met, IDS.gaps));
      await expect(page.getByText("These runs could not be compared."))
        .toBeVisible();
      await expectScene(
        loadFailed(page),
        "server-error",
      );
      const before = seen.filter((entry) =>
        entry.path.endsWith("/compare")
      ).length;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() =>
        seen.filter((entry) => entry.path.endsWith("/compare")).length
      )
        .toBeGreaterThan(before);
    });

    test("a run that does not exist reads as not found", async ({ page }) => {
      await evaluationsFixture(page, { getStatus: 404 });
      await page.goto(compare(IDS.met, IDS.gaps));
      await expect(page.getByText("This run was not found")).toBeVisible();
    });

    test("a comparison link with no other run reads as not found", async ({ page }) => {
      await evaluationsFixture(page);
      await page.goto("/library/evaluations/" + IDS.met + "/compare");
      await expect(page.getByText("This run was not found")).toBeVisible();
    });
  });
}
