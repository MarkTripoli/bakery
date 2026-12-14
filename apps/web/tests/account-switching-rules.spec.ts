import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

type Rule = {
  id: string;
  behaviour: "accountSwitching";
  scope: { level: "organization" } | { level: "pipeline"; pipeline: string };
  when: string[];
  switchAccount: boolean;
  switchTo: string[];
  locked: boolean;
};
type Saved = { rules: Rule[]; version: number };
type Put = { ifMatch: string | undefined; body: { rules: Rule[] } };

const PAGE_PATH = "/settings/organization/account-switching";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const lockedStay: Rule = {
  id: "00000000-0000-4000-8000-000000000501",
  behaviour: "accountSwitching",
  scope: { level: "organization" },
  when: ["credential_invalid"],
  switchAccount: false,
  switchTo: [],
  locked: true,
};
const bugSwitches: Rule = {
  id: "00000000-0000-4000-8000-000000000502",
  behaviour: "accountSwitching",
  scope: { level: "pipeline", pipeline: "bug" },
  when: ["usage_limit_reached", "credential_invalid"],
  switchAccount: true,
  switchTo: ["organization_api_key", "requester_subscription"],
  locked: false,
};

async function mockRules(
  page: Page,
  options: {
    saved?: Saved;
    readStatus?: number;
    putReply?: (route: Route, replace: (next: Saved) => void) => unknown;
  } = {},
): Promise<Put[]> {
  let saved = options.saved ?? { rules: [], version: 0 };
  const puts: Put[] = [];
  await page.route("**/v1/account-switching-rules", (route) => {
    if (route.request().method() !== "PUT") {
      return options.readStatus === undefined
        ? route.fulfill({ json: saved })
        : route.fulfill({
          status: options.readStatus,
          contentType: "application/problem+json",
          json: {
            type: "about:blank",
            title: "REFUSED",
            status: options.readStatus,
            code: options.readStatus === 403
              ? "AUTH_FORBIDDEN"
              : "INTERNAL_ERROR",
            detail: "The server refused the request.",
            retryable: false,
            requestId: "00000000-0000-4000-8000-0000000000e1",
            traceId: "00000000-0000-4000-8000-0000000000e2",
          },
        });
    }
    const body = route.request().postDataJSON() as Put["body"];
    puts.push({ ifMatch: route.request().headers()["if-match"], body });
    if (options.putReply) {
      return options.putReply(route, (next) => saved = next);
    }
    saved = { rules: body.rules, version: saved.version + 1 };
    return route.fulfill({ json: saved });
  });
  return puts;
}

const mockRole = (page: Page, role: "developer" | "guest") =>
  page.route("**/v1/organizations", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        items: [{
          id: MOCK_ORGANIZATION_ID,
          name: "Fixture Org",
          slug: "fixture-org",
          logo: null,
          defaultLocale: null,
          metadata: {},
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
          role,
        }],
        nextCursor: null,
      },
    });
  });

const save = (page: Page) => page.getByRole("button", { name: "Save rules" });
const addRule = (page: Page) =>
  page.getByRole("button", { name: "Add a rule" });
const dialog = (page: Page) => page.getByRole("dialog");
const rows = (page: Page) => page.getByTestId("account-switching-rule");
const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  );

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

test("with no rules the page says Bakery never switches accounts (#1524)", async ({ page }) => {
  await mockRules(page);
  await page.goto(PAGE_PATH);
  await expect(page.getByRole("heading", { name: "Account switching" }))
    .toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Bakery never switches accounts" }),
  ).toBeVisible();
  await expect(
    page.getByText("With no rules, a task stays on the account it started on."),
  ).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(
    page.getByRole("link", { name: "Account switching" }),
  ).toHaveAttribute("aria-current", "page");
  expect(await noHorizontalOverflow(page)).toBe(true);
  await still(page, "account-switching-empty");
  const axe = await new AxeBuilder({ page }).include("main").analyze();
  expect(axe.violations).toEqual([]);
});

