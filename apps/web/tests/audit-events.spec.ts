import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { shot } from "./helpers/real-api.ts";
import { goOffline } from "./helpers/go-offline.ts";

/** The phone draws events as a list of rows; a wide screen draws a table. */
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 744;
const eventRow = (page: Page, text: string) =>
  isPhone(page)
    ? page.getByRole("listitem").filter({ hasText: text })
    : page.getByRole("row").filter({ hasText: text });
const eventText = (page: Page, text: string) =>
  page.locator('[data-paged-list="audit"]').getByText(text, { exact: true })
    .first();

function heldRequests() {
  const held: Route[] = [];
  return {
    hold: (route: Route) => {
      held.push(route);
    },
    release: async () => {
      await Promise.all(
        held.splice(0).map((route) => route.abort().catch(() => undefined)),
      );
    },
  };
}

type Row = {
  id: string;
  organizationId: string | null;
  principalId: string | null;
  operation: string;
  resourceType: string;
  resourceId: string;
  outcome: "succeeded";
  requestId: string;
  traceId: string;
  details: Record<string, never>;
  createdAt: string;
};

function row(index: number, operation: string): Row {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    organizationId: null,
    principalId: "11111111-1111-4111-8111-111111111111",
    operation,
    resourceType: "installation_settings",
    resourceId: `resource-${index}`,
    outcome: "succeeded",
    requestId: `request-${index}`,
    traceId: `trace-${index}`,
    details: {},
    createdAt: `2026-10-13T0${index}:00:00.000Z`,
  };
}

const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: `https://bakery.example/problems/${code}`,
    title: code,
    detail: code,
    status,
    code,
    retryable: false,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});

async function installationAuditFixture(
  page: Page,
  options: {
    forbidden?: boolean;
    failOlderOnce?: boolean;
    empty?: boolean;
    failReads?: boolean;
  } = {},
) {
  await mockAuthenticatedSession(page);
  const seen: string[] = [];
  let olderFailures = options.failOlderOnce ? 1 : 0;
  await page.route("**/v1/installation/audit-events**", (route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    if (options.forbidden) return route.fulfill(problem(403, "AUTH_FORBIDDEN"));
    if (options.failReads) return route.fulfill(problem(500, "INTERNAL_ERROR"));
    if (options.empty) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      });
    }
    const cursor = url.searchParams.get("cursor");
    if (cursor && olderFailures > 0) {
      olderFailures -= 1;
      return route.fulfill(problem(500, "INTERNAL_ERROR"));
    }
    const operation = url.searchParams.get("operation");
    const items = cursor
      ? [row(1, "installationAdministrators.create")]
      : operation
      ? [row(3, operation)]
      : [row(3, "installationSettings.update"), row(2, "auth.password.change")];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items,
        nextCursor: cursor || operation ? null : "next-page",
      }),
    });
  });
  return seen;
}

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("installation audit log lists events newest first and loads older pages", async ({ page }) => {
      const seen = await installationAuditFixture(page);
      await page.goto("/installation/audit");
      await expect(page.getByRole("heading", { name: "Activity log" }).first())
        .toBeVisible();
      const more = page.getByRole("button", { name: "Load older events" });
      await expect(more).toHaveAttribute("data-variant", "secondary");
      const moreBox = await more.boundingBox();
      expect(moreBox!.width).toBeLessThan(300);
      if (!isPhone(page)) {
        const timeBox = await page.locator("tbody time").first().boundingBox();
        expect(timeBox!.height).toBeLessThan(24);
      }
      await expect(
        eventText(page, "Installation settings updated"),
      )
        .toBeVisible();
      await expect(eventText(page, "Password changed"))
        .toBeVisible();
      await shot(page, "installation-audit");
      await page.getByRole("button", { name: "Load older events" }).click();
      await expect(
        eventText(page, "Installation administrator added"),
      )
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Load older events" }))
        .toHaveCount(0);
      expect(seen.some((search) => search.includes("cursor=next-page")))
        .toBe(true);
      // The button that was pressed is gone: focus is on the first row that load added.
      await expect(
        eventRow(page, "Installation administrator added"),
      ).toBeFocused();
    });

    test("a failed load of older events leaves focus on the button that retries it, then on the first new row", async ({ page }) => {
      await installationAuditFixture(page, { failOlderOnce: true });
      await page.goto("/installation/audit");
      const more = page.getByRole("button", { name: "Load older events" });
      await more.click();
      // The banner and the table both say so.
      await expect(
        page.getByText("The activity log could not be loaded", { exact: false })
          .first(),
      ).toBeVisible();
      await expect(more).toBeFocused();
      await more.click();
      await expect(
        eventRow(page, "Installation administrator added"),
      ).toBeFocused();
    });

    test("action filter narrows the list through the server query", async ({ page }) => {
      const seen = await installationAuditFixture(page);
      await page.goto("/installation/audit");
      await page.getByLabel("Action").selectOption("auth.password.change");
      await expect(eventText(page, "Password changed"))
        .toBeVisible();
      await expect(
        eventText(page, "Installation settings updated"),
      )
        .toHaveCount(0);
      expect(
        seen.some((search) =>
          search.includes("operation=auth.password.change")
        ),
      ).toBe(true);
    });

    test("the installation log shows its loading, empty and failed states", async ({ page }) => {
      const held = heldRequests();
      await installationAuditFixture(page);
      await page.route("**/v1/installation/audit-events**", held.hold);
      await page.goto("/installation/audit");
      await expect(
        page.getByRole("status", { name: "Loading the activity log." }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Activity log", level: 1 }),
      )
        .toBeVisible();
      await shot(page, "installation-loading");
      await page.unroute("**/v1/installation/audit-events**", held.hold);
      await held.release();

      await installationAuditFixture(page, { empty: true });
      await page.goto("/installation/audit");
      await expect(page.getByText("Nothing has been recorded yet"))
        .toBeVisible();
      await shot(page, "installation-empty");

      await installationAuditFixture(page, { failReads: true });
      await page.goto("/installation/audit");
      await expect(page.getByTestId("audit-error")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      await shot(page, "installation-error");
    });

    test("a refusal clears the table and shows the forbidden notice", async ({ page }) => {
      await installationAuditFixture(page, { forbidden: true });
      await page.goto("/installation/audit");
      await expect(
        page.getByText("Only administrators can read the activity log."),
      ).toBeVisible();
      await expect(page.getByRole("table")).toHaveCount(0);
    });
  });
}

