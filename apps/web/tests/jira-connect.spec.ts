import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

test.beforeEach(async ({ page, isMobile }) => {
  if (process.env.BAKERY_EVIDENCE_DIR && !isMobile) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
});

test.use({
  video: process.env.BAKERY_EVIDENCE_VIDEO === "1"
    ? { mode: "on", size: { width: 1440, height: 900 } }
    : "off",
});

const ORGANIZATION_PATH = "/settings/organization/integrations";
const CONNECTION_ID = "00000000-0000-4000-8000-0000000000c1";
const PROVIDER_ID = "fc820b79-684c-59ce-8449-918d1cdcebcc";
const STAMP = "2026-12-09T10:00:00.000Z";
const TOKEN = "ATATT-not-a-real-token-1234";

type Stored = { health: string; status: string; version: number } | null;

function problem(status: number, code: string, extra: Record<string, unknown>) {
  return {
    status,
    contentType: "application/problem+json",
    body: JSON.stringify({
      type: "https://bakery.example/problems/test",
      title: "Request refused",
      detail: "Request refused.",
      status,
      code,
      retryable: false,
      requestId: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
      ...extra,
    }),
  };
}

function connectionBody(stored: NonNullable<Stored>) {
  return {
    id: CONNECTION_ID,
    provider: "jira",
    label: "acme.atlassian.net",
    externalAccountId: "acme.atlassian.net",
    installationSettingsUrl: null,
    config: {
      site: "https://acme.atlassian.net",
      email: "ada@example.com",
      connectedAs: "Ada Lovelace",
    },
    secretId: null,
    health: stored.health,
    grantedScopeNames: null,
    removedBy: null,
    grantedScopes: null,
    createdBy: "00000000-0000-4000-8000-000000000001",
    status: stored.status,
    lastCheckedAt: stored.health === "unknown" ? null : STAMP,
    createdAt: STAMP,
    updatedAt: STAMP,
    version: stored.version,
  };
}

async function fixture(
  page: Page,
  options: {
    stored?: Stored;
    failure?: ReturnType<typeof problem>;
    role?: "admin" | "member";
    delayMs?: number;
  } = {},
) {
  const state = {
    stored: options.stored ?? null,
    failure: options.failure,
    sent: [] as unknown[],
    answered: 0,
    listed: 0,
  };
  await mockAuthenticatedSession(page);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: options.role ?? "admin",
          capabilities: [],
        },
      }),
  );
  const handle = async (route: import("@playwright/test").Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (method === "POST" && path === "/v1/integration-connections") {
      state.sent.push(request.postDataJSON());
      if (options.delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      if (state.failure !== undefined) {
        await route.fulfill(state.failure).catch(() => undefined);
        state.answered += 1;
        return;
      }
      state.stored = { health: "healthy", status: "enabled", version: 1 };
      await route.fulfill({
        status: 201,
        json: connectionBody(state.stored),
      }).catch(() => undefined);
      state.answered += 1;
      return;
    }
    if (method === "PATCH") {
      state.sent.push(request.postDataJSON());
      if (state.failure !== undefined) return route.fulfill(state.failure);
      state.stored = { health: "healthy", status: "enabled", version: 2 };
      return route.fulfill({ json: connectionBody(state.stored) });
    }
    if (method === "DELETE") {
      state.stored = { health: "unknown", status: "revoked", version: 3 };
      return route.fulfill({ json: connectionBody(state.stored) });
    }
    if (path === "/v1/integration-connections") {
      state.listed += 1;
      return route.fulfill({
        json: {
          items: state.stored === null ? [] : [connectionBody(state.stored)],
          nextCursor: null,
        },
      });
    }
    if (path.endsWith("/check") && method === "POST") {
      return route.fulfill({
        json: {
          health: "healthy",
          checkedAt: STAMP,
          connection: connectionBody(state.stored!),
        },
      });
    }
    if (state.stored === null) {
      return route.fulfill(problem(404, "NOT_FOUND", {}));
    }
    return route.fulfill({ json: connectionBody(state.stored) });
  };
  await page.route("**/v1/integration-connections", handle);
  await page.route("**/v1/integration-connections/**", handle);
  return state;
}