test("an administrator adds a rule and saves it (#1524)", async ({ page }) => {
  const puts = await mockRules(page);
  await page.goto(PAGE_PATH);
  await addRule(page).click();
  await expect(dialog(page).getByRole("heading", { name: "Add a rule" }))
    .toBeVisible();
  await expect(
    dialog(page).getByRole("checkbox", { name: "reaches its usage limit" }),
  ).toBeChecked();
  await dialog(page).getByRole("checkbox", { name: "is rate limited" })
    .check();
  await dialog(page).getByRole("combobox", { name: "Then" }).selectOption(
    "organizationThenRequester",
  );
  await dialog(page).getByRole("checkbox", { name: "Lock this rule" }).check();
  await still(page, "account-switching-dialog");
  const axe = await new AxeBuilder({ page }).include("[role=dialog]")
    .analyze();
  expect(axe.violations).toEqual([]);
  await dialog(page).getByRole("button", { name: "Add rule" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(rows(page)).toHaveText([
    /When the account reaches its usage limit or is rate limited, switch to an organization API key, then the requester’s own subscription\./,
  ]);
  await expect(rows(page).getByText("Locked", { exact: true })).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  expect(puts).toEqual([]);
  await save(page).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  expect(puts).toEqual([{
    ifMatch: undefined,
    body: {
      rules: [{
        id: expect.stringMatching(UUID),
        behaviour: "accountSwitching",
        scope: { level: "organization" },
        when: ["usage_limit_reached", "rate_limited"],
        switchAccount: true,
        switchTo: ["organization_api_key", "requester_subscription"],
        locked: true,
      }],
    },
  }]);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
});

test("a pipeline rule needs its pipeline and one condition before it is added (#1524)", async ({ page }) => {
  const puts = await mockRules(page, {
    saved: { rules: [lockedStay], version: 4 },
  });
  await page.goto(PAGE_PATH);
  await addRule(page).click();
  await dialog(page).getByRole("combobox", { name: "Applies to" })
    .selectOption("pipeline");
  await expect(dialog(page).getByRole("checkbox", { name: "Lock this rule" }))
    .toHaveCount(0);
  await dialog(page).getByRole("checkbox", { name: "reaches its usage limit" })
    .uncheck();
  await dialog(page).getByRole("button", { name: "Add rule" }).click();
  await expect(dialog(page).getByText("Choose at least one.")).toBeVisible();
  await expect(
    dialog(page).getByText("Name the pipeline, such as bug or feature."),
  ).toBeVisible();
  await dialog(page).getByRole("textbox", { name: "Pipeline" }).fill("bug");
  await dialog(page).getByRole("checkbox", { name: "has its sign-in rejected" })
    .check();
  await dialog(page).getByRole("button", { name: "Add rule" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1).getByText("Pipeline: bug")).toBeVisible();
  await expect(rows(page).nth(1).getByTestId("account-switching-set-aside"))
    .toHaveText(
      "A locked organization rule decides instead when the account has its sign-in rejected.",
    );
  await save(page).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(puts.map((put) => put.ifMatch)).toEqual(['"4"']);
  expect(puts[0]?.body.rules[1]).toMatchObject({
    scope: { level: "pipeline", pipeline: "bug" },
    when: ["credential_invalid"],
    switchTo: ["organization_api_key"],
    locked: false,
  });
});

test("an administrator edits one rule and removes another (#1524)", async ({ page }) => {
  const puts = await mockRules(page, {
    saved: { rules: [lockedStay, bugSwitches], version: 2 },
  });
  await page.goto(PAGE_PATH);
  await expect(rows(page)).toHaveCount(2);
  await still(page, "account-switching-rules");
  await rows(page).nth(1).getByRole("button", { name: /^Edit rule: / })
    .click();
  await expect(dialog(page).getByRole("heading", { name: "Edit rule" }))
    .toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: "Pipeline" }))
    .toHaveValue("bug");
  await dialog(page).getByRole("combobox", { name: "Then" }).selectOption(
    "stay",
  );
  await dialog(page).getByRole("button", { name: "Update rule" }).click();
  await expect(rows(page).nth(1)).toContainText("stay on it and wait.");
  await rows(page).nth(0).getByRole("button", { name: /^Remove rule: / })
    .click();
  await expect(rows(page)).toHaveCount(1);
  await save(page).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(puts).toEqual([{
    ifMatch: '"2"',
    body: {
      rules: [{ ...bugSwitches, switchAccount: false, switchTo: [] }],
    },
  }]);
});

test("a developer reads the rules and is told only an Admin can change them (#1524)", async ({ page }) => {
  await mockRole(page, "developer");
  await mockRules(page, {
    saved: { rules: [lockedStay, bugSwitches], version: 2 },
  });
  await page.goto(PAGE_PATH);
  await expect(page.getByTestId("account-switching-read-only")).toHaveText(
    "Only an organization Admin can change these rules.",
  );
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("button", { name: /rule/i })).toHaveCount(0);
  await still(page, "account-switching-read-only");
  const axe = await new AxeBuilder({ page }).include("main").analyze();
  expect(axe.violations).toEqual([]);
});

test("a guest is told the rules are not theirs to see (#1524)", async ({ page }) => {
  await mockRole(page, "guest");
  await mockRules(page, { readStatus: 403 });
  await page.goto(PAGE_PATH);
  await expect(page.getByTestId("account-switching-forbidden")).toContainText(
    "You can’t see these rules",
  );
  await expect(rows(page)).toHaveCount(0);
});

test("a failed read offers another try (#1524)", async ({ page }) => {
  await mockRules(page, { readStatus: 500 });
  await page.goto(PAGE_PATH);
  await expect(page.getByTestId("account-switching-load-error")).toContainText(
    "We couldn’t load the rules",
  );
  await page.unroute("**/v1/account-switching-rules");
  await mockRules(page, { saved: { rules: [lockedStay], version: 1 } });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(rows(page)).toHaveCount(1);
});

test("a save after someone else's keeps the draft and offers a reload (#1524)", async ({ page }) => {
  const puts = await mockRules(page, {
    saved: { rules: [lockedStay], version: 1 },
    putReply: (route, replace) => {
      replace({ rules: [lockedStay, bugSwitches], version: 2 });
      return route.fulfill({
        status: 412,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "PRECONDITION_FAILED",
          status: 412,
          code: "PRECONDITION_FAILED",
          detail: "The server refused the request.",
          retryable: false,
          requestId: "00000000-0000-4000-8000-0000000000e1",
          traceId: "00000000-0000-4000-8000-0000000000e2",
        },
      });
    },
  });
  await page.goto(PAGE_PATH);
  await rows(page).nth(0).getByRole("button", { name: /^Remove rule: / })
    .click();
  await save(page).click();
  await expect(page.getByTestId("account-switching-changed")).toContainText(
    "These rules changed since you opened them",
  );
  await expect(
    page.getByRole("heading", { name: "Bakery never switches accounts" }),
  ).toBeVisible();
  await expect(save(page)).toBeDisabled();
  expect(puts).toHaveLength(1);
  await still(page, "account-switching-changed");
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId("account-switching-changed")).toHaveCount(0);
});
