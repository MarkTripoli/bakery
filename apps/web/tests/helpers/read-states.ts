import { expect, type Page } from "@playwright/test";
import { still } from "./stills.ts";

export async function stillReadStates(
  page: Page,
  name: string,
  read: {
    readonly path: string;
    readonly endpoint: string;
    readonly failed: string;
    readonly refused: string;
  },
): Promise<void> {
  let answer: "held" | 403 | 503 = "held";
  await page.route(
    (url) => url.pathname === read.endpoint,
    async (route) => {
      if (answer === "held") return;
      await route.fulfill({
        status: answer,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Request refused",
          status: answer,
          code: answer === 403 ? "AUTH_FORBIDDEN" : "DEPENDENCY_UNAVAILABLE",
          traceId: "00000000-0000-4000-8000-0000000000e2",
          retryable: false,
        }),
      });
    },
  );
  await page.goto(read.path);
  await expect(
    page.locator(".ui-skeleton:visible, [data-slot='skeleton']:visible").or(
      page.getByRole("status").filter({ hasText: /^Loading/ }),
    ).first(),
  ).toBeVisible();
  await still(page, `${name}-loading`);
  answer = 503;
  await page.goto(read.path);
  await expect(page.getByText(read.failed)).toBeVisible();
  await still(page, `${name}-load-failed`);
  answer = 403;
  await page.goto(read.path);
  await expect(page.getByText(read.refused)).toBeVisible();
  await still(page, `${name}-refused`);
}