async function fillForm(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Jira site").fill("https://acme.atlassian.net/jira");
  await dialog.getByLabel("Atlassian account email").fill("ada@example.com");
  await dialog.getByRole("textbox", { name: /^API token/ }).fill(TOKEN);
  return dialog;
}

test.beforeEach(async ({ page }, info) => {
  if (info.project.name === "desktop") {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
});

test("Connect Jira names every empty field before anything is sent", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(ORGANIZATION_PATH);
  const row = page.getByTestId("provider-row-jira");
  await expect(row).toContainText(
    "Let Bakery read the Jira issues you tag in a task.",
  );
  await row.getByRole("button", { name: "Connect Jira" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(dialog).toContainText(
    "Enter your Jira site, such as acme.atlassian.net.",
  );
  await expect(dialog).toContainText(
    "Enter the email of your Atlassian account.",
  );
  await expect(dialog).toContainText("Paste the API token.");
  expect(state.sent).toEqual([]);
  await still(page, "jira-connect-empty");
});

test("Connect Jira sends the site, email and token once, then says who it is", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(ORGANIZATION_PATH);
  await page.getByRole("button", { name: "Connect Jira" }).click();
  const dialog = await fillForm(page);
  await expect(dialog.getByRole("textbox", { name: /^API token/ }))
    .toHaveAttribute(
      "type",
      "password",
    );
  await still(page, "jira-connect-filled");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByTestId("connection-announcement")).toContainText(
    "Jira is connected as Ada Lovelace.",
  );
  expect(state.sent).toEqual([
    {
      providerId: PROVIDER_ID,
      name: "acme.atlassian.net",
      settings: {},
      credentials: {
        site: "https://acme.atlassian.net",
        email: "ada@example.com",
        api_token: TOKEN,
      },
    },
  ]);
  await expect(page.getByText(/Connected as Ada Lovelace · Checked/))
    .toBeVisible();
  await expect(page.locator("body")).not.toContainText(TOKEN);
  await still(page, "jira-connected");
});

for (
  const [name, failure, sentence, field] of [
    [
      "a site that does not answer",
      problem(422, "UNPROCESSABLE", {
        issues: [{
          code: "site_not_found",
          path: ["credentials", "site"],
          message: "No site answers.",
        }],
      }),
      "No Jira Cloud site answers at acme.atlassian.net.",
      "Jira site",
    ],
    [
      "a rejected token",
      problem(422, "UNPROCESSABLE", {
        issues: [{
          code: "credentials_rejected",
          path: ["credentials"],
          message: "Rejected.",
        }],
      }),
      "Jira did not accept this email and token.",
      "API token",
    ],
    [
      "an account without Jira access",
      problem(422, "UNPROCESSABLE", {
        issues: [{
          code: "access_forbidden",
          path: ["credentials"],
          message: "Forbidden.",
        }],
      }),
      "This account cannot use Jira on acme.atlassian.net.",
      "API token",
    ],
    [
      "Jira slowing Bakery down",
      problem(429, "PROVIDER_QUOTA_EXCEEDED", {}),
      "Jira asked Bakery to slow down.",
      "API token",
    ],
    [
      "a site that cannot be reached",
      problem(503, "DEPENDENCY_UNAVAILABLE", {}),
      "Bakery could not reach acme.atlassian.net.",
      "API token",
    ],
    [
      "a save that failed after the check",
      problem(500, "INTERNAL", {}),
      "Jira accepted the token, but Bakery could not save the connection.",
      "API token",
    ],
    [
      "a Jira that is already connected",
      problem(409, "STATE_CONFLICT", { reason: "already_connected" }),
      "Jira is already connected for this organization. Reload to see it.",
      "API token",
    ],
  ] as const
) {
  test(
    "Connect Jira with " + name + " says so and keeps the form",
    async ({ page }) => {
      const state = await fixture(page, { failure });
      await page.goto(ORGANIZATION_PATH);
      await page.getByRole("button", { name: "Connect Jira" }).click();
      const dialog = await fillForm(page);
      await dialog.getByRole("button", { name: "Connect", exact: true })
        .click();
      const notice = dialog.getByRole("alert");
      await expect(notice).toContainText(sentence);
      await expect(notice).toContainText("Nothing was saved.");
      await expect(notice).toBeFocused();
      await expect(
        dialog.getByRole("textbox", { name: new RegExp("^" + field) }),
      ).toBeVisible();
      await expect(dialog.getByLabel("Jira site")).toHaveValue(
        "acme.atlassian.net",
      );
      expect(state.sent).toHaveLength(1);
      await still(page, "jira-failure-" + name.replaceAll(" ", "-"));
    },
  );
}

