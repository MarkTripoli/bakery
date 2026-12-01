import { AxeBuilder } from "@axe-core/playwright";
import {
  expect as baseExpect,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import { still } from "./helpers/stills.ts";

const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ timeout: laneBudgetMs(60_000) });
test.use({
  timezoneId: "UTC",
  locale: "en-US",
  video: process.env.BAKERY_EVIDENCE_VIDEO === "1"
    ? { mode: "on", size: { width: 1440, height: 900 } }
    : "off",
});

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PACKAGE = id(101);
const VERSION_1 = id(111);
const VERSION_2 = id(112);
const INSTALL = id(201);
const RUN_1 = id(301);
const RUN_2 = id(302);
const NEW_RUN = id(399);

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type Install = {
  id: string;
  organizationId: string;
  pluginPackageId: string;
  pluginVersionId: string;
  scope: "organization" | "personal";
  ownerPrincipalId: string | null;
  status: "enabled" | "disabled";
  stateSchemaVersion: number;
  activatedAt: string | null;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};
type Sent = {
  path: string;
  method: string;
  body: Record<string, unknown> | null;
  key: string | null;
  ifMatch: string | null;
};

const install = (
  status: "enabled" | "disabled",
  versionId: string,
): Install => ({
  id: INSTALL,
  organizationId: MOCK_ORGANIZATION_ID,
  pluginPackageId: PACKAGE,
  pluginVersionId: versionId,
  scope: "personal",
  ownerPrincipalId: MOCK_PRINCIPAL_ID,
  status,
  stateSchemaVersion: 1,
  activatedAt: status === "enabled" ? "2026-11-03T00:00:00.000Z" : null,
  disabledAt: status === "disabled" ? "2026-11-03T00:00:00.000Z" : null,
  createdAt: "2026-11-03T00:00:00.000Z",
  updatedAt: "2026-11-03T00:00:00.000Z",
  version: 1,
});

const version = (
  versionId: string,
  versionName: string,
  runId: string | null,
  requestedCapabilities: string[],
) => ({
  id: versionId,
  organizationId: MOCK_ORGANIZATION_ID,
  pluginPackageId: PACKAGE,
  versionName,
  sdkRange: "^1",
  manifest: { requestedCapabilities },
  bundleDigest: `sha256:${"ab".repeat(32)}`,
  sourceEvidence: runId === null
    ? {}
    : { kind: "plugin-authoring", requestDigest: "x", runId, attempt: 1 },
  buildEvidence: {},
  publishedAt: "2026-11-03T00:00:00.000Z",
  createdAt: "2026-11-03T00:00:00.000Z",
  updatedAt: "2026-11-03T00:00:00.000Z",
  version: 1,
});

const run = (overrides: Record<string, unknown> = {}) => ({
  id: NEW_RUN,
  organizationId: MOCK_ORGANIZATION_ID,
  actorPrincipalId: MOCK_PRINCIPAL_ID,
  status: "succeeded",
  request: "Show my meetings",
  requestDigest: "digest",
  authorizedCapabilities: ["state.read", "ui.page"],
  budgetUsd: "2.00",
  spentUsd: "0.420000",
  maxAttempts: 3,
  kitDigest: "kit",
  sdkVersion: "1.0.0",
  modelId: "model",
  basePluginInstallId: null,
  pluginPackageId: PACKAGE,
  pluginVersionId: VERSION_1,
  pluginInstallId: INSTALL,
  failure: null,
  attempts: [{
    attemptNumber: 1,
    outcome: "passed",
    filesDigest: "d",
    checkReport: null,
    diagnostics: [],
    costUsd: "0.420000",
    pluginVersionId: VERSION_1,
    previewResult: null,
    createdAt: "2026-12-01T10:00:00.000Z",
  }],
  events: [],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:01:00.000Z",
  finishedAt: "2026-12-01T10:01:00.000Z",
  ...overrides,
});

const failedAttempt = (attemptNumber: number, diagnostics: unknown[]) => ({
  attemptNumber,
  outcome: "failed",
  filesDigest: "d",
  checkReport: null,
  diagnostics,
  costUsd: "0.300000",
  pluginVersionId: null,
  previewResult: null,
  createdAt: "2026-12-01T10:00:00.000Z",
});

