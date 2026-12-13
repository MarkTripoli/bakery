import { expect, type Locator, type Page, test } from "@playwright/test";
import { followInApp, goOffline } from "./helpers/go-offline.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectScene } from "./helpers/scene.ts";
import { stillReadStates } from "./helpers/read-states.ts";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

registerPageHealth(test);

const STAMP = "2026-12-01T09:00:00.000Z";
const LIST = "/installation/sandbox-providers";
const E2B_ID = "00000000-0000-4000-8000-000000008601";

type Provider = {
  id: string;
  organizationId: string;
  provider: string;
  providerName: string;
  region: string | null;
  timeLimitHours: number;
  spendCapUsdCents: number;
  status: "ready" | "key_rejected" | "not_tested";
  apiKeySet: boolean;
  credentialUpdatedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

const CHOICES = [
  { slug: "local-fake", name: "Local sandbox", needsHostedAccount: false },
  { slug: "e2b", name: "E2B", needsHostedAccount: true },
];

const provider = (patch: Partial<Provider> = {}): Provider => ({
  id: E2B_ID,
  organizationId: MOCK_ORGANIZATION_ID,
  provider: "e2b",
  providerName: "E2B",
  region: null,
  timeLimitHours: 4,
  spendCapUsdCents: 1000,
  status: "not_tested",
  apiKeySet: true,
  credentialUpdatedAt: STAMP,
  lastUsedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  version: 1,
  ...patch,
});

const json = (body: unknown, status = 200) => ({
  status,
  contentType: status >= 400 ? "application/problem+json" : "application/json",
  body: JSON.stringify(body),
});

async function sandboxFixture(
  page: Page,
  options: {
    providers?: Provider[];
    choices?: typeof CHOICES;
    testResult?: Record<string, unknown>;
    testHeld?: Promise<void>;
  } = {},
) {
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
  const providers = options.providers ?? [];
  const seen = {
    creates: [] as Record<string, unknown>[],
    updates: [] as { body: Record<string, unknown>; ifMatch: string | null }[],
    tests: [] as Record<string, unknown>[],
  };
  await page.route(
    (url) => url.pathname === "/v1/installation/sandbox-providers",
    (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        return route.fulfill(
          json({
            items: providers,
            choices: options.choices ?? CHOICES,
            nextCursor: null,
          }),
        );
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      seen.creates.push(body);
      const made = provider({
        id: "00000000-0000-4000-8000-000000008602",
        provider: String(body.provider),
        providerName: CHOICES.find((choice) => choice.slug === body.provider)
          ?.name ?? "",
        timeLimitHours: Number(body.timeLimitHours),
        spendCapUsdCents: Number(body.spendCapUsdCents),
        apiKeySet: body.apiKey !== undefined,
      });
      providers.push(made);
      return route.fulfill(json(made, 201));
    },
  );
  await page.route(
    /\/v1\/installation\/sandbox-providers\/[^/]+$/,
    (route) => {
      const request = route.request();
      const id = new URL(request.url()).pathname.split("/").at(-1);
      const at = providers.findIndex((entry) => entry.id === id);
      const body = request.postDataJSON() as Record<string, unknown>;
      seen.updates.push({
        body,
        ifMatch: request.headers()["if-match"] ?? null,
      });
      providers[at] = {
        ...providers[at],
        ...(typeof body.spendCapUsdCents === "number"
          ? { spendCapUsdCents: body.spendCapUsdCents }
          : {}),
        ...(body.apiKey === undefined ? {} : { status: "not_tested" }),
        version: providers[at].version + 1,
      };
      return route.fulfill(json(providers[at]));
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/installation/sandbox-provider-tests",
    async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      seen.tests.push(body);
      await options.testHeld;
      const result = options.testResult ??
        { ok: true, seconds: 2, reason: null, status: "ready" };
      const at = providers.findIndex((entry) => entry.id === body.id);
      if (at >= 0) {
        providers[at] = {
          ...providers[at],
          status: result.status as Provider["status"],
          version: providers[at].version + 1,
        };
      }
      return route.fulfill(json(result));
    },
  );
  return { seen, providers };
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: sandbox providers`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("with no provider the page says work runs on your own machines and Add provider opens a page", async ({ page }) => {
      await sandboxFixture(page);
      await page.goto(LIST);
      await expect(
        page.getByRole("heading", { name: "Sandbox providers", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText("No sandbox provider yet")).toBeVisible();
      await expect(page.getByText("Work runs on your own machines."))
        .toBeVisible();
      await still(page, "sandbox-empty");
      await page.getByRole("button", { name: "Add provider" }).click();
      await expect(page).toHaveURL(/\/installation\/sandbox-providers\/new$/);
      await expect(
        page.getByRole("heading", { name: "Add a sandbox provider", level: 1 }),
      ).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("with no provider to offer neither page leads to an empty form", async ({ page }) => {
      await sandboxFixture(page, { choices: [] });
      const nothing = page.getByText(
        "This version of Bakery has no sandbox provider to add. Work runs on your own machines.",
      );
      await page.goto(LIST);
      await expect(nothing).toBeVisible();
      await expect(page.getByText("No sandbox provider yet")).toBeVisible();
      await expect(page.getByRole("button", { name: "Add provider" }))
        .toHaveCount(0);
      await still(page, "sandbox-none-to-add");
      await page.goto(`${LIST}/new`);
      await expect(nothing).toBeVisible();
      await expect(page.getByLabel("Spend cap per sandbox (USD)"))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
      await page.getByRole("button", { name: "Back to sandbox providers" })
        .click();
      await expect(page).toHaveURL(/\/installation\/sandbox-providers$/);
    });

    test("with every offered provider already added the new page says so instead of an empty select", async ({ page }) => {
      await sandboxFixture(page, {
        providers: [
          provider(),
          provider({
            id: "00000000-0000-4000-8000-000000008603",
            provider: "local-fake",
            providerName: "Local sandbox",
          }),
        ],
      });
      await page.goto(`${LIST}/new`);
      await expect(
        page.getByText("Every sandbox provider is already added"),
      ).toBeVisible();
      await expect(
        page.getByText("Open one from the list to change its key or limits."),
      ).toBeVisible();
      await expect(page.locator("#sandbox-provider")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
      await still(page, "sandbox-all-added");
      await page.getByRole("button", { name: "Back to sandbox providers" })
        .click();
      await expect(page).toHaveURL(/\/installation\/sandbox-providers$/);
    });

    test("saving an empty hosted provider shows each field's error under it, then saves in cents", async ({ page }) => {
      const { seen } = await sandboxFixture(page);
      await page.goto(`${LIST}/new`);
      await page.getByLabel("Spend cap per sandbox (USD)").fill("");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Choose a provider.")).toBeVisible();
      await expect(
        page.getByText("Enter an amount in US dollars, such as 10 or 2.50."),
      ).toBeVisible();
      await page.locator("#sandbox-provider").selectOption("e2b");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Enter the provider's API key."))
        .toBeVisible();
      await still(page, "sandbox-add-errors");
      await page.getByLabel("API key", { exact: true }).fill("e2b-secret");
      await page.getByLabel("Spend cap per sandbox (USD)").fill("2.50");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page).toHaveURL(
        /sandbox-providers\/0{8}-0{4}-4000-8000-000000008602$/,
      );
      expect(seen.creates).toEqual([{
        organizationId: MOCK_ORGANIZATION_ID,
        provider: "e2b",
        timeLimitHours: 4,
        spendCapUsdCents: 250,
        apiKey: "e2b-secret",
      }]);
      await expect(page.getByText("Saved. Enter a new key to replace it."))
        .toBeVisible();
      await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
    });

    test("a row's button reads Fix or Open and opens that provider", async ({ page }) => {
      test.skip(viewport.name !== "desktop", "the table is the wide layout");
      const readyId = "00000000-0000-4000-8000-000000008603";
      await sandboxFixture(page, {
        providers: [
          provider({ status: "key_rejected" }),
          provider({
            id: readyId,
            provider: "local-fake",
            providerName: "Local sandbox",
            status: "ready",
            apiKeySet: false,
          }),
        ],
      });
      for (
        const row of [{ id: E2B_ID, label: "Fix" }, {
          id: readyId,
          label: "Open",
        }]
      ) {
        await page.goto(LIST);
        await page.locator(`[data-provider="${row.id}"]`)
          .getByRole("button", { name: row.label })
          .click();
        await expect(page).toHaveURL(
          new RegExp(`/installation/sandbox-providers/${row.id}$`),
        );
      }
    });

    test("its loading, failed and refused reads each say so", async ({ page }) => {
      await sandboxFixture(page);
      await stillReadStates(page, "sandbox", {
        path: LIST,
        endpoint: "/v1/installation/sandbox-providers",
        failed: "Bakery couldn't load the sandbox providers.",
        refused: "Sandbox providers aren't available to you",
      });
    });

    test("the table shows each provider's status, limits and last use", async ({ page }) => {
      await sandboxFixture(page, {
        providers: [
          provider({ status: "key_rejected" }),
          provider({
            id: "00000000-0000-4000-8000-000000008603",
            provider: "local-fake",
            providerName: "Local sandbox",
            status: "ready",
            apiKeySet: false,
            timeLimitHours: 1,
            spendCapUsdCents: 250,
            lastUsedAt: STAMP,
          }),
        ],
      });
      await page.goto(LIST);
      if (viewport.name === "desktop") {
        const table = page.getByRole("table");
        for (
          const header of [
            "Provider",
            "Status",
            "Time limit",
            "Spend cap",
            "Last used",
          ]
        ) {
          await expect(table.getByRole("columnheader", { name: header }))
            .toBeVisible();
        }
      }
      const e2b = page.locator(`[data-provider="${E2B_ID}"]`);
      await expect(e2b.getByText("Key rejected")).toBeVisible();
      await expect(e2b.getByText("4 hours")).toBeVisible();
      await expect(e2b.getByText("$10.00")).toBeVisible();
      await expect(e2b.getByText("Not used yet")).toBeVisible();
      const local = page.locator(
        '[data-provider="00000000-0000-4000-8000-000000008603"]',
      );
      await expect(local.getByText("Ready")).toBeVisible();
      await expect(local.getByText("$2.50")).toBeVisible();
      await expect(page.getByRole("button", { name: "Add provider" }))
        .toHaveCount(0);
      await still(page, "sandbox-table");
    });

    test("page titles start where the form does; the all-added note is centred", async ({ page }) => {
      await sandboxFixture(page, {
        providers: [provider({ status: "key_rejected" })],
      });
      const textLeft = (locator: Locator) =>
        locator.evaluate((element) => {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
          );
          let node = walker.nextNode();
          while (node !== null && (node.textContent ?? "").trim() === "") {
            node = walker.nextNode();
          }
          if (node === null) return Number.NaN;
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().left;
        });
      const panelLeft = (locator: Locator) =>
        locator.locator('xpath=ancestor::*[@data-ui-component="panel"][1]')
          .evaluate((element) => element.getBoundingClientRect().left);
      await page.goto(`${LIST}/${E2B_ID}`);
      const title = page.getByRole("heading", { name: "E2B", level: 1 });
      await expect(title).toBeVisible();
      const formStart = await panelLeft(page.getByText("API key").first());
      expect(Math.abs(await textLeft(title) - formStart)).toBeLessThanOrEqual(
        1,
      );
      await page.goto(`${LIST}/new`);
      const addTitle = page.getByRole("heading", {
        name: "Add a sandbox provider",
        level: 1,
      });
      await expect(addTitle).toBeVisible();
      const addFormStart = await panelLeft(
        page.getByText("Spend cap per sandbox (USD)").first(),
      );
      expect(Math.abs(await textLeft(addTitle) - addFormStart))
        .toBeLessThanOrEqual(1);
      await sandboxFixture(page, {
        providers: [
          provider(),
          provider({
            id: "00000000-0000-4000-8000-000000008603",
            provider: "local-fake",
            providerName: "Local sandbox",
          }),
        ],
      });
      await page.goto(`${LIST}/new`);
      const allAdded = page.getByText(
        "Every sandbox provider is already added",
      );
      await expect(allAdded).toBeVisible();
      const textCentre = (locator: Locator) =>
        locator.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const box = range.getBoundingClientRect();
          return box.left + box.width / 2;
        });
      const boxCentre = async (locator: Locator) => {
        const box = (await locator.boundingBox())!;
        return box.x + box.width / 2;
      };
      const emptyState = page.locator("[data-ui-component='emptyState']");
      expect(Math.abs(await textCentre(allAdded) - await boxCentre(emptyState)))
        .toBeLessThanOrEqual(1);
    });

    for (
      const target of [
        { name: "the list", path: LIST },
        { name: "the add page", path: `${LIST}/new` },
        { name: "an edit link", path: `${LIST}/${E2B_ID}` },
      ]
    ) {
      test(`${target.name} never read says it loads later when offline`, async ({ page, context }) => {
        await page.route(
          "**/v1/**",
          (route) => route.fulfill(json({ items: [], nextCursor: null })),
        );
        await sandboxFixture(page, { providers: [provider()] });
        await page.goto("/settings/appearance");
        await expect(
          page.getByRole("heading", { level: 1, name: "Appearance" }),
        ).toBeVisible();
        await page.waitForLoadState("networkidle");
        await goOffline(page);
        await followInApp(page, target.path);
        const main = page.locator("main");
        const line = main.getByTestId("offline-read");
        await expect(line).toHaveText(
          "You’re offline. This loads when the connection is back.",
        );
        await expect(main.locator("[data-ui-component=skeleton]"))
          .toHaveCount(0);
        await expectScene(main, "offline");
        if (viewport.name === "desktop") {
          await expect(
            page.getByRole("navigation", { name: "Breadcrumb" })
              .getByText("Add provider"),
          ).toHaveCount(target.path.endsWith("/new") ? 1 : 0);
        }
        await still(page, `sandbox-offline-${target.path.split("/").at(-1)}`);
        await context.setOffline(false);
        await expect(line).toHaveCount(0);
      });
    }

    test("someone who is not an administrator reads the same not-available state on every sandbox page", async ({ page }) => {
      await sandboxFixture(page);
      await page.route(
        (url) => url.pathname === "/v1/installation/sandbox-providers",
        (route) =>
          route.fulfill(json({
            type: "about:blank",
            title: "Forbidden",
            status: 403,
            code: "AUTH_FORBIDDEN",
          }, 403)),
      );
      for (const path of [LIST, `${LIST}/new`, `${LIST}/${E2B_ID}`]) {
        await page.goto(path);
        await expect(
          page.getByText("Sandbox providers aren't available to you"),
        ).toBeVisible();
        await expect(
          page.getByText(
            "Only an installation administrator can see and change sandbox providers.",
          ),
        ).toBeVisible();
        await expect(
          page.getByText("This provider isn't here", { exact: false }),
        )
          .toHaveCount(0);
        if (viewport.name === "desktop") {
          await expect(
            page.getByRole("navigation", { name: "Breadcrumb" })
              .getByText("Add provider"),
          ).toHaveCount(path.endsWith("/new") ? 1 : 0);
        }
      }
    });

    test("phone rows name each value", async ({ page }) => {
      test.skip(viewport.name !== "phone", "phone rows only");
      await sandboxFixture(page, {
        providers: [provider({ status: "key_rejected" })],
      });
      await page.goto(LIST);
      const row = page.locator(`[data-provider="${E2B_ID}"]`);
      await expect(row.getByText("Time limit: 4 hours")).toBeVisible();
      await expect(row.getByText("Spend cap: $10.00")).toBeVisible();
      await expect(row.getByText("Last used: Not used yet")).toBeVisible();
    });

    test("Test connection says how long it took, or the provider's reason", async ({ page }) => {
      const { seen } = await sandboxFixture(page, { providers: [provider()] });
      await page.goto(`${LIST}/${E2B_ID}`);
      await expect(page.getByRole("heading", { name: "E2B", level: 1 }))
        .toBeVisible();
      await expect(page.getByText("Not tested")).toBeVisible();
      await page.getByRole("button", { name: "Test connection" }).click();
      await expect(page.getByText("Worked in 2 seconds.")).toBeVisible();
      await expect(page.getByText("Ready", { exact: true })).toBeVisible();
      await expect(page.getByText("Not tested")).toHaveCount(0);
      await still(page, "sandbox-test-worked");
      expect(seen.tests).toEqual([{ id: E2B_ID }]);
    });

    test("while a connection test runs the page says it can take up to 90 seconds", async ({ page }) => {
      let release = () => {};
      const testHeld = new Promise<void>((resolve) => {
        release = resolve;
      });
      await sandboxFixture(page, { providers: [provider()], testHeld });
      await page.goto(`${LIST}/${E2B_ID}`);
      await page.getByRole("button", { name: "Test connection" }).click();
      await expect(
        page.getByText(
          "Testing. Bakery starts and stops a sandbox, which can take up to 90 seconds.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Test connection" }))
        .toBeDisabled();
      await still(page, "sandbox-testing");
      release();
      await expect(page.getByText("Worked in 2 seconds.")).toBeVisible();
    });

    test("a rejected key shows the provider's reason", async ({ page }) => {
      await sandboxFixture(page, {
        providers: [provider()],
        testResult: {
          ok: false,
          seconds: 1,
          reason: "E2B refused the API key. Enter a new key and save it.",
          status: "key_rejected",
        },
      });
      await page.goto(`${LIST}/${E2B_ID}`);
      await page.getByRole("button", { name: "Test connection" }).click();
      await expect(
        page.getByText("E2B refused the API key. Enter a new key and save it."),
      ).toBeVisible();
      await expect(page.getByText("Key rejected", { exact: true }))
        .toBeVisible();
      await still(page, "sandbox-key-rejected");
    });

    test("editing a limit sends only that change with the provider's version", async ({ page }) => {
      const { seen } = await sandboxFixture(page, { providers: [provider()] });
      await page.goto(`${LIST}/${E2B_ID}`);
      await page.getByLabel("Spend cap per sandbox (USD)").fill("25");
      await page.getByRole("button", { name: "Save" }).click();
      await expect.poll(() => seen.updates.length).toBe(1);
      expect(seen.updates[0].body).toEqual({
        id: E2B_ID,
        spendCapUsdCents: 2500,
      });
      expect(seen.updates[0].ifMatch).toContain("1");
    });
  });
}
