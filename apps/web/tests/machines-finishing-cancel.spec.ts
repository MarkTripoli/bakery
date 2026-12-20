import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000f1";

const enrollment = (state: string, version: number) => ({
  enrollmentId: ENROLLMENT_ID,
  state,
  name: "waiting-box",
  os: "linux",
  architecture: "x86_64",
  capabilities: ["git", "shell", "web", "model", "claude"],
  slots: 1,
  expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
  consumedAt: null,
  canceledAt: state === "canceled" ? new Date().toISOString() : null,
  workerHostId: null,
  replacementOfId: null,
  targetWorkerHostId: null,
  version,
});

async function open(page: Page, cancelStatus: number) {
  let canceled = false;
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: "admin",
        capabilities: [],
      })),
  );
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(
    (url) => url.pathname === "/v1/worker-enrollments",
    (route) =>
      route.fulfill(json({
        items: [
          canceled ? enrollment("canceled", 2) : enrollment("pending", 1),
        ],
        nextCursor: null,
      })),
  );
  await page.route(
    (url) => url.pathname === `/v1/worker-enrollments/${ENROLLMENT_ID}`,
    (route) => {
      if (route.request().method() !== "PATCH") {
        return route.fulfill(json(enrollment("pending", 1)));
      }
      if (cancelStatus !== 200) {
        return route.fulfill({
          status: cancelStatus,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/x",
            title: "x",
            status: cancelStatus,
            code: "STATE_CONFLICT",
            retryable: false,
            detail: "The setup already finished.",
            requestId: "00000000-0000-4000-8000-00000000f002",
            traceId: "00000000000000000000000000000002",
          }),
        });
      }
      canceled = true;
      return route.fulfill(json({
        enrollmentId: ENROLLMENT_ID,
        organizationId: MOCK_ORGANIZATION_ID,
        state: "canceled",
        expiresAt: enrollment("canceled", 2).expiresAt,
        workerHostId: null,
        worker: null,
        version: 2,
        snapshotCursor: null,
      }));
    },
  );
  await page.goto("/machines");
}

test.describe("cancel a setup that is not finished", () => {
  test("the entry goes away and the page says the code no longer works", async ({ page }) => {
    await open(page, 200);
    const group = page.getByTestId("machines-finishing-setup");
    await expect(group).toContainText("waiting-box");
    await group.getByRole("button", { name: "Cancel setup of waiting-box" })
      .click();
    await expect(group.locator("[data-enrollment-id]")).toHaveCount(0);
    await expect(group.getByRole("list")).toHaveCount(0);
    await expect(group).toContainText("Its setup code no longer works.");
  });

  test("a refused cancel says why and keeps the entry", async ({ page }) => {
    await open(page, 409);
    const group = page.getByTestId("machines-finishing-setup");
    await group.getByRole("button", { name: "Cancel setup of waiting-box" })
      .click();
    await expect(group).toContainText("The setup action failed.");
    await expect(group).toContainText("The setup already finished.");
    await expect(group.locator("[data-enrollment-id]")).toHaveCount(1);
  });
});