type Fixture = {
  installs: Install[];
  sent: Sent[];
  answer: (body: Record<string, unknown>) => unknown | Promise<unknown>;
  networkFailure: boolean;
};

async function expectButtonsFullWidth(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) >= 744) return;
  const gaps = await page.locator("[data-form-actions]").first().evaluate(
    (row) => {
      const width = Math.round(row.getBoundingClientRect().width);
      return [...row.querySelectorAll("button")].map((button) =>
        Math.round(button.getBoundingClientRect().width) - width
      );
    },
  );
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.every((gap) => gap === 0)).toBe(true);
}

async function authoringFixture(
  page: Page,
  options: {
    role?: "admin" | "developer" | "viewer";
    installs?: Install[];
    answer?: Fixture["answer"];
  } = {},
): Promise<Fixture> {
  const state: Fixture = {
    installs: options.installs ?? [],
    sent: [],
    answer: options.answer ?? (() => run()),
    networkFailure: false,
  };
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/**`,
    (route: Route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}`,
    (route) =>
      route.fulfill(json({
        id: MOCK_ORGANIZATION_ID,
        name: "Fixture Org",
        slug: "fixture-org",
        logo: null,
        metadata: {},
        defaultLocale: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        version: 1,
      })),
  );
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: options.role ?? "developer",
        capabilities: ["pluginInstall:read"],
      })),
  );
  await page.route("**/v1/plugin-packages?**", (route) =>
    route.fulfill(json({
      items: [{
        id: PACKAGE,
        organizationId: MOCK_ORGANIZATION_ID,
        name: "meetings",
        displayName: "Meetings",
        provenance: {},
        license: "MIT",
        visibility: "private",
        listingStatus: "unlisted",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        version: 1,
      }],
      nextCursor: null,
    })));
  await page.route(
    "**/v1/plugin-packages/*/versions**",
    (route) =>
      route.fulfill(json({
        items: [
          version(VERSION_1, "1.0.0", RUN_1, ["state.read", "ui.page"]),
          version(VERSION_2, "1.1.0", NEW_RUN, [
            "state.read",
            "ui.page",
            "jobs.schedule",
          ]),
        ],
        nextCursor: null,
      })),
  );
  await page.route(
    "**/v1/plugin-pages**",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route("**/v1/plugin-installs**", (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill(json({ items: state.installs, nextCursor: null }));
    }
    const body = request.postDataJSON() as Record<string, unknown> | null;
    const headers = request.headers();
    state.sent.push({
      path: new URL(request.url()).pathname,
      method: request.method(),
      body,
      key: headers["idempotency-key"] ?? null,
      ifMatch: headers["if-match"] ?? null,
    });
    const target = state.installs[0];
    if (target === undefined) return route.fulfill(json({}, 404));
    if (body?.status === "enabled") {
      target.status = "enabled";
      target.version += 1;
    }
    if (body?.status === "disabled") {
      target.status = "disabled";
      target.version += 1;
    }
    if (body?.status === "uninstalled") state.installs = [];
    return route.fulfill(json(target));
  });
  await page.route(
    "**/v1/plugin-installs/*/state-items**",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(
    "**/v1/plugin-authoring-runs/*",
    (route) =>
      route.fulfill(json(run({ id: RUN_1, request: "Show my meetings" }))),
  );
  await page.route("**/v1/plugin-authoring-runs", async (route) => {
    const request = route.request();
    const body = request.postDataJSON() as Record<string, unknown>;
    const headers = request.headers();
    state.sent.push({
      path: new URL(request.url()).pathname,
      method: request.method(),
      body,
      key: headers["idempotency-key"] ?? null,
      ifMatch: null,
    });
    if (state.networkFailure) return route.abort("connectionreset");
    const answer = await state.answer(body) as Record<string, unknown>;
    return route.fulfill(json(answer, 201));
  });
  return state;
}

const CREATE = "/settings/organization/plugins/create";
const CHANGE = `/settings/organization/plugins/${INSTALL}/change`;

async function fill(page: Page, request: string, boxes: string[]) {
  await page.getByLabel("What should the plugin do?").fill(request);
  for (const name of boxes) await page.getByRole("checkbox", { name }).check();
}