const ADA_ID = "00000000-0000-4000-8000-0000000000a1";
const BOT_ID = "00000000-0000-4000-8000-0000000000a2";

function orgRow(
  index: number,
  overrides: Partial<Row> = {},
): Row {
  return {
    ...row(index, "organizationMemberships.update"),
    organizationId: MOCK_ORGANIZATION_ID,
    principalId: ADA_ID,
    resourceType: "organization_membership",
    resourceId: BOT_ID,
    ...overrides,
  };
}

async function organizationAuditFixture(
  page: Page,
  options: {
    items?: Row[];
    failReads?: boolean;
    retentionDays?: number;
    exportTruncated?: boolean;
  } = {},
) {
  await mockAuthenticatedSession(page);
  const state = {
    retentionDays: (options.retentionDays ?? null) as number | null,
    exportQuery: "",
    reads: 0,
    failing: options.failReads === true,
  };
  await page.route("**/v1/audit-events/export**", (route) => {
    state.exportQuery = new URL(route.request().url()).search;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        filename: "audit-events.jsonl",
        contentType: "application/x-ndjson",
        lineCount: 0,
        truncated: options.exportTruncated === true,
        content: "",
      }),
    });
  });
  await page.route("**/v1/audit-events?**", (route) => {
    state.reads += 1;
    if (state.failing) return route.fulfill(problem(500, "INTERNAL_ERROR"));
    const operation = new URL(route.request().url()).searchParams.get(
      "operation",
    );
    const items = (options.items ?? []).filter((item) =>
      !operation || item.operation === operation
    );
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, nextCursor: null }),
    });
  });
  await page.route("**/v1/principals**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          [ADA_ID, "Ada Rivera", "human"],
          [BOT_ID, "Release bot", "service"],
        ].map(([id, displayName, principalType]) => ({
          id,
          principalType,
          createdByPrincipalId: null,
          displayName,
          disabledAt: null,
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:00.000Z",
          version: 1,
        })),
        nextCursor: null,
      }),
    }));
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: MOCK_ORGANIZATION_ID,
          name: "Fixture Org",
          slug: "fixture-org",
          logo: null,
          metadata: {},
          defaultLocale: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
          version: 1,
        }),
      }),
  );
  await page.route("**/v1/audit-retention", (route) => {
    if (route.request().method() === "PATCH") {
      state.retentionDays =
        (route.request().postDataJSON() as { retentionDays: number | null })
          .retentionDays;
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        retentionDays: state.retentionDays,
        version: 1,
        updatedAt: "2026-10-13T00:00:00.000Z",
      }),
    });
  });
  return state;
}

