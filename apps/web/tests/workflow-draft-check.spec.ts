import { expect, type Page, type Route, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Draft check", { activeVersionId: null });
const EDIT = `/library/workflows/${WORKFLOW.id}/edit`;
const isCheck = (url: URL) => url.pathname === "/v1/workflow-validations";

const answer = (errors: unknown[]) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({
    valid: errors.length === 0,
    errors,
    warnings: [],
    normalizedDigest: null,
  }),
});
const CLEAN = answer([]);
const ONE_PROBLEM = answer([{
  path: "",
  code: "steps_required",
  message: "x",
}]);
const TIMED_OUT = {
  status: 504,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "about:blank",
    title: "Timed out",
    status: 504,
    code: "DEPENDENCY_TIMEOUT",
  }),
};

function held() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, gate };
}

async function editor(
  page: Page,
  checker: (route: Route, call: number) => Promise<void>,
) {
  await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: [
        { id: "research", uses: "rpi.research" },
        { id: "implement", uses: "harness.implement" },
        { id: "review", uses: "review.independent" },
      ],
    }],
  });
  const calls = { count: 0 };
  await page.route(isCheck, async (route) => {
    calls.count += 1;
    await checker(route, calls.count);
  });
  await page.goto(EDIT);
  await expect(page.locator("[data-card='implement']")).toBeVisible();
  return calls;
}

const badge = (page: Page) => page.getByTestId("editor-problems");
const openPublish = async (page: Page) => {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  return page.getByRole("alertdialog");
};

test.describe("workflow editor: the draft check", () => {
  test("a late answer to an older check does not replace the newer one", async ({ page }) => {
    await page.clock.install();
    const first = held();
    const firstDone = held();
    const calls = await editor(page, async (route, call) => {
      if (call === 1) {
        await first.gate;
        await route.fulfill(ONE_PROBLEM).catch(() => {});
        firstDone.open();
        return;
      }
      await route.fulfill(CLEAN);
    });
    await expect.poll(() => calls.count).toBe(1);
    await page.locator("[data-card='review']").getByRole("button").first()
      .focus();
    await page.keyboard.press("Delete");
    await expect.poll(() => calls.count).toBe(2);
    await expect(badge(page)).toBeVisible();
    const newer = await badge(page).innerText();
    expect(newer).not.toContain("problem");
    first.open();
    await firstDone.gate;
    await page.clock.runFor(1_000);
    await expect(badge(page)).toHaveText(newer);
  });

  test("a check that fails says Not checked, and Check again checks it", async ({ page }) => {
    let fails = true;
    await editor(page, async (route) => {
      await route.fulfill(fails ? TIMED_OUT : CLEAN);
    });
    await expect(badge(page)).toHaveText("Not checked");
    fails = false;
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(badge(page)).toBeVisible();
    await expect(badge(page)).not.toHaveText("Not checked");
  });

  test("the publish dialog says when the check failed and can check again", async ({ page }) => {
    let fails = true;
    await editor(page, async (route) => {
      await route.fulfill(fails ? TIMED_OUT : CLEAN);
    });
    await expect(badge(page)).toHaveText("Not checked");
    const dialog = await openPublish(page);
    await expect(dialog).toContainText(
      "Bakery couldn't check this draft. Publishing checks it again.",
    );
    await expect(dialog).not.toContainText("No problems found.");
    await expect(dialog.getByRole("button", { name: "Publish and use" }))
      .toBeEnabled();
    fails = false;
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog).toContainText("No problems found.");
  });

  test("the publish dialog claims no problems only after the check answers", async ({ page }) => {
    const gate = held();
    await editor(page, async (route) => {
      await gate.gate;
      await route.fulfill(CLEAN).catch(() => {});
    });
    const dialog = await openPublish(page);
    await expect(dialog).toContainText("Checking for problems…");
    await expect(dialog).not.toContainText("No problems found.");
    gate.open();
    await expect(dialog).toContainText("No problems found.");
  });
  test("a recheck that fails after a problem drops the old problem and offers Check again", async ({ page }) => {
    await editor(page, async (route, call) => {
      await route.fulfill(call === 1 ? ONE_PROBLEM : TIMED_OUT);
    });
    await expect(badge(page)).toHaveText("1 problem to fix before publishing");
    await page.locator("[data-card='review']").getByRole("button").first()
      .focus();
    await page.keyboard.press("Delete");
    await expect(badge(page)).toHaveText("Not checked");
    await expect(
      page.getByTestId("editor-unchecked").getByRole("button", {
        name: "Check again",
      }),
    ).toBeVisible();
    const dialog = await openPublish(page);
    await expect(dialog).toContainText(
      "Bakery couldn't check this draft. Publishing checks it again.",
    );
    await expect(dialog.getByRole("button", { name: "Publish and use" }))
      .toBeEnabled();
  });
});
