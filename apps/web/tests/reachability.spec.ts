import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import {
  readRouteCoverage,
  routedCases,
  type RoutedCase,
} from "./helpers/route-coverage.ts";
import { formatViolations, sweepReachability } from "./helpers/reachability.ts";
import { SCENES } from "./helpers/reachability-scenes.ts";

registerPageHealth(test);

const ROUTE_CASES: readonly RoutedCase[] = JSON.parse(
  readFileSync(
    new URL("./helpers/route-matrix-cases.json", import.meta.url),
    "utf8",
  ),
);
const UPDATE_COMMAND =
  "BAKERY_UPDATE_ROUTE_MATRIX=1 pnpm --dir apps/web exec playwright test shell.spec.ts --project=desktop --workers=1 -g 'manifest route matrix phone route manifest matches the running app'";

const SIZES = [
  { name: "laptop", width: 1280, height: 720 },
  { name: "phone", width: 390, height: 844 },
] as const;
const SCHEMES = ["light", "dark"] as const;
const AUTH_CARD_ROUTE = /^fixture-auth:/;
const CASE_BUDGET_MS = laneBudgetMs(60_000);
const LOADING_ROUTE = /(?:^|[:-])loading$/;

async function awaitRendered(page: Page, route: RoutedCase): Promise<void> {
  await firstRender(() => page.goto(route.path), async (timeout) => {
    if (LOADING_ROUTE.test(route.id)) {
      await expect(
        page.locator("main h1").or(
          page.locator("main").getByRole("status", { name: /loading/i }),
        ).first(),
      ).toBeVisible({ timeout });
      return;
    }
    await expect(page.locator("main h1")).toHaveCount(1, { timeout });
  });
}

test.use({ reducedMotion: "reduce" });

test("the swept routes are the routes the router declares", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.goto("/");
  const coverage = await readRouteCoverage(page);
  expect(
    routedCases(coverage),
    "regenerate with: " + UPDATE_COMMAND,
  ).toEqual(ROUTE_CASES);
  const routeIds = new Set(coverage.routes.map((route) => route.id));
  for (const scene of SCENES) {
    expect(routeIds.has(scene.routeId), scene.id).toBe(true);
  }
});

for (const size of SIZES) {
  const routes = size.name === "phone"
    ? ROUTE_CASES
    : ROUTE_CASES.filter((route) => !AUTH_CARD_ROUTE.test(route.id));
  for (const route of routes) {
    test(
      "every control is reachable on " + route.id + " at " + size.name,
      async ({ page }) => {
        test.setTimeout(CASE_BUDGET_MS);
        await mockAuthenticatedSession(page);
        await page.setViewportSize(size);
        await awaitRendered(page, route);
        expect(formatViolations(await sweepReachability(page))).toBe("");
      },
    );
  }

  for (const scheme of SCHEMES) {
    for (const scene of SCENES) {
      test(
        "every control is reachable in the " + scene.id + " at " + size.name +
          " in " + scheme,
        async ({ page }) => {
          test.setTimeout(CASE_BUDGET_MS);
          await page.emulateMedia({ colorScheme: scheme });
          await mockAuthenticatedSession(page);
          await scene.arrange(page);
          await page.setViewportSize(size);
          await firstRender(() => page.goto(scene.path), async (timeout) => {
            await expect(page.locator("main h1")).toHaveCount(1, { timeout });
          });
          await scene.reveal(page);
          expect(formatViolations(await sweepReachability(page))).toBe("");
        },
      );
    }
  }
}