test("the Jira row shows on its own and the empty form opens untouched", async ({ page }) => {
  await fixture(page);
  await page.goto(ORGANIZATION_PATH);
  await expect(page.getByTestId("provider-row-jira")).toBeVisible();
  await still(page, "jira-available-row");
  await page.getByRole("button", { name: "Connect Jira" }).click();
  await expect(page.getByRole("dialog")).toContainText("Connect Jira");
  await still(page, "jira-dialog-untouched");
});

test("Checking shows while Jira answers, and Cancel discards the result", async ({ page }) => {
  const state = await fixture(page, { delayMs: 3000 });
  await page.goto(ORGANIZATION_PATH);
  await page.getByRole("button", { name: "Connect Jira" }).click();
  const dialog = await fillForm(page);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  const checking = dialog.getByRole("button", { name: "Checking…" });
  await expect(checking).toBeDisabled();
  await expect(dialog.getByLabel("Jira site")).toHaveAttribute("readonly", "");
  await still(page, "jira-checking");
  const listedBeforeCancel = state.listed;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => state.answered).toBe(1);
  await expect.poll(() => state.listed).toBeGreaterThan(listedBeforeCancel);
  await expect(page.getByTestId("connection-announcement")).toHaveCount(0);
  expect(state.sent).toHaveLength(1);
  await page.getByRole("button", { name: "Connect Jira" }).click();
  await fillForm(page);
  await page.getByRole("dialog").getByRole("button", {
    name: "Connect",
    exact: true,
  }).click();
  await expect(page.getByTestId("connection-announcement")).toContainText(
    "Jira is connected as Ada Lovelace.",
  );
  await expect(
    page.getByTestId("connected-list").getByText("Connected", { exact: true }),
  ).toBeVisible();
});