test.describe("organization audit log", () => {
  test("offline, a period never read says so instead of loading, and loads when back", async ({ page, context }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    const rows = page.locator('[data-paged-list="audit"]');
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await goOffline(page);
    await page.getByLabel("Period").selectOption("7");
    await expect(
      page.getByRole("status").filter({
        hasText:
          "You’re offline. The activity log for this period loads when the connection is back.",
      }),
    ).toBeVisible();
    await expect(page.getByLabel("Period")).toHaveValue("7");
    await expect(
      page.getByRole("status", { name: "Loading the activity log." }),
    )
      .toHaveCount(0);
    await expect(rows.getByText("Loading…")).toHaveCount(0);
    await context.setOffline(false);
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
  });

  test("offline with another read unanswered, a new period keeps the page and the choice", async ({ page, context }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.route("**/v1/plugin-pages**", () => {});
    await page.goto("/settings/audit");
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await goOffline(page);
    await page.getByLabel("Period").selectOption("7");
    await expect(
      page.getByRole("status").filter({
        hasText:
          "You’re offline. The activity log for this period loads when the connection is back.",
      }),
    ).toBeVisible();
    await expect(page.getByLabel("Period")).toHaveValue("7");
    await expect(page.getByTestId("status-offline")).toHaveCount(0);
    await context.setOffline(false);
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await expect(page.getByLabel("Period")).toHaveValue("7");
  });

  test("losing the connection during the first read shows the offline line until it is back", async ({ page, context }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    const unanswered = heldRequests();
    await page.route("**/v1/audit-events?**", unanswered.hold);
    await page.goto("/settings/audit");
    await expect(
      page.getByRole("status", { name: "Loading the activity log." }),
    )
      .toBeVisible();
    await goOffline(page);
    await page.getByLabel("Period").selectOption("7");
    const line = page.getByRole("status").filter({
      hasText:
        "You’re offline. The activity log for this period loads when the connection is back.",
    });
    await expect(line).toBeVisible();
    await expect(page.getByLabel("Period")).toHaveValue("7");
    await expect(page.getByTestId("status-offline")).toHaveCount(0);
    await page.unroute("**/v1/audit-events?**", unanswered.hold);
    await unanswered.release();
    await context.setOffline(false);
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
  });

  test("offline, a read being asked again after it failed does not swap the page away", async ({ page }) => {
    const state = await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    state.failing = true;
    await page.getByLabel("Period").selectOption("7");
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    let asked!: () => void;
    const held = new Promise<void>((resolve) => {
      asked = resolve;
    });
    await page.route("**/v1/audit-events?**", () => asked());
    await retry.click();
    await held;
    await goOffline(page);
    await page.getByLabel("Period").selectOption("90");
    await expect(
      page.getByRole("status").filter({
        hasText:
          "You’re offline. The activity log for this period loads when the connection is back.",
      }),
    ).toBeVisible();
    await expect(page.getByTestId("status-offline")).toHaveCount(0);
  });

  test("filters sit on one row at their natural width and the caption is not shown", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    const action = page.getByLabel("Action");
    const period = page.getByLabel("Period");
    await expect(action).toBeVisible();
    const [a, p] = [await action.boundingBox(), await period.boundingBox()];
    expect(Math.abs(a!.y - p!.y)).toBeLessThan(4);
    expect(a!.width).toBeLessThan(400);
    expect(p!.width).toBeLessThan(300);
    // The table keeps its name for assistive technology but draws no caption.
    await expect(page.getByRole("table", { name: "Activity log events" }))
      .toBeVisible();
    const caption = await page.locator("caption").boundingBox();
    expect(caption === null || caption.width <= 1).toBe(true);
    await expect(
      page.getByText(
        "Changes to members, roles and settings in Fixture Org, newest first.",
      ),
    ).toBeVisible();
    await shot(page, "audit-list");
  });

  test("actors and targets are names or a kind with a short identifier, never a bare id", async ({ page }) => {
    await organizationAuditFixture(page, {
      items: [
        orgRow(3),
        orgRow(2, {
          principalId: null,
          resourceType: "organization_role",
          resourceId: "7c1d4a52-1111-4111-8111-aaaaaaaaaaaa",
        }),
      ],
    });
    await page.goto("/settings/audit");
    const first = eventRow(page, "Ada Rivera");
    await expect(first).toContainText("Member · Release bot");
    const second = eventRow(page, "System");
    await expect(second).toContainText("Organization role");
    await expect(second).toContainText("7c1d4a52");
    // The full identifier is a hover title, not the cell.
    await expect(second).not.toContainText("7c1d4a52-1111");
  });

  test("a failed event is a red badge and a row opens the full event", async ({ page }) => {
    await organizationAuditFixture(page, {
      items: [
        orgRow(3, { outcome: "failed" as never }),
        orgRow(2),
      ],
    });
    await page.goto("/settings/audit");
    const failed = eventRow(page, "Failed");
    await expect(failed.locator('[data-slot="badge"]')).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    await shot(page, "audit-failed");
    await eventRow(page, "Failed").getByRole(
      "button",
    ).first().click();
    const detail = page.getByTestId("audit-event-detail");
    // The sheet is titled by the action, shows the outcome as the row's badge
    // and keeps identifiers in a muted code line.
    await expect(page.getByRole("dialog", { name: "Member changed" }))
      .toBeVisible();
    await expect(detail.locator('[data-slot="badge"]')).toHaveAttribute(
      "data-variant",
      "destructive",
    );
    await expect(detail.locator('[data-slot="data-text"]').first())
      .toContainText("00000000-0000-4000-8000-0000000000a1");
    await expect(detail).toContainText("Ada Rivera");
    await expect(detail).toContainText("Member · Release bot");
    await expect(detail).toContainText("Failed");
    await expect(detail).toContainText("request-3");
    await expect(detail).toContainText("Reason");
    await expect(detail).toContainText("No reason was recorded.");
    await shot(page, "audit-event-sheet", [], { windowOnly: true });
  });

  test("the log, its states and retention sit in panels under a header that stays while loading", async ({ page }) => {
    const state = await organizationAuditFixture(page, {
      items: [
        orgRow(3),
        orgRow(2, { outcome: "failed" as never }),
        orgRow(1, {
          principalId: null,
          resourceType: "organization_role",
          resourceId: "7c1d4a52-1111-4111-8111-aaaaaaaaaaaa",
        }),
      ],
    });
    const hang = heldRequests();
    await page.route("**/v1/audit-events?**", hang.hold);
    await page.goto("/settings/audit");
    const loading = page.getByTestId("audit-loading");
    await expect(
      loading.getByRole("status", { name: "Loading the activity log." }),
    )
      .toBeVisible();
    if (!isPhone(page)) {
      await expect(loading.getByRole("columnheader", { name: "When" }))
        .toBeVisible();
      await expect(loading.locator('[data-slot="skeleton"]').first())
        .toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "Activity log", level: 1 }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
    await expect(page.getByLabel("Action")).toBeVisible();
    await shot(page, "audit-loading");
    await page.unroute("**/v1/audit-events?**", hang.hold);
    await hang.release();
    await page.reload();
    const log = page.getByTestId("audit-log");
    await expect(log.locator('[data-paged-list="audit"]')).toBeVisible();
    await expect(log).toHaveAttribute("data-slot", "card");
    const system = eventRow(page, "System");
    await expect(system).toContainText("Organization role");
    await expect(system).toContainText("7c1d4a52");
    await expect(page.getByTestId("audit-retention")).toHaveAttribute(
      "data-slot",
      "card",
    );
    await expect(loading).toHaveCount(0);
    await shot(page, "audit-populated");
    state.failing = true;
    await page.getByLabel("Period").selectOption("7");
    const failed = page.getByTestId("audit-error");
    await expect(failed).toHaveAttribute("data-slot", "load-failed");
    await expect(failed.getByRole("button", { name: "Try again" }))
      .toBeVisible();
    await expect(log).toHaveCount(0);
  });

  test("the retention sentence follows the choice and Save says why it is off", async ({ page }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    const retention = page.getByTestId("audit-retention");
    await expect(retention.getByText("Events are kept forever.")).toBeVisible();
    const save = retention.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await expect(save).toHaveAccessibleDescription(
      "Change the retention to save.",
    );
    await expect(retention.getByText("Change the retention to save."))
      .toBeVisible();
    await retention.getByLabel("Keep events for").selectOption("90");
    await expect(
      retention.getByText(
        "Events older than 90 days are deleted automatically, except those still needed as release evidence.",
      ),
    ).toBeVisible();
    await expect(retention.getByText("Events are kept forever.")).toHaveCount(
      0,
    );
    await expect(retention.getByText("Change the retention to save."))
      .toHaveCount(0);
    await expect(save).toBeEnabled();
  });

  test("retention shows no value while it loads or when it could not be read", async ({ page }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    const hang = heldRequests();
    await page.route("**/v1/audit-retention", hang.hold);
    await page.goto("/settings/audit");
    const retention = page.getByTestId("audit-retention");
    await expect(retention.getByRole("status", { name: "Loading retention." }))
      .toBeVisible();
    await expect(retention.getByLabel("Keep events for")).toHaveCount(0);
    await shot(page, "audit-retention-loading");
    await page.unroute("**/v1/audit-retention", hang.hold);
    await hang.release();
    await page.route(
      "**/v1/audit-retention",
      (route) => route.fulfill(problem(500, "INTERNAL_ERROR")),
    );
    await page.reload();
    await expect(retention.getByText("Retention could not be loaded."))
      .toBeVisible();
    await expect(retention.getByLabel("Keep events for")).toHaveCount(0);
    await expect(retention.getByRole("button", { name: "Try again" }))
      .toBeVisible();
    await shot(page, "audit-retention-error");
  });

  test("Export is a secondary button and a failed event shows the reason it recorded", async ({ page }) => {
    await organizationAuditFixture(page, {
      items: [
        orgRow(3, {
          outcome: "failed" as never,
          details: {
            reason: "The role was not found",
            targetRole: "admin",
          } as never,
        }),
      ],
    });
    await page.goto("/settings/audit");
    await expect(page.getByRole("button", { name: "Export" }))
      .toHaveAttribute("data-variant", "secondary");
    await eventRow(page, "Failed").getByRole("button").first().click();
    const detail = page.getByTestId("audit-event-detail");
    await expect(detail.getByText("The role was not found")).toBeVisible();
    await expect(detail).toContainText("Reason");
    await expect(detail).toContainText("Target role");
    await expect(detail).toContainText("admin");
    await expect(detail).not.toContainText("No reason was recorded.");
    await shot(page, "audit-failed-reason", [], { windowOnly: true });
  });

  test("the reason comes from the reason key before the code and an unknown member is not a service account", async ({ page }) => {
    await organizationAuditFixture(page, {
      items: [
        orgRow(3, {
          outcome: "failed" as never,
          principalId: "00000000-0000-4000-8000-0000000000ff",
          details: {
            code: "ROLE_MISSING",
            reason: "The role was not found",
          } as never,
        }),
      ],
    });
    await page.goto("/settings/audit");
    await eventRow(page, "Failed").getByRole("button").first().click();
    const detail = page.getByTestId("audit-event-detail");
    const reason = detail.getByText("Reason", { exact: true }).locator("..");
    await expect(reason).toContainText("The role was not found");
    await expect(reason).not.toContainText("ROLE_MISSING");
    await expect(detail).toContainText("Code");
    await expect(detail).toContainText("ROLE_MISSING");
    await expect(detail).toContainText("Unknown member");
    await expect(detail).not.toContainText("Service account");
  });

  test("an empty result sits in a panel with a bold title and its next step", async ({ page }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await page.getByLabel("Action").selectOption("scimConnection.rotate");
    const empty = page.getByTestId("audit-empty");
    await expect(empty).toHaveAttribute("data-slot", "card");
    await expect(empty.getByRole("heading")).toContainText(
      "No events match these filters",
    );
    await expect(empty.getByRole("button", { name: "Clear filters" }))
      .toBeVisible();
    await expect(empty.getByText("Try a different action or a longer period."))
      .toBeVisible();
  });

  test("an empty result offers Clear filters; nothing recorded says why", async ({ page }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await page.getByLabel("Action").selectOption("scimConnection.rotate");
    await expect(page.getByText("No events match these filters")).toBeVisible();
    await shot(page, "audit-empty-filtered");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();

    const none = await page.context().newPage();
    await organizationAuditFixture(none, { items: [] });
    await none.goto("/settings/audit");
    await expect(none.getByText("Nothing has been recorded yet")).toBeVisible();
    await expect(
      none.getByText(
        "Changes to settings, members and sign-in appear here as they happen.",
      ),
    ).toBeVisible();
    await expect(none.getByRole("button", { name: "Clear filters" }))
      .toHaveCount(0);
    await shot(none, "audit-empty-none");
  });

  test("a failed load shows a retry that works and returns focus to the heading", async ({ page }) => {
    const state = await organizationAuditFixture(page, {
      items: [orgRow(3)],
      failReads: true,
    });
    await page.goto("/settings/audit");
    await expect(page.getByText("The activity log could not be loaded"))
      .toBeVisible();
    await expect(page.getByText("Check your connection, then try again."))
      .toBeVisible();
    await expect(page.getByTestId("audit-error")).toHaveAttribute(
      "data-slot",
      "load-failed",
    );
    await shot(page, "audit-error");
    state.failing = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(eventRow(page, "Ada Rivera").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Activity log", level: 1 }))
      .toBeFocused();
  });

  test("with the side rail open each cell keeps its time and outcome inside its own column", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    const row = eventRow(page, "Ada Rivera").first();
    await expect(row).toBeVisible();
    const overflowing = await row.locator("td").evaluateAll((cells) =>
      cells.filter((cell) => cell.scrollWidth > cell.clientWidth).length
    );
    expect(overflowing).toBe(0);
  });

  test("Export sits in the side rail and retention is a quiet section below the log", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    await expect(
      page.locator('[data-slot="page-rail"]').getByRole("button", {
        name: "Export",
      }),
    ).toBeVisible();
    const retention = page.getByTestId("audit-retention");
    await expect(retention.getByRole("heading", { name: "Retention" }))
      .toBeVisible();
    await expect(
      retention.getByText("Events are kept forever."),
    ).toBeVisible();
    // The log comes first, retention after it.
    const log = await page.locator('[data-paged-list="audit"]').boundingBox();
    const section = await retention.boundingBox();
    expect(section!.y).toBeGreaterThan(log!.y);
    await expect(
      page.getByTestId("audit-organization").locator(
        '[data-slot="button"][data-variant="default"]:visible',
      ),
    ).toHaveCount(0);
    await expect(eventRow(page, "Ada Rivera").first()).toContainText(
      "Member · Release bot",
    );
    await shot(page, "audit-retention");
  });

  test("the audit action filter says token", async ({ page }) => {
    await organizationAuditFixture(page, { items: [orgRow(3)] });
    await page.goto("/settings/audit");
    await expect(
      page.getByLabel("Action").locator("option", {
        hasText: "SCIM token rotated",
      }),
    ).toHaveCount(1);
  });

  test("the retention period is explained beside the Period filter", async ({ page }) => {
    await organizationAuditFixture(page, {
      items: [orgRow(3)],
      retentionDays: 90,
    });
    await page.goto("/settings/audit");
    await page.getByRole("button", { name: "How long events are kept" })
      .focus();
    await expect(page.getByText("Events are kept for 90 days.")).toBeVisible();
    await shot(page, "audit-retention-help");
  });
});

