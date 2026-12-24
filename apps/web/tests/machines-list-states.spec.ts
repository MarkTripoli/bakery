import { loadFailed } from "./helpers/load-failed.ts";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import { shot } from "./helpers/real-api.ts";
import { expectScene } from "./helpers/scene.ts";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { componentsRouteFor } from "./helpers/machine-components.ts";

// #70: the Machines list shows each machine as one badge, one line and one
// button, whatever the server reports along its other dimensions.

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

let sequence = 0;
function machine(name: string, over: Record<string, unknown> = {}) {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-0000000001${
      String(sequence).padStart(2, "0")
    }`,
    principalId: "00000000-0000-4000-8000-0000000000b0",
    name,
    os: "linux",
    architecture: "x86_64",
    capabilities: ["claude", "codex", "git", "model"],
    toolchainVersions: {},
    slots: 2,
    status: "online",
    desiredMode: "accepting",
    connectivity: "online",
    readiness: "ready",
    readinessReason: null,
    failedCheckIds: [],
    lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
    activeAttemptCount: 0,
    credentialGeneration: 1,
    archivedAt: null,
    cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    ...over,
  };
}

const FLEET = [
  machine("build-linux-01"),
  machine("build-mac-01", {
    os: "macos",
    capabilities: ["claude", "pi"],
    slots: 1,
  }),
  machine("ci-linux-02", {
    readiness: "needs_attention",
    readinessReason: "check_failed",
    failedCheckIds: ["disk_threshold", "capability:model"],
  }),
  machine("ci-linux-03", { connectivity: "stale" }),
  machine("ci-linux-04", { connectivity: "offline" }),
  machine("spare-linux-05", { desiredMode: "paused", status: "offline" }),
  machine("spare-linux-06", { desiredMode: "draining", status: "draining" }),
  machine("new-linux-07", { readiness: "checking" }),
  machine("old-mac-08", {
    os: "macos",
    desiredMode: "revoked",
    status: "revoked",
    connectivity: "offline",
    readiness: "needs_attention",
    readinessReason: "revoked",
  }),
];

async function open(
  page: Page,
  options: {
    role?: "admin" | "developer";
    workers?: unknown;
    workersStatus?: number;
    hang?: boolean;
    enrollments?: unknown[];
    /** Answers the workers list itself (for paging): used instead of the fixed list. */
    workersRoute?: (route: Route) => Promise<void> | void;
    components?: "hang" | "fail";
  } = {},
) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: options.role ?? "admin",
        capabilities: [],
      })),
  );
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) =>
      options.workersRoute
        ? options.workersRoute(route)
        : options.hang
        ? undefined
        : route.fulfill(
          options.workersStatus && options.workersStatus >= 400
            ? {
              status: options.workersStatus,
              contentType: "application/problem+json",
              body: JSON.stringify({
                type: "https://bakery.example/problems/x",
                title: "x",
                status: options.workersStatus,
                code: options.workersStatus === 403 ? "FORBIDDEN" : "INTERNAL",
              }),
            }
            : json({ items: options.workers ?? FLEET, nextCursor: null }),
        ),
  );
  await page.route(
    (url) => /^\/v1\/workers\/[^/]+\/components$/.test(url.pathname),
    (route) => {
      if (options.components === "hang") return;
      if (options.components === "fail") {
        return route.fulfill(json({ title: "x", status: 500 }, 500));
      }
      const workers = Array.isArray(options.workers) ? options.workers : FLEET;
      return route.fulfill(
        json(
          componentsRouteFor(
            workers,
            new URL(route.request().url()).pathname,
          ),
        ),
      );
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/worker-enrollments",
    (route) =>
      route.fulfill(
        json({ items: options.enrollments ?? [], nextCursor: null }),
      ),
  );
  await page.goto("/machines");
}

const rowOf = (page: Page, name: string) =>
  page.locator("[data-machine-id]").filter({ hasText: name }).first();

test.describe("machines list states", () => {
  for (const components of ["hang", "fail"] as const) {
    test(
      `while the components read ${
        components === "hang" ? "is pending" : "has failed"
      }, a row shows the agents the machine advertises`,
      async ({ page }) => {
        await open(page, {
          workers: [
            machine("build-linux-01"),
            machine("bare-linux-09", { capabilities: ["git"] }),
          ],
          components,
        });
        const row = rowOf(page, "build-linux-01");
        await expect(row).toContainText("Linux · Claude Code, Codex · Free");
        await expect(row).toContainText("Ready");
        const bare = rowOf(page, "bare-linux-09");
        await expect(bare).toContainText("Linux · Free");
        await expect(bare).not.toContainText("No coding agents found");
        await expect(page.locator("[data-agents-found=none]")).toHaveCount(0);
      },
    );
  }

  test("an old Settings machines link opens Machines, with Machines selected", async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/machines");
    await expect(page).toHaveURL(/\/machines$/);
    await expect(page.getByTestId("machines-page")).toBeVisible();
    const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(crumbs).not.toContainText("Settings");
    await expect(crumbs).toContainText("Machines");
    await expect(
      page.locator('[data-slot="shell-sidebar"]').getByRole("link", {
        name: "Machines",
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");
    await still(page, "machines-from-settings-link");
  });

  test(
    "a machine with no coding agent found says so and links to Checks and software",
    async ({ page }) => {
      await open(page, {
        workers: [
          machine("build-linux-01"),
          machine("build-mac-01", { os: "macos", capabilities: ["claude"] }),
          machine("bare-linux-09", { capabilities: ["git", "model"] }),
        ],
      });
      const row = rowOf(page, "bare-linux-09");
      await expect(row).toContainText("No coding agents found");
      await expect(row).toContainText("Linux");
      await expect(row).not.toContainText("Free");
      await still(page, "machines-list-no-agents");
      await expect(row).toContainText("Checks and software");
      await expect(row).toHaveAttribute(
        "href",
        /\/machines\/[^/]+\/checks$/,
      );
    },
  );

  test(
    "every state is one badge, one line and one button",
    async ({ page }) => {
      await open(page);
      const expectations: [string, string, string, string][] = [
        [
          "build-linux-01",
          "Ready",
          "Linux · Claude Code, Codex · Free",
          "Open",
        ],
        [
          "build-mac-01",
          "Ready",
          "macOS · Claude Code, Pi · Free",
          "Open",
        ],
        ["ci-linux-02", "Needs attention", "2 checks failed.", "Fix"],
        [
          "ci-linux-03",
          "Not responding",
          "It has stopped answering Bakery.",
          "Open",
        ],
        ["ci-linux-04", "Offline", "Bakery cannot reach it.", "Open"],
        [
          "spare-linux-05",
          "Paused",
          "It takes no new work until someone resumes it.",
          "Open",
        ],
        [
          "spare-linux-06",
          "Draining",
          "It takes no new work and stops once its current work is done.",
          "Open",
        ],
        [
          "new-linux-07",
          "Checking",
          "Linux · Claude Code, Codex · Free",
          "Open",
        ],
        ["old-mac-08", "Retired", "It no longer takes work.", "Open"],
      ];
      for (const [name, badge, line, action] of expectations) {
        const row = rowOf(page, name);
        await expect(row, name).toContainText(badge);
        await expect(row, name).toContainText(line);
        await expect(row, name).toHaveAttribute("href", /\/machines\/[^/]+$/);
        await expect(row.locator("[data-slot=machine-row-summary]"), name)
          .toHaveText(badge);
        if (action === "Fix") {
          await expect(row.locator("[data-slot=machine-row-action]"), name)
            .toHaveText("Fix");
        } else {
          await expect(row.locator("[data-slot=machine-row-action]"), name)
            .toHaveCount(0);
        }
      }
      await expect(page.getByRole("group", { name: "Show machines" }))
        .toHaveCount(0);
      const list = page.getByTestId("machines-page");
      for (
        const word of [
          "Connectivity",
          "Readiness",
          "Last heartbeat",
          "Capabilities",
        ]
      ) {
        await expect(list).not.toContainText(word);
      }
      await shot(page, "machines-list");
      await shot(page, "machines-list-window", [], {
        windowOnly: true,
        only: "mobile",
      });
      const axe = await new AxeBuilder({ page }).analyze();
      expect(axe.violations).toEqual([]);
    },
  );

  test("a machine signed out of Claude says so with a one-line fix", async ({ page }) => {
    await open(page, {
      workers: [
        machine("build-linux-01"),
        machine("expired-linux-02", { signedOutAgentKeys: ["claude_code"] }),
      ],
    });
    const row = rowOf(page, "expired-linux-02");
    await expect(row.locator("[data-slot=machine-row-summary]")).toHaveText(
      "Signed out",
    );
    await expect(row).toContainText(
      "Claude is signed out. Run claude auth login on the machine, or sign in again under Accounts.",
    );
    await expect(row.locator("[data-slot=machine-row-action]")).toHaveText(
      "Fix",
    );
    await expect(rowOf(page, "build-linux-01")).not.toContainText(
      "signed out",
    );
    await still(page, "machines-list-signed-out");
  });

  test("a retired machine is found by the Retired filter", async ({ page }) => {
    await open(page, {
      workers: [
        ...FLEET,
        machine("extra-linux-09"),
        machine("extra-linux-10"),
      ],
    });
    const filter = page.getByRole("group", { name: "Show machines" });
    await filter.getByRole("radio", { name: "Retired" }).click();
    await expect(page.getByTestId("machines-page")).toContainText(
      "old-mac-08",
    );
    await expect(page.getByTestId("machines-page")).not.toContainText(
      "build-linux-01",
    );
    await shot(page, "machines-list-retired-filter");
  });

  test("more than ten machines offer a filter that keeps what it names", async ({ page }) => {
    await open(page, {
      workers: [
        ...FLEET,
        machine("extra-linux-09"),
        machine("extra-linux-10", { connectivity: "offline" }),
      ],
    });
    const filter = page.getByRole("group", { name: "Show machines" });
    await expect(filter).toBeVisible();
    await filter.getByRole("radio", { name: "Offline" }).click();
    await expect(page.getByTestId("machines-page")).not.toContainText(
      "build-linux-01",
    );
    await expect(page.getByTestId("machines-page")).toContainText(
      "ci-linux-04",
    );
    await expect(page.getByTestId("machines-page")).toContainText(
      "extra-linux-10",
    );
    await filter.getByRole("radio", { name: "Needs attention" }).click();
    await expect(page.getByTestId("machines-page")).toContainText(
      "ci-linux-02",
    );
    await expect(page.getByTestId("machines-page")).toContainText(
      "ci-linux-03",
    );
    await expect(page.getByTestId("machines-page")).not.toContainText(
      "ci-linux-04",
    );
    await filter.getByRole("radio", { name: "Paused" }).click();
    await expect(page.getByTestId("machines-page")).toContainText(
      "spare-linux-05",
    );
    await expect(page.getByTestId("machines-page")).toContainText(
      "spare-linux-06",
    );
    await expect(page.getByTestId("machines-page")).not.toContainText(
      "ci-linux-02",
    );
    await filter.getByRole("radio", { name: "Needs attention" }).click();
    await page.mouse.move(1300, 700);
    await shot(page, "machines-list-filter");
  });

  test("offline says when the list was read and does not offer Add machine", async ({ page, context }) => {
    await open(page, {});
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toBeEnabled();
    await context.setOffline(true);
    await expect(page.getByText(/You are offline\. Last updated /))
      .toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toBeDisabled();
    await shot(page, "machines-list-offline-last-updated");
    await shot(page, "machines-list-offline-last-updated-window", [], {
      windowOnly: true,
      only: "mobile",
    });
  });

  test("an administrator with no machines is invited to add one; anyone else is told whom to ask", async ({ page }) => {
    await open(page, { workers: [] });
    await expect(page.getByText("No machines yet")).toBeVisible();
    await expect(
      page.getByText(
        "Tasks wait until a machine is online. Add one to start work.",
      ),
    ).toBeVisible();
    // The invitation carries the action itself, in the card.
    await expect(
      page.locator("[data-slot=empty][data-state=empty]").getByRole("button", {
        name: "Add a machine",
        exact: true,
      }),
    ).toBeVisible();
    await expectScene(
      page.locator("[data-slot=empty][data-state=empty]"),
      "empty-workers",
    );
    await shot(page, "machines-list-empty");
    // An administrator is invited to add one; no line says only administrators can.
    await still(page, "machines-admin-empty");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await open(page, { workers: [], role: "developer" });
    await expect(
      page.getByText("Ask an organization administrator to add one."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toHaveCount(0);
    await expect(page.getByText("Enrollment controls are available"))
      .toHaveCount(0);
    await shot(page, "machines-list-empty-member");
  });

  test("a refused read, a failed read and a slow read each say so", async ({ page }) => {
    await open(page, { workersStatus: 403 });
    await expect(page.getByText("You don’t have access to Machines"))
      .toBeVisible();
    await expect(
      page.getByText("Your role in this organization doesn’t include it."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toHaveCount(0);
    await shot(page, "machines-list-forbidden");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await open(page, { workersStatus: 500 });
    await expect(page.getByText("Machines could not be loaded")).toBeVisible();
    // The same wording on every page: what to do, and a secondary button.
    await expect(page.getByText("Check your connection, then try again."))
      .toBeVisible();
    // A failed read is not a refused one: Add machine stays, at both widths
    // (top bar on a wide screen, under the title on a phone), once.
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Add a machine", exact: true }),
    )
      .toBeVisible();
    await expectScene(
      loadFailed(page),
      "server-error",
    );
    await shot(page, "machines-list-error");
    await still(page, "machines-error");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await open(page, { hang: true });
    await expect(page.getByTestId("machines-page")).toBeVisible();
    // Placeholder rows, and no table headings until there is data.
    await expect(page.locator("[data-slot=skeleton]")).toHaveCount(3);
    await expect(page.getByRole("table", { name: "Machines" })).toHaveCount(0);
    await shot(page, "machines-list-loading");
  });

  test("setups that are not finished are listed first, and only those", async ({ page }) => {
    const row = (
      id: string,
      name: string,
      state: string,
      expiresAt: string,
    ) => ({
      enrollmentId: id,
      state,
      name,
      os: "linux",
      architecture: "x86_64",
      capabilities: ["git", "shell", "web", "model", "claude"],
      slots: 1,
      expiresAt,
      consumedAt: null,
      canceledAt: null,
      workerHostId: null,
      replacementOfId: null,
      targetWorkerHostId: null,
      version: 1,
    });
    const later = new Date(Date.now() + 20 * 60_000).toISOString();
    const earlier = "2026-01-01T00:00:00.000Z";
    await open(page, {
      enrollments: [
        row(
          "00000000-0000-4000-8000-0000000000f1",
          "waiting-box",
          "pending",
          later,
        ),
        row(
          "00000000-0000-4000-8000-0000000000f2",
          "late-box",
          "expired",
          earlier,
        ),
        row(
          "00000000-0000-4000-8000-0000000000f3",
          "done-box",
          "consumed",
          earlier,
        ),
        row(
          "00000000-0000-4000-8000-0000000000f4",
          "dropped-box",
          "canceled",
          earlier,
        ),
      ],
    });
    const group = page.getByTestId("machines-finishing-setup");
    await expect(group.getByRole("heading", { name: "Finishing setup" }))
      .toBeVisible();
    await expect(group.locator("[data-enrollment-id]")).toHaveCount(2);
    await expect(group).toContainText("waiting-box");
    await expect(group).toContainText("late-box");
    await expect(group).not.toContainText("done-box");
    await expect(group).not.toContainText("dropped-box");
    // The machines below the group have their own heading, at the same level.
    await expect(
      page.getByRole("heading", { name: "Machines", level: 2 }),
    ).toBeVisible();
    // The machines come after the group.
    const groupBox = await group.boundingBox();
    const machinesBox = await rowOf(page, "build-linux-01").boundingBox();
    expect(groupBox!.y).toBeLessThan(machinesBox!.y);
    await shot(page, "machines-list-finishing");
    await shot(page, "machines-list-finishing-window", [], {
      windowOnly: true,
      only: "mobile",
    });
    await group.getByRole("button", { name: "Continue setup of late-box" })
      .click();
    await expect(page).toHaveURL(
      /\/machines\/new\?finish=00000000-0000-4000-8000-0000000000f2$/,
    );
  });

  test("the list with setups to finish, more machines to load and a failed load together", async ({ page }) => {
    const later = new Date(Date.now() + 20 * 60_000).toISOString();
    // One machine a page: the list reads ten pages itself, then offers Load more;
    // the eleventh answer fails once.
    let failures = 1;
    await open(page, {
      workersRoute: (route) => {
        const cursor = new URL(route.request().url()).searchParams.get(
          "cursor",
        );
        const index = cursor ? Number(cursor.slice(1)) : 1;
        if (index === 11 && failures > 0) {
          failures -= 1;
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/x",
              title: "x",
              status: 500,
              code: "INTERNAL_ERROR",
              retryable: true,
              detail: "Try again.",
              requestId: "00000000-0000-4000-8000-00000000f002",
              traceId: "00000000000000000000000000000002",
            }),
          });
        }
        return route.fulfill(json({
          items: [FLEET[(index - 1) % FLEET.length]!],
          nextCursor: index < 12 ? `c${index + 1}` : null,
        }));
      },
      enrollments: [{
        enrollmentId: "00000000-0000-4000-8000-0000000000f9",
        state: "pending",
        name: "waiting-box",
        os: "linux",
        architecture: "x86_64",
        capabilities: ["git", "shell", "web", "model", "claude"],
        slots: 1,
        expiresAt: later,
        consumedAt: null,
        canceledAt: null,
        workerHostId: null,
        replacementOfId: null,
        targetWorkerHostId: null,
        version: 1,
      }],
    });
    const group = page.getByTestId("machines-finishing-setup");
    await expect(group).toContainText("waiting-box");
    await expect(page.getByRole("heading", { name: "Machines", level: 2 }))
      .toBeVisible();
    // The failed load keeps what is there and offers Retry where Load more was.
    const more = page.getByRole("button", { name: /Load more|Try again/ });
    await expect(more).toBeVisible();
    await more.click();
    await expect(group).toContainText("waiting-box");
    // Retry is at the bottom of the list, so the click scrolled the page. The
    // shell's rail is sticky: a full-page capture taken scrolled keeps that
    // offset, which shows the off-screen skip link and a rail that starts low.
    // Back at the top, the capture is what a person sees on arrival.
    await page.evaluate(() => globalThis.scrollTo(0, 0));
    await shot(page, "machines-list-finishing-paged");
  });
});

test.describe("machines list: tasks running on each machine", () => {
  test("a busy machine says how many run, and a silent one says what may be lost", async ({ page }) => {
    await open(page, {
      workers: [
        machine("busy-linux-01", { slots: 4, activeAttemptCount: 3 }),
        machine("quiet-linux-02", {
          connectivity: "offline",
          unsettledAttemptCount: 2,
        }),
        machine("idle-linux-03", { connectivity: "stale" }),
      ],
    });
    await expect(rowOf(page, "busy-linux-01")).toContainText("3 of 4");
    await expect(rowOf(page, "quiet-linux-02")).toContainText(
      "2 tasks may be lost.",
    );
    await expect(rowOf(page, "busy-linux-01")).not.toContainText(
      "may be lost",
    );
    await expect(rowOf(page, "idle-linux-03")).not.toContainText(
      "may be lost",
    );
    await page.mouse.move(700, 700);
    await still(page, "machines-list-tasks");
  });
});