test("a member sees Jira without Connect, Replace token or Remove", async ({ page }) => {
  await fixture(page, {
    role: "member",
    stored: { health: "auth_required", status: "degraded", version: 1 },
  });
  await page.goto(ORGANIZATION_PATH);
  await expect(page.getByText("Jira no longer accepts the token."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Replace token" })).toHaveCount(
    0,
  );
  await still(page, "jira-member-row");
  await page.getByRole("link", { name: /acme\.atlassian\.net/ }).click();
  await expect(page.getByTestId("connection-details")).toContainText(
    "ada@example.com",
  );
  await expect(page.getByRole("button", { name: "Replace token" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Disconnect", exact: true }))
    .toHaveCount(0);
  await expect(page.getByTestId("connection-read-only")).toContainText(
    "Only organization administrators can change connections.",
  );
  await expect(page.getByTestId("connection-problem")).toContainText(
    "Ask an organization administrator to replace it.",
  );
  await still(page, "jira-member-page");
});

test("a removed Jira connection can be connected again", async ({ page }) => {
  await fixture(page, {
    stored: { health: "unknown", status: "revoked", version: 3 },
  });
  await page.goto(ORGANIZATION_PATH);
  await page.getByRole("button", { name: "Connect Jira" }).click();
  const dialog = await fillForm(page);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByTestId("connection-announcement")).toContainText(
    "Jira is connected as Ada Lovelace.",
  );
});

test("a failed token replacement keeps the old token and says so", async ({ page }) => {
  const state = await fixture(page, {
    stored: { health: "auth_required", status: "degraded", version: 1 },
    failure: problem(422, "UNPROCESSABLE", {
      issues: [{
        code: "credentials_rejected",
        path: ["credentials"],
        message: "Rejected.",
      }],
    }),
  });
  await page.goto(ORGANIZATION_PATH);
  await page.getByRole("link", { name: /acme\.atlassian\.net/ }).click();
  await page.getByRole("button", { name: "Replace token" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Replace the Jira token");
  await still(page, "jira-replace-dialog");
  await dialog.getByLabel("Atlassian account email").fill("ada@example.com");
  await dialog.getByRole("textbox", { name: /^API token/ }).fill(TOKEN);
  await dialog.getByRole("button", { name: "Save token" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The old token is still in use.",
  );
  expect(state.sent).toHaveLength(1);
  await still(page, "jira-replace-failure");
});

test("a stale connection asks for a reload instead of saying the token was accepted", async ({ page }) => {
  await fixture(page, {
    stored: { health: "auth_required", status: "degraded", version: 1 },
    failure: problem(412, "PRECONDITION_FAILED", {}),
  });
  await page.goto(ORGANIZATION_PATH);
  await page.getByRole("link", { name: /acme\.atlassian\.net/ }).click();
  await page.getByRole("button", { name: "Replace token" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Atlassian account email").fill("ada@example.com");
  await dialog.getByRole("textbox", { name: /^API token/ }).fill(TOKEN);
  await dialog.getByRole("button", { name: "Save token" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Reload the page and try again.",
  );
  await expect(dialog.getByRole("alert")).not.toContainText(
    "accepted the token",
  );
});

test("a Jira connection whose token stopped working is replaced from its page", async ({ page }) => {
  const state = await fixture(page, {
    stored: { health: "auth_required", status: "degraded", version: 1 },
  });
  await page.goto(ORGANIZATION_PATH);
  await expect(page.getByText("Jira no longer accepts the token."))
    .toBeVisible();
  await still(page, "jira-needs-token-row");
  await page.getByRole("link", { name: /acme\.atlassian\.net/ }).click();
  await expect(page.getByTestId("connection-problem")).toContainText(
    "Jira no longer accepts the token.",
  );
  await still(page, "jira-needs-token-page");
  await page.getByRole("button", { name: "Replace token" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Jira site")).toHaveValue(
    "acme.atlassian.net",
  );
  await expect(dialog.getByLabel("Jira site")).toHaveAttribute("readonly", "");
  await dialog.getByLabel("Atlassian account email").fill("ada@example.com");
  await dialog.getByRole("textbox", { name: /^API token/ }).fill(TOKEN);
  await dialog.getByRole("button", { name: "Save token" }).click();
  await expect(page.getByTestId("connection-announcement")).toContainText(
    "The new token works. Jira is connected as Ada Lovelace.",
  );
  await expect(page.getByTestId("connection-problem")).toHaveCount(0);
  expect(JSON.stringify(state.sent)).toContain(TOKEN);
  await still(page, "jira-replaced");
});

test("a Jira check that fails says so as an alert and can be repeated", async ({ page }) => {
  await fixture(page, {
    stored: { health: "healthy", status: "enabled", version: 1 },
  });
  await page.route(
    "**/v1/integration-connections/*/check",
    (route) => route.fulfill(problem(500, "INTERNAL_ERROR", {})),
  );
  await page.goto(ORGANIZATION_PATH + "/" + CONNECTION_ID);
  await page.getByRole("button", { name: "Check now" }).click();
  const failed = page.getByRole("alert").filter({
    hasText: "Bakery could not check Jira right now.",
  });
  await expect(failed).toBeVisible();
  await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(1);
});

test("removing a Jira connection asks first and says what stays", async ({ page }) => {
  await fixture(page, {
    stored: { health: "healthy", status: "enabled", version: 1 },
  });
  await page.goto(ORGANIZATION_PATH + "/" + CONNECTION_ID);
  await expect(page.getByTestId("permissions")).toContainText(
    "Read the issues and projects this account can see.",
  );
  await expect(page.getByTestId("connection-details")).toContainText(
    "ada@example.com",
  );
  const panel = page.getByTestId("connection-remove");
  await expect(panel).toContainText("Disconnect from Jira");
  await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Check again" })).toHaveCount(
    0,
  );
  await expect(panel.getByRole("button", { name: "Disconnect", exact: true }))
    .toHaveAttribute("data-variant", "destructive");
  await panel.getByRole("button", { name: "Disconnect", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(
    "revoke the token in your Atlassian account",
  );
  await still(page, "jira-remove-confirm");
  await confirm.getByRole("button", { name: "Disconnect", exact: true })
    .click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(ORGANIZATION_PATH);
});