test.describe("Create with AI", () => {
  test("an empty form says what is missing and sends nothing", async ({ page }) => {
    const fixture = await authoringFixture(page);
    await page.goto(CREATE);
    await expect(
      page.getByRole("heading", { name: "Create a plugin with AI" }),
    ).toBeVisible();
    await expect(page.getByLabel("Spend limit")).toHaveValue("2.00");
    await still(page, "plugin-authoring-form");
    const build = page.getByRole("button", { name: "Build plugin" });
    const form = page.locator("form");
    const phoneWidth = (page.viewportSize()?.width ?? 1440) < 744;
    if (phoneWidth) {
      const [buttonBox, formBox] = await Promise.all([
        build.boundingBox(),
        form.boundingBox(),
      ]);
      expect(Math.round(buttonBox?.width ?? 0)).toBe(
        Math.round(formBox?.width ?? -1),
      );
    }
    await expect(page.getByTestId("authoring-capabilities")).toHaveCSS(
      "border-top-width",
      "0px",
    );
    await build.click();
    await expect(page.getByText("Say what the plugin should do."))
      .toBeVisible();
    await expect(page.getByText("Tick at least one thing it may do."))
      .toBeVisible();
    await expect(page.getByLabel("What should the plugin do?")).toBeFocused();
    await page.getByLabel("What should the plugin do?").fill("Show meetings");
    await page.getByRole("checkbox", { name: "Run on a schedule" }).check();
    await page.getByLabel("Spend limit").fill("lots");
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "Enter an amount in dollars, more than 0 and at most 200.",
      ),
    ).toBeVisible();
    expect(fixture.sent).toEqual([]);
  });

  test("an example fills the request", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    await page.getByRole("button", {
      name: "Add a page that lists this week's open tasks",
    }).click();
    await expect(page.getByLabel("What should the plugin do?")).toHaveValue(
      "Add a page that lists this week's open tasks",
    );
  });

  test("a new plugin is built, arrives turned off, and is turned on by the person", async ({ page }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fixture = await authoringFixture(page, {
      answer: async () => {
        await held;
        fixture.installs = [install("disabled", VERSION_1)];
        return run();
      },
    });
    await page.goto(CREATE);
    await fill(page, "  Show my meetings  ", [
      "Run on a schedule",
      "Read the data it has saved",
    ]);
    if (process.env.BAKERY_EVIDENCE_VIDEO === "1") {
      await page.waitForTimeout(2000);
    }
    await page.getByRole("button", { name: "Build plugin" }).click();
    const status = page.getByRole("status").filter({
      hasText: "Bakery is writing and checking your plugin.",
    });
    await expect(status).toBeVisible();
    await expect(status).toBeFocused();
    await expect(page.getByText("Under a minute so far")).toBeVisible();
    await expect(page.getByText("Keep this page open.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Build plugin" }))
      .toHaveCount(0);
    await still(page, "plugin-authoring-building");
    if (process.env.BAKERY_EVIDENCE_VIDEO === "1") {
      await page.waitForTimeout(2000);
    }
    release();
    const heading = page.getByRole("heading", { name: "Meetings is ready." });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(
      page.getByText("It's installed for you only and turned off."),
    ).toBeVisible();
    await expect(page.getByText("Checks: passed on try 1 of 3")).toBeVisible();
    await expect(page.getByText("Cost: $0.42")).toBeVisible();
    await expect(page.getByText("Read the data it has saved")).toBeVisible();
    await still(page, "plugin-authoring-ready");
    await expectButtonsFullWidth(page);
    if (process.env.BAKERY_EVIDENCE_VIDEO === "1") {
      await page.waitForTimeout(1500);
    }
    const created = fixture.sent[0];
    expect(created.path).toBe("/v1/plugin-authoring-runs");
    expect(created.body).toEqual({
      request: "Show my meetings",
      authorizedCapabilities: ["state.read", "jobs.schedule"],
      budgetUsd: "2.00",
      maxAttempts: 3,
    });
    expect(created.key).toMatch(/^[0-9a-f-]{36}$/);
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByRole("button", { name: "Open plugin" }))
      .toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "Meetings is installed for you and turned on.",
      }),
    ).toBeVisible();
    await expect(page.getByText("Meetings is ready.")).toHaveCount(0);
    await expect(
      page.getByText("It's installed for you only. Read what it does below."),
    ).toBeVisible();
    await expect(page.getByText("turn it off")).toHaveCount(0);
    await expect(page.getByText("turned off")).toHaveCount(0);
    await expect(page.getByText("is on.")).toHaveCount(0);
    await expect(page.getByText(/turned on/)).toHaveCount(1);
    const turnOn = fixture.sent[1];
    expect(turnOn.method).toBe("PATCH");
    expect(turnOn.body).toEqual({ status: "enabled" });
    expect(turnOn.ifMatch).not.toBeNull();
  });

  test("a Remove that fails says so in its own dialog and not as a failed Turn on", async ({ page }) => {
    await authoringFixture(page, {
      answer: () => run(),
      installs: [install("disabled", VERSION_1)],
    });
    await page.route(
      (url) => /^\/v1\/plugin-installs\/[^/]+$/.test(url.pathname),
      (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/test",
            title: "INTERNAL_ERROR",
            detail: "INTERNAL_ERROR",
            status: 500,
            code: "INTERNAL_ERROR",
            retryable: true,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          }),
        });
      },
    );
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).last()
      .click();
    await expect(page.getByRole("alert")).toHaveCount(1);
    await expect(page.getByText(/Bakery couldn't Turn/)).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("a plugin the server started on is said to be on and can be turned off first", async ({ page }) => {
    const fixture = await authoringFixture(page, {
      answer: () => {
        fixture.installs = [install("enabled", VERSION_1)];
        return run();
      },
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByRole("heading", {
        name: "Meetings is installed for you and turned on.",
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect.poll(() => fixture.sent[1]?.body).toEqual({
      status: "disabled",
    });
  });

  test("a build that fails its checks says so, lists the last try's problems and keeps the request", async ({ page }) => {
    await authoringFixture(page, {
      answer: () =>
        run({
          status: "blocked",
          maxAttempts: 2,
          pluginInstallId: null,
          pluginVersionId: null,
          attempts: [
            failedAttempt(1, ["old problem"]),
            failedAttempt(2, [
              "The plugin asks for ui.page, but you did not tick it.",
              { message: "The page file is missing." },
            ]),
          ],
        }),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByLabel("Spend limit").fill("3");
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByRole("heading", {
        name:
          "Bakery couldn't make a plugin that passes its checks in 2 tries. Nothing was installed.",
      }),
    ).toBeFocused();
    await expect(
      page.getByText(
        "The plugin asks for “Add its own pages to Bakery”, but you did not tick it.",
      ),
    ).toBeVisible();
    await expect(page.getByText("manifest")).toHaveCount(0);
    await expect(page.getByText("The page file is missing.")).toBeVisible();
    await expect(page.getByText("old problem")).toHaveCount(0);
    await still(page, "plugin-authoring-blocked");
    await expectButtonsFullWidth(page);
    await page.getByRole("button", { name: "Change the request" }).click();
    await expect(page.getByLabel("What should the plugin do?")).toHaveValue(
      "Show my meetings",
    );
    await expect(page.getByLabel("Spend limit")).toHaveValue("3");
  });

  test("a build that is taken off again after its preview failed says so", async ({ page }) => {
    await authoringFixture(page, {
      answer: () =>
        run({
          status: "blocked",
          pluginInstallId: null,
          events: [
            {
              kind: "published",
              detail: null,
              createdAt: "2026-12-01T10:00:30.000Z",
            },
            {
              kind: "compensated",
              detail: null,
              createdAt: "2026-12-01T10:00:50.000Z",
            },
          ],
          attempts: [failedAttempt(3, ["Preview failed."])],
        }),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "It failed when Bakery tried it out, so Bakery took it off again.",
      ),
    ).toBeVisible();
  });

  test("reaching the spend limit offers to raise it", async ({ page }) => {
    await authoringFixture(page, {
      answer: () => run({ status: "budget_exhausted", pluginInstallId: null }),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByRole("heading", {
        name:
          "Bakery reached your spend limit of $2.00 before the plugin passed its checks. Nothing was installed.",
      }),
    ).toBeVisible();
    await still(page, "plugin-authoring-budget");
    await expectButtonsFullWidth(page);
    await page.getByRole("button", { name: "Raise the limit and try again" })
      .click();
    await expect(page.getByLabel("Spend limit")).toBeFocused();
  });

  test("an interrupted build can be tried again with a new key", async ({ page }) => {
    const fixture = await authoringFixture(page, {
      answer: () => run({ status: "interrupted", pluginInstallId: null }),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "The build stopped before it finished. Nothing was installed.",
      ),
    ).toBeVisible();
    await still(page, "plugin-authoring-interrupted");
    await expectButtonsFullWidth(page);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => fixture.sent.length).toBe(2);
    expect(fixture.sent[0].key).not.toBe(fixture.sent[1].key);
  });

  test("losing the connection during a build points to the plugin list", async ({ page }) => {
    const fixture = await authoringFixture(page);
    fixture.networkFailure = true;
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "Bakery lost touch with the build. Check the plugin list before you try again.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Plugins" }))
      .toBeVisible();
  });

  test("a revision shows the earlier request, marks new permissions and sends the install", async ({ page }) => {
    const fixture = await authoringFixture(page, {
      installs: [install("disabled", VERSION_1)],
      answer: () => {
        fixture.installs = [install("disabled", VERSION_2)];
        return run({
          id: RUN_2,
          basePluginInstallId: INSTALL,
          pluginVersionId: VERSION_2,
        });
      },
    });
    await page.goto(CHANGE);
    await expect(page.getByRole("heading", { name: "Change Meetings" }))
      .toBeVisible();
    await expect(page.getByText("Your earlier request: Show my meetings"))
      .toBeVisible();
    await expect(page.getByRole("checkbox", {
      name: "Read the data it has saved",
    })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Run on a schedule" }))
      .not.toBeChecked();
    await page.getByRole("checkbox", { name: "Run on a schedule" }).check();
    await expect(page.getByText("New", { exact: true })).toBeVisible();
    await still(page, "plugin-authoring-revision");
    await page.getByLabel("What should the plugin do?").fill("Also remind me");
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(page.getByRole("heading", { name: "Meetings is updated." }))
      .toBeVisible();
    await expect(page.getByText("It may now also: Run on a schedule."))
      .toBeVisible();
    expect(fixture.sent[0].body).toEqual({
      request: "Also remind me",
      authorizedCapabilities: ["state.read", "ui.page", "jobs.schedule"],
      budgetUsd: "2.00",
      maxAttempts: 3,
      installId: INSTALL,
    });
  });

  test("a plugin that was not made with AI cannot be revised", async ({ page }) => {
    await authoringFixture(page, {
      installs: [{
        ...install("disabled", VERSION_1),
        pluginVersionId: id(999),
      }],
    });
    await page.goto(CHANGE);
    await expect(
      page.getByText(
        "Only the person who made this plugin can ask for changes.",
      ),
    ).toBeVisible();
  });

  test("the Plugins page offers Create with AI, and the plugin page says it was made with AI", async ({ page }) => {
    await authoringFixture(page, {
      installs: [install("disabled", VERSION_1)],
    });
    await page.goto("/settings/organization/plugins");
    await expect(page.getByRole("button", { name: "Create with AI" }))
      .toBeVisible();
    await still(page, "plugin-authoring-plugins-page");
    await page.getByRole("button", { name: "Create with AI" }).click();
    await expect(page).toHaveURL(/\/plugins\/create$/);
    await page.goto(`/settings/organization/plugins/${INSTALL}`);
    await expect(
      page.getByText("Made with AI from your request on Nov 3, 2026."),
    ).toBeVisible();
    await still(page, "plugin-authoring-made-with-ai");
    await page.getByRole("button", { name: "Ask for changes" }).click();
    await expect(page).toHaveURL(/\/change$/);
  });

  test("a viewer is not offered Create with AI and cannot reach the form", async ({ page }) => {
    await authoringFixture(page, { role: "viewer" });
    await page.goto("/settings/organization/plugins");
    await expect(page.getByRole("heading", { name: "Plugins" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create with AI" }))
      .toHaveCount(0);
    await page.goto(CREATE);
    await expect(
      page.getByText(
        "You can't create plugins here. Ask an admin to change your role.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Build plugin" }))
      .toHaveCount(0);
  });

  test("the form has no accessibility violations", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    await expect(page.getByLabel("What should the plugin do?")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});
