import { expect, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

type Status = "none" | "active" | "revoked";

const CREDENTIAL_ID = "00000000-0000-4000-8000-0000000000d1";
const SECRET = "bsc_playwrightSecretValue0123456789abcdefghij";

const credential = (
  id: string,
  status: "active" | "revoked" | "expired" = "active",
  lastUsedAt: string | null = null,
  expiresAt = "2026-12-31T12:00:00.000Z",
) => ({
  id,
  prefix: "bsc_play",
  status,
  expiresAt,
  lastUsedAt,
  createdAt: "2026-10-13T00:00:00.000Z",
  revokedAt: status === "revoked" ? "2026-10-14T00:00:00.000Z" : null,
});

function connection(status: Status, credentials = [credential(CREDENTIAL_ID)]) {
  return {
    status,
    id: status === "none" ? null : "00000000-0000-4000-8000-0000000000c1",
    baseUrl: status === "none"
      ? null
      : "http://127.0.0.1:5173/api/auth/scim/v2",
    createdAt: status === "none" ? null : "2026-10-13T00:00:00.000Z",
    credentials: status === "none" ? [] : credentials,
  };
}

const json = (status: number, body: unknown) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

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

async function scimFixture(
  page: Page,
  options: { initial: Status; forbidden?: boolean; hidden?: boolean },
) {
  await mockAuthenticatedSession(page);
  const state = { current: options.initial, calls: [] as string[] };
  await page.route("**/v1/scim-connection**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    state.calls.push(`${request.method()} ${path}`);
    if (options.forbidden) return route.fulfill(problem(403, "AUTH_FORBIDDEN"));
    // The real server answers a plain member's read with 404.
    if (options.hidden) {
      return route.fulfill(problem(404, "RESOURCE_NOT_FOUND"));
    }
    if (request.method() === "GET") {
      return route.fulfill(json(200, connection(state.current)));
    }
    if (path.endsWith("/revoke")) {
      state.current = "revoked";
      return route.fulfill(
        json(
          201,
          connection("revoked", [credential(CREDENTIAL_ID, "revoked")]),
        ),
      );
    }
    state.current = "active";
    return route.fulfill(
      json(201, { connection: connection("active"), token: SECRET }),
    );
  });
  return state;
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("an admin creates the connection and sees the token once", async ({ page }) => {
      const state = await scimFixture(page, {
        initial: "none",
      });
      await page.goto("/settings/scim");
      await expect(
        page.getByRole("heading", { name: "User provisioning", exact: true })
          .first(),
      ).toBeVisible();
      await page.getByRole("button", { name: "Set up provisioning" }).click();
      const once = page.getByTestId("scim-token-once");
      await expect(once).toContainText(SECRET);
      await expect(once).toContainText("not shown again");
      expect(state.calls).toContain("POST /v1/scim-connection");
      await page.getByRole("button", { name: "I have stored the token" })
        .click();
      await expect(page.getByTestId("scim-token-once")).toHaveCount(0);
      // The secret never reaches storage or a later read.
      const stored = await page.evaluate(() =>
        JSON.stringify({ ...localStorage }) +
        JSON.stringify({ ...sessionStorage })
      );
      expect(stored).not.toContain(SECRET);
      await page.reload();
      await expect(page.getByText(SECRET)).toHaveCount(0);
      await expect(page.getByText("http://127.0.0.1:5173/api/auth/scim/v2"))
        .toBeVisible();
    });

    test("rotate and revoke ask for confirmation", async ({ page }) => {
      const state = await scimFixture(page, {
        initial: "active",
      });
      await page.goto("/settings/scim");
      await page.getByRole("button", { name: "Rotate token", exact: true })
        .click();
      const dialog = page.getByRole("alertdialog", {
        name: "Rotate the token?",
      });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect(state.calls.filter((call) => call.includes("rotate"))).toEqual([]);
      await page.getByRole("button", { name: "Rotate token", exact: true })
        .click();
      await dialog.getByRole("button", { name: "Rotate token", exact: true })
        .click();
      await expect(page.getByTestId("scim-token-once")).toContainText(SECRET);
      await page.getByRole("button", { name: "I have stored the token" })
        .click();
      await page.getByRole("button", { name: "Revoke token", exact: true })
        .click();
      await page.getByRole("alertdialog", {
        name: "Revoke the token?",
      })
        .getByRole("button", { name: "Revoke token", exact: true }).click();
      await expect(page.getByText("Revoked").first()).toBeVisible();
      expect(state.calls).toContain("POST /v1/scim-connection/revoke");
    });

    test("a non-admin sees the forbidden notice and no controls", async ({ page }) => {
      await scimFixture(page, {
        initial: "none",
        forbidden: true,
      });
      await firstRender(
        () => page.goto("/settings/scim"),
        (timeout) =>
          expect(
            page.getByText(
              "Only organization administrators can manage SCIM provisioning.",
            ),
          ).toBeVisible({ timeout }),
      );
      await expect(page.getByRole("button", { name: "Set up provisioning" }))
        .toHaveCount(0);
    });

    test("sits under the Settings breadcrumb", async ({ page }) => {
      test.skip(viewport.name === "phone", "a phone shows the section title");
      await scimFixture(page, { initial: "none" });
      await page.goto("/settings/scim");
      const trail = page.getByRole("navigation", { name: "Breadcrumb" });
      await expect(trail.getByText("User provisioning", { exact: true }))
        .toBeVisible();
      await expect(trail.getByText("Settings", { exact: true })).toBeVisible();
      await expect(trail.getByText("Organization", { exact: true }))
        .toHaveCount(0);
    });

    test("sits in the same column and uses the same buttons as the SSO page", async ({ page }) => {
      await scimFixture(page, { initial: "active" });
      await page.goto("/settings/scim");
      await expect(page.getByRole("button", { name: "Rotate token" }))
        .toBeVisible();
      await shot(page, "scim-connection");
      const column = (await page.getByTestId("scim-connection").boundingBox())!;
      if (viewport.name === "desktop") {
        // The settings column every settings page shares: 760 px, from the same left edge.
        expect(Math.round(column.width)).toBe(760);
      }
      // Every button on the page is the default Button inside a settings page: 44 px.
      const buttons = page.getByTestId("scim-connection").locator(".ui-button");
      const count = await buttons.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        const box = await buttons.nth(index).boundingBox();
        if (box) expect(Math.round(box.height)).toBe(44);
      }
    });

    test("credentials are a table on a wide screen and a list of rows on a phone", async ({ page }) => {
      await scimFixture(page, { initial: "active" });
      await page.route(
        "**/v1/scim-connection",
        (route) =>
          route.request().method() === "GET"
            ? route.fulfill(
              json(
                200,
                connection("active", [
                  credential(
                    "00000000-0000-4000-8000-0000000000d1",
                    "active",
                    "2026-11-11T12:00:00.000Z",
                  ),
                  credential("00000000-0000-4000-8000-0000000000d2", "active"),
                  credential("00000000-0000-4000-8000-0000000000d3", "revoked"),
                  credential("00000000-0000-4000-8000-0000000000d4", "expired"),
                ]),
              ),
            )
            : route.fallback(),
      );
      await page.goto("/settings/scim");
      await expect(page.getByText("bsc_play").first()).toBeVisible();
      await shot(page, "scim-credentials");
      const list = page.getByTestId("scim-credentials-list");
      if (viewport.name === "desktop") {
        await expect(list).toHaveCount(0);
        await expect(page.getByRole("table", { name: "SCIM tokens" }))
          .toBeVisible();
        return;
      }
      await expect(page.getByRole("table", { name: "SCIM tokens" }))
        .toHaveCount(0);
      const rows = list.getByRole("listitem");
      await expect(rows).toHaveCount(4);
      // Line 1 is the credential and its status; line 2 the dates, short, with no time.
      await expect(rows.nth(0)).toContainText("bsc_play…");
      await expect(rows.nth(0)).toContainText("Status: Active");
      await expect(rows.nth(0)).toContainText(
        "Expires Dec 31, 2026 · Last used Nov 11, 2026",
      );
      await expect(rows.nth(1)).toContainText(
        "Expires Dec 31, 2026 · Never used",
      );
      await expect(rows.nth(2)).toContainText("Status: Revoked");
      await expect(rows.nth(3)).toContainText("Status: Expired");
      // No date wraps: each detail line is one line tall.
      const detail = await rows.nth(0).locator("[class*='detail']").first()
        .boundingBox();
      if (detail) expect(detail.height).toBeLessThan(28);
      const revoke = page.getByRole("button", {
        name: "Revoke token",
        exact: true,
      });
      await expect(revoke).toBeVisible();
      const heading = await page.getByRole("heading", {
        name: "Your SCIM token",
      })
        .boundingBox();
      expect((await revoke.boundingBox())!.y).toBeLessThan(
        (await rows.nth(0).boundingBox())!.y,
      );
      expect(heading).not.toBeNull();
    });

    test("the lifetime select and Set up provisioning have a gap between them", async ({ page }) => {
      await scimFixture(page, { initial: "none" });
      await page.goto("/settings/scim");
      // The create form's own select; the rotate dialog holds another one.
      const select = page.getByRole("combobox", { name: "Token lifetime" })
        .first();
      const create = page.getByRole("button", { name: "Set up provisioning" });
      await expect(create).toBeVisible();
      const selectBox = (await select.boundingBox())!;
      const createBox = (await create.boundingBox())!;
      const gap = createBox.y - (selectBox.y + selectBox.height);
      // The standard field gap, not touching.
      expect(gap).toBeGreaterThanOrEqual(8);
    });

    test("a connection that is not set up explains provisioning and offers one action", async ({ page }) => {
      await scimFixture(page, { initial: "none" });
      await page.goto("/settings/scim");
      await expect(page.getByText("Provisioning is not set up")).toBeVisible();
      await expect(
        page.getByText(
          "When it is on, people you add or remove in your identity provider are added or removed here.",
        ),
      ).toBeVisible();
      await expect(page.getByTestId("scim-status")).toHaveText("Not set up");
      await expect(page.getByRole("button", { name: "Set up provisioning" }))
        .toHaveCount(1);
      await shot(page, "scim-not-set-up");
    });

    test("a connection shows the setup guide, a copyable address and the roles table", async ({ page }) => {
      await scimFixture(page, { initial: "active" });
      await page.goto("/settings/scim");
      await expect(page.getByTestId("scim-status")).toHaveText("Connected");
      const guide = page.getByTestId("scim-setup-guide");
      await expect(guide.getByRole("listitem")).toHaveCount(3);
      await expect(guide).toContainText("Copy the address");
      await expect(guide).toContainText("Create a token");
      await expect(guide).toContainText(
        "Paste both into your identity provider",
      );
      await expect(page.getByText("SCIM address")).toBeVisible();
      await expect(page.getByText("Access token")).toBeVisible();
      await shot(page, "scim-connected");
      // One press on Copy either copies or says the browser refused.
      await page.getByRole("button", { name: "Copy address" }).click();
      await expect(
        page.getByText(/^Copied$|did not allow copying/).first(),
      ).toBeVisible();
      const roles = page.getByRole("table", { name: "Roles from groups" });
      await expect(roles.getByRole("columnheader")).toHaveText([
        "Group name in your provider",
        "Role in Bakery",
      ]);
      await expect(roles.getByRole("row")).toHaveCount(5);
      await expect(roles.getByRole("row").nth(1)).toContainText(
        "bakery-adminAdmin",
      );
      await expect(
        page.getByText(
          "Anyone who is in none of these groups joins as a Viewer. Other groups are ignored.",
        ),
      ).toBeVisible();
    });

    test("the setup guide goes away once the identity provider has used a token", async ({ page }) => {
      await scimFixture(page, { initial: "active" });
      await page.route(
        "**/v1/scim-connection",
        (route) =>
          route.request().method() === "GET"
            ? route.fulfill(
              json(
                200,
                connection("active", [
                  credential(
                    CREDENTIAL_ID,
                    "active",
                    "2026-11-11T12:00:00.000Z",
                  ),
                ]),
              ),
            )
            : route.fallback(),
      );
      await page.goto("/settings/scim");
      await expect(page.getByTestId("scim-status")).toHaveText("Connected");
      await expect(page.getByTestId("scim-setup-guide")).toHaveCount(0);
    });

    test("a token that expires within 14 days warns and offers Rotate; an expired one says provisioning stopped", async ({ page }) => {
      await scimFixture(page, { initial: "active" });
      const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
      await page.route(
        "**/v1/scim-connection",
        (route) =>
          route.request().method() === "GET"
            ? route.fulfill(
              json(
                200,
                connection("active", [
                  credential(CREDENTIAL_ID, "active", null, soon),
                ]),
              ),
            )
            : route.fallback(),
      );
      await page.goto("/settings/scim");
      const warning = page.getByTestId("scim-token-expiring");
      await expect(warning).toContainText("This token expires on");
      await expect(warning).toContainText(
        "Rotate it before then or provisioning stops.",
      );
      await shot(page, "scim-token-expiring");
      await warning.getByRole("button", { name: "Rotate token" }).click();
      await expect(
        page.getByRole("alertdialog", { name: "Rotate the token?" }),
      ).toBeVisible();

      await page.unroute("**/v1/scim-connection");
      await page.route(
        "**/v1/scim-connection",
        (route) =>
          route.request().method() === "GET"
            ? route.fulfill(
              json(
                200,
                connection("active", [
                  credential(
                    CREDENTIAL_ID,
                    "expired",
                    null,
                    "2026-10-01T12:00:00.000Z",
                  ),
                ]),
              ),
            )
            : route.fallback(),
      );
      await page.reload();
      await expect(page.getByTestId("scim-status")).toHaveText("Token expired");
      await expect(page.getByTestId("scim-token-expired")).toContainText(
        "provisioning has stopped",
      );
      await expect(
        page.getByTestId("scim-token-expired").getByRole("button", {
          name: "Rotate token",
        }),
      ).toBeVisible();
      await shot(page, "scim-token-expired");
    });

    test("a refused read is an information notice, not an error alert", async ({ page }) => {
      await scimFixture(page, { initial: "none", forbidden: true });
      await page.goto("/settings/scim");
      const refusal =
        "Only organization administrators can manage SCIM provisioning.";
      await expect(page.getByText(refusal)).toBeVisible();
      await expect(page.getByTestId("scim-forbidden")).toContainText(refusal);
      await shot(page, "scim-forbidden");
      await expect(page.getByRole("alert").filter({ hasText: refusal }))
        .toHaveCount(0);
    });

    test("a member whose read the server answers with 404 sees the forbidden notice", async ({ page }) => {
      await scimFixture(page, { initial: "none", hidden: true });
      await page.goto("/settings/scim");
      await expect(
        page.getByText(
          "Only organization administrators can manage SCIM provisioning.",
        ),
      ).toBeVisible();
      await expect(page.getByText("could not be loaded", { exact: false }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "Set up provisioning" }))
        .toHaveCount(0);
    });
  });
}
