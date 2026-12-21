import { loadFailed } from "./helpers/load-failed.ts";
import { expect, type Page, test } from "@playwright/test";
import {
  chooseFilter,
  issuesFixture,
  OPEN,
  ready,
  type Seed,
  SOURCE_ID,
  uuid,
} from "./helpers/issues-fixture.ts";
import { expectListState } from "./helpers/list-state.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

/**
 * The Issues list (design-ux, #56): the saved copy of the organization's GitHub
 * issues, one status and one control per row, Can start by default.
 */

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: issues list`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    // A row, on a wide screen or a phone, by the issue it shows.
    const row = (page: Page, number: number) =>
      page.locator(`[data-issue-id="${uuid(number)}"]`);

    test("an address that names a repository opens on it, still on Can start", async ({ page }) => {
      await issuesFixture(page, { secondSource: true });
      await page.goto(`/tasks/issues?repository=${uuid(903)}`);
      await expect(page.getByLabel("Repository").locator("option:checked"))
        .toHaveText("acme/web");
      await expect(page.getByRole("radio", { name: "Can start" }))
        .toBeChecked();
    });

    test("starting a batch hands the selected issues to the batch page", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      await row(page, 201).getByRole("checkbox").click();
      await page.getByRole("button", { name: "Start as a batch" }).click();
      await page.waitForURL(/\/tasks\/issues\/batches\/new/);
      const issues = new URL(page.url()).searchParams.get("issues");
      expect(JSON.parse(issues ?? "[]")).toEqual([uuid(201)]);
    });

    test("shows only what can start by default, and everything open under All open, each row with one status and one reason", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      await expect(
        page.getByRole("heading", { name: "Issues from GitHub", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText(
        "Issues labelled bakery in your connected repositories. Start one, or select several and start them as a batch.",
      )).toBeVisible();
      await expect(page.locator("[data-slot='page-hero-actions']")).toHaveCount(
        0,
      );
      await expect(
        row(page, 201).getByRole("button", { name: /^Start work on/ }),
      )
        .toHaveText("Start");
      await expect(page.getByText("0 selected")).toBeVisible();
      await expect(page.getByRole("button", { name: "Start as a batch" }))
        .toBeDisabled();
      await row(page, 201).getByRole("checkbox").click();
      await expect(page.getByText("1 selected")).toBeVisible();
      await expect(page.getByRole("button", { name: "Start as a batch" }))
        .toBeEnabled();
      await row(page, 201).getByRole("checkbox").click();
      await expect(row(page, 201)).toContainText("Can start");
      // Every row's line starts with its repository.
      await expect(row(page, 201)).toContainText("acme/web");
      await expect(row(page, 202)).toHaveCount(0);
      // The age of the saved copy.
      await expect(page.getByText("Updated from GitHub 5 minutes ago"))
        .toBeVisible();
      await chooseFilter(page, "All open");
      await expect(row(page, 202)).toContainText("Waiting");
      await expect(row(page, 202)).toContainText(
        "Depends on #201, which is still open.",
      );
      await expect(row(page, 203)).toContainText("Cannot start");
      await expect(row(page, 203)).toContainText(
        "The issue has no acceptance criteria.",
      );
      await expect(row(page, 204)).toContainText("In progress");
      await expect(row(page, 204)).toContainText("Bakery is working on this.");
      await expect(row(page, 205)).toContainText("Not checked");
      await expect(row(page, 205)).toContainText(
        "Bakery has not checked this issue yet.",
      );
      // The title is a link to the issue's page, named with its status and reason.
      await expect(
        row(page, 202).getByRole("link", {
          name:
            "#202 Show the export button, Waiting, acme/web · Depends on #201, which is still open.",
        }),
      ).toHaveAttribute("href", `/tasks/issues/${uuid(202)}`);
      // The title keeps the strong text colour it had before it became a link.
      const ink = (locator: ReturnType<typeof page.locator>) =>
        locator.evaluate((node) => getComputedStyle(node).color);
      expect(
        await ink(row(page, 201).getByRole("link")),
      ).toBe(
        await ink(
          page.getByRole("heading", { name: "Issues from GitHub", level: 1 }),
        ),
      );
      await expect(
        row(page, 201).getByRole("button", {
          name: "Start work on #201 Add invoice export",
        }),
      ).toBeVisible();
      for (const number of [202, 203, 204, 205]) {
        await expect(row(page, number).getByRole("button")).toHaveCount(0);
      }
      // The pointer rests away from the rail, so no item looks hovered.
      await page.mouse.move(700, 700);
      await shot(page, "issues-list");
    });

    test("the title starts where the search below it starts", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      const title = page.getByRole("heading", {
        name: "Issues from GitHub",
        level: 1,
      });
      await expect(title).toBeVisible();
      await expect(page.getByRole("radio", { name: "Can start" }))
        .toBeAttached();
      const [titleBox, searchBox] = await Promise.all([
        title.boundingBox(),
        page.getByRole("searchbox", { name: "Search issues" }).boundingBox(),
      ]);
      expect(Math.round(titleBox!.x)).toBe(Math.round(searchBox!.x));
    });

    test("In progress shows what Bakery is working on, and Closed asks for closed issues", async ({ page }) => {
      const seen = await issuesFixture(page);
      await page.goto("/tasks/issues");
      await chooseFilter(page, "In progress");
      await expect(row(page, 204)).toContainText("In progress");
      await expect(row(page, 201)).toHaveCount(0);
      await chooseFilter(page, "Closed");
      await expect(row(page, 190)).toContainText("Closed");
      await expect(row(page, 190)).toContainText("Closed on GitHub.");
      expect(seen.lists.some((query) => query.includes("state=closed")))
        .toBe(true);
    });

    test("a closed issue keeps Closed when its last attempt stopped (#429)", async ({ page }) => {
      await issuesFixture(page, {
        closed: [
          {
            number: 190,
            title: "Old checkout bug",
            state: "closed",
            verdict: null,
            delivery: { state: "stopped", stopReason: "dispute_upheld" },
          },
        ],
      });
      await page.goto("/tasks/issues");
      await chooseFilter(page, "Closed");
      await expect(row(page, 190)).toContainText("Closed");
      await expect(row(page, 190).getByText("Stopped", { exact: true }))
        .toHaveCount(0);
      await expect(row(page, 190).getByTestId("issue-delivery-line"))
        .toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "issues-list-closed-stopped");
    });

    test("each issue Bakery works on says where the work is under its status (#429)", async ({ page }) => {
      await issuesFixture(page, {
        open: [
          OPEN[0]!,
          {
            ...OPEN[3]!,
            delivery: { state: "approval_waiting", approvalFor: "plan" },
          },
          {
            number: 206,
            title: "Tidy the invoice footer",
            verdict: "ready",
            checks: ready,
            request: { disposition: "active" },
            delivery: { state: "stopped", stopReason: "dispute_upheld" },
          },
          {
            number: 207,
            title: "Export totals by month",
            verdict: "ready",
            checks: ready,
            request: { disposition: "active" },
            delivery: {
              state: "paused",
              pausedBy: "person",
              pausedByName: "Dana Reyes",
            },
          },
          {
            number: 208,
            title: "Keep the invoice sort order",
            verdict: "ready",
            checks: ready,
            request: { disposition: "suspended" },
            delivery: {
              state: "paused",
              pausedBy: "bakery",
              pausedReason: "hold_label_added",
            },
          },
          {
            number: 209,
            title: "Name the export file",
            verdict: "ready",
            checks: ready,
            request: { disposition: "active" },
            openQuestions: 1,
            delivery: { state: "question_open" },
          },
        ],
      });
      await page.goto("/tasks/issues");
      await chooseFilter(page, "All open");
      const line = (number: number) =>
        row(page, number).getByTestId("issue-delivery-line");
      await expect(line(204)).toHaveText("Waiting for approval of the plan");
      await expect(line(206)).toHaveText(
        "The fix and the review disagree about a blocking finding.",
      );
      await expect(row(page, 201)).toContainText("Can start");
      await expect(line(201)).toHaveCount(0);
      await expect(line(207)).toHaveText("By Dana Reyes");
      await expect(row(page, 207).getByText("Paused", { exact: true }))
        .toBeVisible();
      await expect(row(page, 208)).toContainText("Paused, needs attention");
      await expect(line(208)).toHaveCount(0);
      await expect(row(page, 209)).toContainText("Needs an answer");
      await expect(line(209)).toHaveCount(0);
      for (const number of [204, 206, 207]) {
        await expect(row(page, number)).not.toContainText(
          "Bakery is working on this.",
        );
      }
      await expect(row(page, 206)).not.toContainText("In progress");
      const status = await row(page, 206).getByText("Stopped", {
        exact: true,
      }).boundingBox();
      const words = await line(206).boundingBox();
      expect(words!.y).toBeGreaterThanOrEqual(status!.y + status!.height);
      expect(words!.x + words!.width).toBeLessThanOrEqual(viewport.width);
      const box = await row(page, 206).boundingBox();
      expect(status!.y - box!.y).toBeGreaterThanOrEqual(8);
      expect(box!.y + box!.height - (words!.y + words!.height))
        .toBeGreaterThanOrEqual(8);
      await expect(
        row(page, 204).getByRole("link", {
          name: /Waiting for approval of the plan/,
        }),
      ).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "issues-list-delivery");
    });

    test("work under way whose task has an open question reads Needs an answer, and stays under In progress", async ({ page }) => {
      await issuesFixture(page, {
        open: [
          OPEN[0]!,
          {
            ...OPEN[3]!,
            title: "Fix rounding on order totals",
            openQuestions: 2,
          },
          {
            number: 206,
            title: "Tidy the invoice footer",
            verdict: "ready",
            checks: ready,
            request: { disposition: "active" },
          },
        ],
      });
      await page.goto("/tasks/issues");
      await chooseFilter(page, "In progress");
      // The question's badge replaces In progress; an issue with no question keeps it.
      await expect(row(page, 204)).toContainText("Needs an answer");
      await expect(row(page, 204)).not.toContainText("In progress");
      // The line under its title says why, not that Bakery is working on it.
      await expect(row(page, 204)).toContainText(
        "Work is paused until someone answers.",
      );
      await expect(row(page, 204)).not.toContainText(
        "Bakery is working on this.",
      );
      await expect(row(page, 206)).toContainText("Bakery is working on this.");
      await expect(row(page, 206)).toContainText("In progress");
      await expect(row(page, 206)).not.toContainText("Needs an answer");
      await expect(row(page, 201)).toHaveCount(0);
      // The row's accessible name carries the same word.
      await expect(
        row(page, 204).getByRole("link", { name: /Needs an answer/ }),
      ).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "issues-list-needs-answer");
    });

    test("nothing ready says why and leads to connecting issues", async ({ page }) => {
      await issuesFixture(page, { open: OPEN.slice(1, 3) });
      await page.goto("/tasks/issues");
      await expect(
        page.getByRole("heading", { name: "No issue is ready to start" }),
      )
        .toBeVisible();
      await expectListState(page.locator('[data-state="empty"]'), "empty");
      await shot(page, "issues-none-ready");
      await page.getByRole("button", { name: "Connect or label issues" })
        .click();
      await expect(page).toHaveURL(/\/settings\/organization\/integrations/);
    });

    test("with no repository to take issues from, an administrator is told to choose one", async ({ page }) => {
      await issuesFixture(page, { sources: "none" });
      await page.goto("/tasks/issues");
      await expect(page.getByRole("heading", {
        name: "Bakery isn't taking issues from any repository",
      })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Choose repositories" }),
      ).toHaveCount(1);
      await shot(page, "issues-no-sources");
    });

    test("trouble reading GitHub is said at the top, with how old the list is", async ({ page }) => {
      await issuesFixture(page, { sources: "degraded" });
      await page.goto("/tasks/issues");
      await expect(page.getByText(
        "Bakery can't read GitHub right now, so this list may be out of date.",
      )).toBeVisible();
      // The age is said once, under the filter.
      await expect(page.getByText("Updated from GitHub 5 minutes ago"))
        .toBeVisible();
      await shot(page, "issues-degraded");
    });

    test("Refresh says Bakery is reading GitHub only while the read is unfinished", async ({ page }) => {
      const seen = await issuesFixture(page);
      let finishRead = () => {};
      const read = new Promise<void>((resolve) => finishRead = resolve);
      await page.route(
        (url) => /^\/v1\/ticket-sources\/[^/]+\/syncs$/.test(url.pathname),
        async (route) => {
          await read;
          await route.fallback();
        },
      );
      await page.goto("/tasks/issues");
      const reading = page.getByText(
        "Bakery is reading GitHub. The list updates when it's done.",
      );
      await expect(row(page, 201)).toBeVisible();
      await expect(reading).toHaveCount(0);
      await page.getByRole("button", { name: "Refresh" }).click();
      await expect(reading).toBeVisible();
      await expect(page.getByRole("button", { name: "Refresh" }))
        .toBeDisabled();
      await shot(page, "issues-reading");
      finishRead();
      await expect(reading).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
      expect(seen.syncs).toBe(1);
    });

    const syncsPath = (url: URL) =>
      /^\/v1\/ticket-sources\/[^/]+\/syncs$/.test(url.pathname);
    const refused = {
      status: 409,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "https://bakery.example/problems/test",
        title: "Request refused",
        detail: "Request refused.",
        status: 409,
        code: "STATE_CONFLICT",
        retryable: false,
        requestId: "00000000-0000-4000-8000-000000000999",
      }),
    };
    const refreshFailed = (page: Page) =>
      page.getByText("Bakery could not ask GitHub for new issues. Try again.");

    const banners = (page: Page) =>
      page.getByTestId("issues-page").getByText(
        /Bakery (can't|still can't|is) read|GitHub no longer accepts/,
      );
    const refreshButtons = (page: Page) =>
      page.getByRole("button", { name: "Refresh" });
    const unreadable =
      "Bakery can't read GitHub right now, so this list may be out of date.";
    const notTaking = (page: Page) =>
      page.getByRole("heading", {
        name: "Bakery isn't taking issues from any repository",
      });

    test("with every repository switched off, the list says so and offers Choose repositories, no Refresh and no banner", async ({ page }) => {
      const seen = await issuesFixture(page, {
        secondSource: true,
        sources: "degraded",
        sourcesOff: true,
      });
      await page.goto("/tasks/issues");
      await expect(notTaking(page)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Choose repositories" }).last(),
      ).toBeVisible();
      await expect(row(page, 201)).toHaveCount(0);
      await expect(refreshButtons(page)).toHaveCount(0);
      await expect(banners(page)).toHaveCount(0);
      await expect(page.getByTestId("issues-missing-hint")).toHaveCount(0);
      expect(seen.syncs).toBe(0);
      await shot(page, "issues-all-off");
    });

    test("with every repository switched off, a member is told to ask an administrator", async ({ page }) => {
      await issuesFixture(page, { sourcesOff: true, role: "developer" });
      await page.goto("/tasks/issues");
      await expect(notTaking(page)).toBeVisible();
      await expect(page.getByText(
        "Ask an organization administrator to choose repositories.",
      )).toBeVisible();
      await expect(page.getByRole("button", { name: "Choose repositories" }))
        .toHaveCount(0);
      await shot(page, "issues-all-off-member");
    });

    test("a switched-off repository's issues read Repository off with only Open, until it is switched on again", async ({ page }) => {
      const seen = await issuesFixture(page, {
        secondSource: true,
        firstSourceOff: true,
      });
      await page.goto("/tasks/issues");
      await expect(page.getByText(
        "1 repository is switched off, so its issues aren't listed.",
      )).toBeVisible();
      await expect(row(page, 201)).toHaveCount(0);
      await expect(banners(page)).toHaveCount(0);
      await shot(page, "issues-mixed-can-start");
      await chooseFilter(page, "All open");
      await expect(row(page, 201)).toContainText("Repository off");
      await expect(row(page, 202)).toContainText("Repository off");
      await expect(row(page, 204)).toContainText("In progress");
      await expect(page.getByRole("button", { name: /^Start work on/ }))
        .toHaveCount(0);
      await expect(row(page, 201).getByRole("link")).toBeVisible();
      await shot(page, "issues-repository-off");
      seen.firstSourceOff = false;
      await page.reload();
      await expect(row(page, 201)).toContainText("Can start");
      await expect(
        page.getByRole("button", {
          name: "Start work on #201 Add invoice export",
        }),
      ).toBeVisible();
    });

    test("when GitHub cannot be read there is one banner, one Refresh and no Start work, and a refused Refresh rewords the banner", async ({ page }) => {
      await issuesFixture(page, { sources: "degraded" });
      await page.route(syncsPath, (route) => route.fulfill(refused));
      await page.goto("/tasks/issues");
      await expect(row(page, 201)).toBeVisible();
      await expect(page.getByText(unreadable)).toBeVisible();
      await expect(refreshButtons(page)).toHaveCount(1);
      await expect(page.getByRole("button", { name: /^Start work on/ }))
        .toHaveCount(0);
      await refreshButtons(page).click();
      await expect(page.getByText(
        "Bakery still can't read GitHub. Try Refresh again in a few minutes.",
      )).toBeVisible();
      await expect(banners(page)).toHaveCount(1);
      await expect(refreshFailed(page)).toHaveCount(0);
      await shot(page, "issues-refresh-refused-unreadable");
    });

    test("a repository never read shows one empty state, no banner and only the header Refresh", async ({ page }) => {
      await issuesFixture(page, { sources: "unknown", open: [] });
      await page.goto("/tasks/issues");
      await expect(page.getByRole("heading", {
        name: "Bakery hasn't read your repositories yet",
      })).toBeVisible();
      await expect(page.getByText("Use Refresh at the top to read them now."))
        .toBeVisible();
      await expect(refreshButtons(page)).toHaveCount(1);
      await expect(banners(page)).toHaveCount(0);
      await expect(page.getByText("No issue is ready to start")).toHaveCount(0);
      await shot(page, "issues-never-read");
    });

    test("while the first read runs, the reading banner is the only message", async ({ page }) => {
      await issuesFixture(page, { sources: "unknown", open: [] });
      let finishRead = () => {};
      const read = new Promise<void>((resolve) => finishRead = resolve);
      await page.route(
        (url) => /^\/v1\/ticket-sources\/[^/]+\/syncs$/.test(url.pathname),
        async (route) => {
          await read;
          await route.fallback();
        },
      );
      await page.goto("/tasks/issues");
      const neverRead = page.getByRole("heading", {
        name: "Bakery hasn't read your repositories yet",
      });
      await expect(neverRead).toBeVisible();
      await page.getByRole("button", { name: "Refresh" }).click();
      await expect(page.getByText(
        "Bakery is reading GitHub. The list updates when it's done.",
      )).toBeVisible();
      await expect(banners(page)).toHaveCount(1);
      await expect(neverRead).toHaveCount(0);
      await expect(page.getByText("Use Refresh at the top to read them now."))
        .toHaveCount(0);
      await expect(page.getByText("No issue is ready to start")).toHaveCount(0);
      await shot(page, "issues-never-read-reading");
      finishRead();
      await expect(neverRead).toBeVisible();
    });

    test("a repository read and then switched off lends no age to one not read yet", async ({ page }) => {
      await issuesFixture(page, {
        secondSource: "unread",
        firstSourceOff: true,
        open: [],
      });
      await page.goto("/tasks/issues");
      await expect(page.getByRole("heading", {
        name: "Bakery hasn't read your repositories yet",
      })).toBeVisible();
      await expect(page.getByText(/^Updated from GitHub/)).toHaveCount(0);
    });

    test("the age comes only from repositories that are on", async ({ page }) => {
      await issuesFixture(page, {
        secondSource: true,
        secondSourceOff: true,
        sources: "degraded",
        firstSourceReadMinutesAgo: 180,
      });
      await page.goto("/tasks/issues");
      await expect(page.getByText(/^Updated from GitHub 3 hours ago/))
        .toBeVisible();
      await expect(page.getByText(/^Updated from GitHub 5 minutes ago/))
        .toHaveCount(0);
    });

    test("a failed read of the repositories says so, offers Try again and starts nothing", async ({ page }) => {
      await issuesFixture(page);
      let failing = true;
      await page.route(
        (url) => url.pathname === "/v1/ticket-sources",
        (route) =>
          failing
            ? route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: { code: "INTERNAL" } }),
            })
            : route.fallback(),
      );
      await page.goto("/tasks/issues");
      const banner = page.getByText(
        "Bakery could not read your repository settings",
        { exact: false },
      );
      await expect(banner).toBeVisible();
      await expect(
        row(page, 201).getByRole("button", { name: /^Start work/ }),
      ).toHaveCount(0);
      await expect(
        page.locator('[data-ui-component="scene"], [data-slot="scene"]'),
      ).toHaveCount(0);
      failing = false;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(banner).toHaveCount(0);
      await expect(
        row(page, 201).getByRole("button", {
          name: "Start work on #201 Add invoice export",
        }),
      ).toBeVisible();
    });

    test("issues that cannot be read take the page with the server-error scene", async ({ page }) => {
      await issuesFixture(page);
      await page.route(
        (url) => url.pathname === "/v1/external-tickets",
        (route) =>
          route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INTERNAL" } }),
          }),
      );
      await page.goto("/tasks/issues");
      const error = loadFailed(page);
      await expect(error).toContainText("Issues could not be loaded.");
      await expect(error).toHaveAttribute("data-failure", "server-error");
      await expect(error.getByRole("alert")).toBeVisible();
      await expectListState(error, "error", "server-error");
      await expect(page.getByTestId("issues-missing-hint")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "issues-error");
    });

    test("a member is told who can read a repository never read", async ({ page }) => {
      await issuesFixture(page, {
        sources: "unknown",
        open: [],
        role: "developer",
      });
      await page.goto("/tasks/issues");
      await expect(page.getByText(
        "Ask an organization administrator to read them with Refresh.",
      )).toBeVisible();
      await expect(refreshButtons(page)).toHaveCount(0);
    });

    for (
      const { which, sourceId } of [
        { which: "first", sourceId: uuid(910) },
        { which: "second", sourceId: SOURCE_ID },
      ]
    ) {
      test(`when the ${which} repository refuses a Refresh, both are still asked and the list is read again`, async ({ page }) => {
        const seen = await issuesFixture(page, { secondSource: true });
        const asked: string[] = [];
        await page.route(syncsPath, async (route) => {
          const id = new URL(route.request().url()).pathname.split("/")[3]!;
          asked.push(id);
          if (id === sourceId) await route.fulfill(refused);
          else await route.fallback();
        });
        await page.goto("/tasks/issues");
        await expect(row(page, 201)).toBeVisible();
        const listsBefore = seen.lists.length;
        await page.getByRole("button", { name: "Refresh" }).click();
        await expect(refreshFailed(page)).toBeVisible();
        expect(asked).toEqual([uuid(910), SOURCE_ID]);
        await expect.poll(() => seen.lists.length).toBeGreaterThan(listsBefore);
        await expect(page.getByRole("button", { name: "Refresh" }))
          .toBeEnabled();
        if (which === "second") await shot(page, "issues-refresh-refused");
      });
    }

    test("a Refresh refused because the repository was switched off leaves no Try again behind", async ({ page }) => {
      const seen = await issuesFixture(page);
      await page.route(syncsPath, async (route) => {
        seen.sourcesOff = true;
        await route.fulfill(refused);
      });
      await page.goto("/tasks/issues");
      await expect(row(page, 201)).toBeVisible();
      await page.getByRole("button", { name: "Refresh" }).click();
      await expect(notTaking(page)).toBeVisible();
      await expect(refreshButtons(page)).toHaveCount(0);
      await expect(refreshFailed(page)).toHaveCount(0);
    });

    test("offline, Refresh cannot be pressed", async ({ page, context }) => {
      await issuesFixture(page, { sources: "degraded" });
      await page.goto("/tasks/issues");
      await expect(row(page, 201)).toBeVisible();
      await expect(refreshButtons(page)).toHaveCount(1);
      await context.setOffline(true);
      await expect(refreshButtons(page)).toBeDisabled();
    });

    test("Load more adds the next page and puts focus on the first issue it added", async ({ page }) => {
      const many: Seed[] = Array.from({ length: 30 }, (_, index) => ({
        number: 300 + index,
        title: `Issue number ${index + 1}`,
        verdict: "ready",
        checks: ready,
      }));
      await issuesFixture(page, { open: many });
      await page.goto("/tasks/issues");
      await expect(row(page, 324)).toBeVisible();
      await expect(row(page, 325)).toHaveCount(0);
      const more = page.getByRole("button", { name: "Load more" });
      await more.click();
      await expect(more).toHaveCount(0);
      await expect(row(page, 325)).toBeFocused();
      await expect(row(page, 329)).toBeVisible();
    });

    const rejected = (count: number, from: number): Seed[] =>
      Array.from({ length: count }, (_, index) => ({
        number: from + index,
        title: `Needs criteria ${index + 1}`,
        verdict: "rejected" as const,
        checks: [{
          id: "acceptance_present",
          status: "reject",
          reason: "acceptance_missing",
        }],
      }));

    test("Can start keeps reading pages until it finds an issue, never saying nothing over a Load more button", async ({ page }) => {
      // 25 issues that cannot start, then one that can on the next page.
      await issuesFixture(page, {
        open: [...rejected(25, 1000), {
          number: 2000,
          title: "Ready on the second page",
          verdict: "ready",
          checks: ready,
        }],
      });
      await page.goto("/tasks/issues");
      // Several pages are read one after another, which a busy runner takes
      // longer than the default five seconds to finish.
      await expect(row(page, 2000)).toContainText("Can start", {
        timeout: 20_000,
      });
      await expect(page.getByText("No issue is ready to start")).toHaveCount(0);
    });

    test("search narrows the list to the issues that match", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      await chooseFilter(page, "All open");
      await expect(row(page, 202)).toBeVisible();
      await page.getByRole("searchbox", { name: "Search issues" }).fill(
        "invoice",
      );
      await expect(row(page, 201)).toBeVisible();
      await expect(row(page, 202)).toHaveCount(0);
    });

    if (viewport.name === "phone") {
      test("on a phone the title shows, the actions sit in one row below it and a tap anywhere on a row opens it", async ({ page }) => {
        await issuesFixture(page);
        await page.goto("/tasks/issues");
        await chooseFilter(page, "All open");
        const title = await page.getByRole("heading", {
          name: "Issues from GitHub",
          level: 1,
        }).boundingBox();
        expect(title!.height).toBeGreaterThan(1);
        const [refresh, choose] = await Promise.all([
          page.getByRole("button", { name: "Refresh" }).boundingBox(),
          page.getByRole("button", { name: "Choose repositories" })
            .boundingBox(),
        ]);
        expect(refresh!.y).toBeGreaterThan(title!.y);
        expect(choose!.y).toBe(refresh!.y);
        expect(choose!.x).toBeGreaterThan(refresh!.x + refresh!.width);
        expect(choose!.height).toBe(refresh!.height);
        await row(page, 202).evaluate((element) =>
          element.scrollIntoView({ block: "center" })
        );
        const box = (await row(page, 202).boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        await page.mouse.click(
          box.x + box.width - 24,
          box.y + box.height - 8,
        );
        await expect(page).toHaveURL(new RegExp(`/tasks/issues/${uuid(202)}$`));
      });
    }

    test("a search with a repository chosen and no match offers Clear filters", async ({ page }) => {
      await issuesFixture(page, { secondSource: true });
      await page.goto(`/tasks/issues?repository=${uuid(903)}`);
      await chooseFilter(page, "All open");
      await page.getByRole("searchbox", { name: "Search issues" }).fill("zzzz");
      await expect(page.getByRole("button", { name: "Clear filters" }))
        .toBeVisible();
      await expect(
        page.locator('[data-state="empty"]').getByRole("button", {
          name: "Clear search",
        }),
      )
        .toHaveCount(0);
    });

    test("a search with no match says so, and Clear search brings the list back on the same filter", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      await chooseFilter(page, "All open");
      const search = page.getByRole("searchbox", { name: "Search issues" });
      await search.fill("zzzz");
      await expect(page.getByRole("heading", { name: "No issues match" }))
        .toBeVisible();
      await expect(page.getByTestId("issues-no-match")).toHaveAttribute(
        "data-state",
        "empty",
      );
      await still(page, "issues-no-match");
      await page.locator('[data-state="empty"]').getByRole(
        "button",
        { name: "Clear search" },
      ).click();
      await expect(search).toHaveValue("");
      await expect(row(page, 202)).toBeVisible();
      await expect(page.getByRole("radio", { name: "All open" }))
        .toBeChecked();
    });

    test("a search on All open reads on to the next page instead of saying nothing matches", async ({ page }) => {
      const plain = Array.from(
        { length: 7 },
        (_, index) => "Plain issue " + (index + 1),
      );
      await issuesFixture(page, {
        pageSize: 2,
        open: [...plain, "Quarterly report export"].map((title, index) => ({
          number: 500 + index,
          title,
          verdict: "ready" as const,
          checks: ready,
        })),
      });
      await page.goto("/tasks/issues");
      await chooseFilter(page, "All open");
      await page.getByRole("searchbox", { name: "Search issues" }).fill(
        "report",
      );
      await expect(row(page, 507)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: "No issues match" }))
        .toHaveCount(0);
    });

    test("a search that gives up at 200 issues says how far it looked and never says nothing matches over Load more", async ({ page }) => {
      await issuesFixture(page, {
        open: [...rejected(200, 1000), {
          number: 2003,
          title: "Quarterly report export",
          verdict: "ready",
          checks: ready,
        }],
      });
      await page.goto("/tasks/issues");
      await chooseFilter(page, "All open");
      await page.getByRole("searchbox", { name: "Search issues" }).fill(
        "report",
      );
      await expect(page.getByText(
        "None of the issues loaded so far match your search. Load more to look further.",
      )).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("heading", { name: "No issues match" }))
        .toHaveCount(0);
      await still(page, "issues-search-partly");
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(row(page, 2003)).toBeVisible();
    });

    test("the hint about a missing issue links to the repository connection for an administrator and has no link for a member", async ({ page }) => {
      await issuesFixture(page);
      await page.goto("/tasks/issues");
      const hint = page.getByTestId("issues-missing-hint");
      await expect(hint).toContainText("Missing an issue?");
      await expect(hint).toContainText(
        "Check that it has the repository's start label",
      );
      await expect(hint.getByRole("link", { name: "Repository connection" }))
        .toHaveAttribute("href", "/settings/organization/integrations");

      const member = await page.context().newPage();
      await issuesFixture(member, { role: "developer" });
      await member.goto("/tasks/issues");
      const memberHint = member.getByTestId("issues-missing-hint");
      await expect(memberHint).toContainText("Missing an issue?");
      await expect(memberHint.getByRole("link")).toHaveCount(0);
      await still(page, "issues-hint-admin");
      await member.close();
    });

    test("In progress looks past the first page too", async ({ page }) => {
      await issuesFixture(page, {
        open: [...rejected(25, 1000), {
          number: 2001,
          title: "Running on the second page",
          verdict: "ready",
          checks: ready,
          request: { disposition: "active" },
        }],
      });
      const firstPage = page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/v1/external-tickets"
      );
      await page.goto("/tasks/issues");
      await firstPage;
      await chooseFilter(page, "In progress");
      await expect(row(page, 2001)).toContainText("In progress", {
        timeout: 20_000,
      });
    });

    test("when the search gives up at 200 issues, it says how far it looked and offers Load more", async ({ page }) => {
      await issuesFixture(page, {
        open: [...rejected(200, 1000), {
          number: 2002,
          title: "Ready on the ninth page",
          verdict: "ready",
          checks: ready,
        }],
      });
      await page.goto("/tasks/issues");
      await expect(page.getByText(
        "None of the issues loaded so far can start. Load more to look further.",
      )).toBeVisible();
      await expect(page.getByText("No issue is ready to start")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "issues-list-searched-partly");
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(row(page, 2002)).toContainText("Can start");
    });
  });
}
