import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

const ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000e1";
const FAILURE = {
  code: "NATIVE_RUNTIME_CLOSURE_UNAVAILABLE",
  path: "/usr/bin/node",
  message: "realpath '/usr/bin/node' ENOENT",
  fixStep:
    "Install Node at /usr/bin/node, or fix the path, then restart the worker.",
  reportedAt: "2026-01-01T00:00:00.000Z",
};
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

async function open(
  page: Page,
  options: {
    path: string;
    state: "pending" | "expired";
    expiresAt: string;
    startupFailure: typeof FAILURE | null;
  },
) {
  await page.setViewportSize({ width: 1440, height: 900 });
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
    (url) => url.pathname === "/v1/worker-enrollments",
    (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill(json({
          enrollmentId: ENROLLMENT_ID,
          enrollmentToken: "fixture-setup-code-0001",
          expiresAt: options.expiresAt,
          linkCode: "ABCD-2345",
          command:
            "npx -y http://127.0.0.1/v1/worker/link.tgz link --code ABCD-2345",
          workerReleaseState: "published",
          workerRelease: "0.1.0-rc.1",
        }, 201));
      }
      return route.fulfill(json({
        items: [{
          enrollmentId: ENROLLMENT_ID,
          state: options.state,
          name: "second-ubuntu",
          os: "linux",
          architecture: "x86_64",
          capabilities: [],
          slots: 1,
          expiresAt: options.expiresAt,
          consumedAt: null,
          canceledAt: null,
          workerHostId: null,
          replacementOfId: null,
          targetWorkerHostId: null,
          version: 1,
          startupFailure: options.startupFailure,
        }],
        nextCursor: null,
      }));
    },
  );
  await page.route(
    (url) => /^\/v1\/worker-enrollments\/[0-9a-f-]{36}$/.test(url.pathname),
    (route) =>
      route.fulfill(json({
        enrollmentId: ENROLLMENT_ID,
        organizationId: MOCK_ORGANIZATION_ID,
        state: options.state,
        expiresAt: options.expiresAt,
        workerHostId: null,
        worker: null,
        version: 1,
        snapshotCursor: null,
        startupFailure: options.startupFailure,
      })),
  );
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.goto(options.path);
}

test.describe("a worker that cannot start", () => {
  test("Add a machine shows the missing path and the fix under the waiting line", async ({ page }) => {
    await open(page, {
      path: `/machines/new?finish=${ENROLLMENT_ID}`,
      state: "pending",
      expiresAt: inMinutes(10),
      startupFailure: FAILURE,
    });
    await expect(page.getByTestId("machine-add-status")).toContainText(
      "Listening for the machine…",
    );
    const line = page.getByTestId("machine-add-startup-failure");
    await expect(line).toContainText("/usr/bin/node is missing");
    await expect(line).toContainText(FAILURE.fixStep);
  });

  test("Add a machine shows no failure line when nothing was reported", async ({ page }) => {
    await open(page, {
      path: `/machines/new?finish=${ENROLLMENT_ID}`,
      state: "pending",
      expiresAt: inMinutes(10),
      startupFailure: null,
    });
    await expect(page.getByTestId("machine-add-status")).toContainText(
      "Listening for the machine…",
    );
    await expect(page.getByTestId("machine-add-startup-failure")).toHaveCount(
      0,
    );
  });

  test("a code that never connected says it expired", async ({ page }) => {
    await open(page, {
      path: `/machines/new?finish=${ENROLLMENT_ID}`,
      state: "expired",
      expiresAt: inMinutes(-5),
      startupFailure: null,
    });
    await expect(page.getByTestId("machine-add-status")).toContainText(
      "The command expired.",
    );
    await expect(page.getByText("Listening for the machine…")).toHaveCount(0);
  });

  test("Machines shows the same reason on the entry", async ({ page }) => {
    await open(page, {
      path: "/machines",
      state: "pending",
      expiresAt: inMinutes(10),
      startupFailure: FAILURE,
    });
    const line = page.getByTestId("machines-finishing-failure");
    await expect(line).toContainText("/usr/bin/node is missing");
    await expect(line).toContainText(FAILURE.fixStep);
  });
});