test.describe("organization audit export and retention", () => {
  test("export downloads a window and retention saves", async ({ page }) => {
    const state = await organizationAuditFixture(page);
    await page.goto("/settings/audit");
    await page.getByRole("button", { name: "Export" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download JSON Lines" }).click();
    expect((await download).suggestedFilename()).toBe("audit-events.jsonl");
    expect(state.exportQuery).toContain("since=");
    // Save waits for a change; the page has one primary action, Export.
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await page.getByLabel("Keep events for").selectOption("90");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText("Retention saved.")).toBeVisible();
    expect(state.retentionDays).toBe(90);
  });

  test("a partial download explains both limits and keeps the dialog open", async ({ page }) => {
    await organizationAuditFixture(page, { exportTruncated: true });
    await page.goto("/settings/audit");
    await page.getByRole("button", { name: "Export" }).click();
    await page.getByLabel("Range").selectOption("7");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download JSON Lines" }).click();
    await download;
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveText(
      "The downloaded file doesn't include every event in this date range. Each export is limited to 10,000 events and 8 MiB. Try a shorter date range if one is available.",
    );
    await expect(page.getByLabel("Range")).toHaveValue("7");
    await expect(page.getByRole("button", { name: "Download JSON Lines" }))
      .toBeEnabled();
  });
});
