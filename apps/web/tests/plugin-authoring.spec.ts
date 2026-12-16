import { AxeBuilder } from "@axe-core/playwright";
import {
  expect as baseExpect,
  type Locator,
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

const problem = (status: number) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "https://bakery.example/problems/test",
    title: "INTERNAL_ERROR",
    detail: "INTERNAL_ERROR",
    status,
    code: "INTERNAL_ERROR",
    retryable: true,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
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
  refuseWith: number | null;
};

async function expectButtonsFullWidth(page: Page) {
  const viewportWidth = page.viewportSize()?.width ?? 1440;
  if (viewportWidth >= 744) return;
  await expect.poll(async () => {
    const gaps = await page.locator(
      '[data-slot="notice-action"] button, [data-slot="page-title-actions"] button, [data-form-actions] button',
    ).evaluateAll((buttons) =>
      buttons.map((button) =>
        Math.abs(
          button.getBoundingClientRect().width -
            (button.closest(
              '[data-slot="notice-action"], [data-slot="page-title-actions"], [data-form-actions]',
            )?.getBoundingClientRect().width ?? -1),
        )
      )
    );
    return gaps.length > 0 && gaps.every((gap) => gap <= 1);
  }).toBe(true);
}

async function tokenColor(page: Page, token: string) {
  return await page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

function luminance(color: string) {
  const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    .map((channel) => {
      const value = channel / 255;
      return value <= 0.03928
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function contrastOnPanel(page: Page, text: Locator) {
  const ratio = await measureContrast(page, text);
  expect(ratio).not.toBeNull();
  return ratio ?? 0;
}

async function measureContrast(page: Page, text: Locator) {
  const color = await text.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) return getComputedStyle(element).color;
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${red}, ${green}, ${blue})`;
  });
  const shot = (await text.screenshot()).toString("base64");
  const rowSurfaces = await page.evaluate(async ({ data, ink }) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (context === null) return [];
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const inkChannels = (ink.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const surfaces: string[] = [];
    for (let row = 0; row < bitmap.height; row += 1) {
      const counts = new Map<string, number>();
      for (let column = 0; column < bitmap.width; column += 1) {
        const index = (row * bitmap.width + column) * 4;
        const key = `${pixels[index]},${pixels[index + 1]},${
          pixels[index + 2]
        }`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const [mode] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      const channels = mode.split(",").map(Number);
      const distance = Math.max(
        ...channels.map((channel, at) => Math.abs(channel - inkChannels[at])),
      );
      if (distance > 24) surfaces.push(`rgb(${channels.join(", ")})`);
    }
    return surfaces;
  }, { data: shot, ink: color });
  if (rowSurfaces.length === 0) return null;
  const ratios = rowSurfaces.map((surface) => {
    const [lighter, darker] = [luminance(color), luminance(surface)].sort((
      a,
      b,
    ) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  });
  return Math.min(...ratios);
}

async function everyLineLegible(page: Page, state: string) {
  const original = await page.evaluate(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const failures: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() =>
      Promise.all(
        document.getAnimations().filter((animation) =>
          animation.effect?.getComputedTiming().iterations !== Infinity
        ).map((animation) => animation.finished.catch(() => undefined)),
      )
    );
    const count = await page.evaluate(() => {
      for (const marked of document.querySelectorAll("[data-sweep]")) {
        marked.removeAttribute("data-sweep");
      }
      const dialogs = [...document.querySelectorAll('[role="alertdialog"]')];
      const scopes = dialogs.length > 0 ? dialogs : [
        document.querySelector(
          '.ui-settings-content[data-page="plugin-authoring"]',
        ),
      ].filter((scope) => scope !== null);
      const probe = document.createElement("span");
      probe.style.color = "var(--ink-primary)";
      document.body.append(probe);
      const primary = getComputedStyle(probe).color;
      probe.remove();
      let index = 0;
      for (const scope of scopes) {
        for (const element of scope.querySelectorAll("*")) {
          const own = [...element.childNodes].some((node) =>
            node.nodeType === Node.TEXT_NODE &&
            (node.textContent ?? "").trim() !== ""
          );
          if (!own) continue;
          const box = element.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          if (!element.checkVisibility()) continue;
          const style = getComputedStyle(element);
          if (style.color === primary) continue;
          if (style.backgroundColor !== "rgba(0, 0, 0, 0)") continue;
          if (element.closest("button, a") !== null) continue;
          if (element.closest(":disabled, [aria-disabled='true']") !== null) {
            continue;
          }
          element.setAttribute("data-sweep", String(index));
          index += 1;
        }
      }
      return index;
    });
    for (let index = 0; index < count; index += 1) {
      const line = page.locator(`[data-sweep="${index}"]`);
      if (await line.count() === 0) continue;
      const text = ((await line.textContent()) ?? "").trim().slice(0, 60);
      await line.evaluate((node) =>
        Promise.all(
          node.ownerDocument.getAnimations()
            .filter((animation) =>
              animation.effect?.getComputedTiming().iterations !== Infinity
            )
            .map((animation) => animation.finished.catch(() => undefined)),
        )
      );
      const ratio = await measureContrast(page, line);
      if (ratio === null) {
        console.log(`unmeasured ${state} ${scheme} "${text}"`);
      } else if (ratio < 4.5) {
        failures.push(`${state} ${scheme} "${text}" ${ratio.toFixed(2)}:1`);
      }
    }
  }
  await page.emulateMedia({ colorScheme: original ? "dark" : "light" });
  return failures;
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
    refuseWith: null,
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
    if (state.refuseWith !== null) {
      return route.fulfill(problem(state.refuseWith));
    }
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
    release();
    const heading = page.getByRole("heading", { name: "Meetings is ready." });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(page.getByRole("status").filter({ has: heading }))
      .toBeVisible();
    await expect(page.getByTestId("authoring-remove")).toBeVisible();
    await expect(
      page.getByText("It's installed for you only and turned off."),
    ).toBeVisible();
    await expect(page.getByText("Passed on try 1 of 3")).toBeVisible();
    await expect(page.getByText("$0.42")).toBeVisible();
    await expect(page.getByText("Read the data it has saved")).toBeVisible();
    await expectButtonsFullWidth(page);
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
        name: "Meetings is on.",
      }),
    ).toBeVisible();
    await expect(page.getByText("Meetings is ready.")).toHaveCount(0);
    await expect(page.getByText("Meetings is on.")).toHaveCount(1);
    await expect(
      page.getByText("It's installed for you only. Read what it does below."),
    ).toBeVisible();
    await expect(page.getByText("turn it off")).toHaveCount(0);
    await expect(page.getByText("turned off")).toHaveCount(0);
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
    await page.getByRole("button", { name: "Remove plugin" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(1);
    await expect(page.getByText(/Bakery couldn't turn it/)).toHaveCount(0);
    await expect(
      page.getByRole("alertdialog").getByText(
        "Bakery couldn't remove it. Try again.",
      ),
    ).toBeVisible();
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
        name: "Meetings is on.",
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
    const result = page.getByTestId("authoring-result");
    await expect(result).toContainText(
      "Bakery couldn't make a plugin that passes its checks in 2 tries. Nothing was installed.",
    );
    await expect(result).toBeFocused();
    await expect(
      page.getByText(
        "The plugin asks for “Add its own pages to Bakery”, but you did not tick it.",
      ),
    ).toBeVisible();
    await expect(page.getByText("manifest")).toHaveCount(0);
    await expect(page.getByText("The page file is missing.")).toBeVisible();
    await expect(page.getByText("old problem")).toHaveCount(0);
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
    const detail = page.getByText(
      "It failed when Bakery tried it out, so Bakery took it off again.",
    );
    await expect(detail).toBeVisible();
    const sizes = await Promise.all([
      page.getByText(/^Bakery couldn't make a plugin/).evaluate((element) =>
        getComputedStyle(element).fontSize
      ),
      detail.evaluate((element) => getComputedStyle(element).fontSize),
    ]);
    expect(sizes[0]).toBe(sizes[1]);
  });

  test("reaching the spend limit offers to raise it", async ({ page }) => {
    await authoringFixture(page, {
      answer: () => run({ status: "budget_exhausted", pluginInstallId: null }),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "Bakery reached your spend limit of $2.00 before the plugin passed its checks. Nothing was installed.",
      ),
    ).toBeVisible();
    await expect(page.getByTestId("authoring-result")).toHaveAttribute(
      "role",
      "alert",
    );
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
    await expect(page.getByTestId("authoring-result")).toHaveAttribute(
      "role",
      "alert",
    );
    if ((page.viewportSize()?.width ?? 1440) >= 744) {
      const [text, action] = await Promise.all([
        page.locator('[data-slot="notice-content"]').boundingBox(),
        page.locator('[data-slot="notice-action"]').boundingBox(),
      ]);
      expect(
        Math.abs(
          (text?.y ?? 0) + (text?.height ?? 0) / 2 -
            ((action?.y ?? 99) + (action?.height ?? 0) / 2),
        ),
      ).toBeLessThanOrEqual(2);
    }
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
    await page.getByLabel("What should the plugin do?").fill("Also remind me");
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(page.getByRole("heading", { name: "Meetings is updated." }))
      .toBeVisible();
    await expect(page.getByText("It may now also run on a schedule."))
      .toBeVisible();
    await expect(page.getByTestId("authoring-remove")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove plugin" }))
      .toHaveCount(0);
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
    await page.getByRole("button", { name: "Create with AI" }).click();
    await expect(page).toHaveURL(/\/plugins\/create$/);
    await page.goto(`/settings/organization/plugins/${INSTALL}`);
    await expect(
      page.getByText("Made with AI from your request on Nov 3, 2026."),
    ).toBeVisible();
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
    await expect(page.getByText("You can't create plugins here")).toBeVisible();
    await expect(page.getByText("Ask an admin to change your role."))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Build plugin" }))
      .toHaveCount(0);
  });

  test("Cancel leaves the form for the Plugins list, or for the plugin when changing one", async ({ page }) => {
    await authoringFixture(page, {
      installs: [install("disabled", VERSION_1)],
    });
    await page.goto(CREATE);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/settings\/organization\/plugins$/);
    await page.goto(CHANGE);
    await expect(page.getByRole("heading", { name: "Change Meetings" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(new RegExp(`/plugins/${INSTALL}$`));
  });

  test("a phone has a back link to the Plugins list and a wider screen does not", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    const back = page.getByTestId("plugin-authoring").getByRole("link", {
      name: "Plugins",
    });
    if ((page.viewportSize()?.width ?? 1440) >= 744) {
      await expect(back).toHaveCount(0);
      return;
    }
    await back.click();
    await expect(page).toHaveURL(/\/settings\/organization\/plugins$/);
  });

  test("the line under the form says what happens next, for a new plugin, a change and a change that adds permissions", async ({ page }) => {
    await authoringFixture(page, {
      installs: [install("disabled", VERSION_1)],
    });
    await page.goto(CREATE);
    await expect(
      page.getByText(
        "When it's built you can read what it may do, then turn it on or off.",
      ),
    ).toBeVisible();
    await page.goto(CHANGE);
    await expect(
      page.getByText(
        "Your install moves to the new version once it passes its checks.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("checkbox", { name: "Run on a schedule" }).check();
    await expect(
      page.getByText(
        "Your install moves to the new version once it passes its checks, and it will also be allowed to run on a schedule.",
      ),
    ).toBeVisible();
  });

  test("the permissions and limits sit in their own panels, with a hint in readable ink and a one-line limit hint", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    await expect(page.getByTestId("authoring-request-panel")).toBeVisible();
    await expect(page.getByTestId("authoring-may-panel")).toBeVisible();
    const limits = page.getByTestId("authoring-limits-panel");
    await expect(limits.getByLabel("Spend limit")).toBeVisible();
    await expect(limits.getByText("More options")).toBeVisible();
    if ((page.viewportSize()?.width ?? 1440) >= 744) {
      const limitHint = await limits.getByText(
        "Bakery stops when building this plugin costs this much.",
      ).boundingBox();
      expect(limitHint?.height ?? 99).toBeLessThanOrEqual(20);
    }
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`hints use the muted ink, at 4.5:1 behind every line, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await authoringFixture(page);
      await page.goto(CREATE);
      const limits = page.getByTestId("authoring-limits-panel");
      const hints = [
        page.getByText("It can do only what you tick."),
        limits.getByText(
          "Bakery stops when building this plugin costs this much.",
        ),
      ];
      const expected = await tokenColor(
        page,
        "--muted-foreground",
      );
      for (const hint of hints) {
        await expect(hint).toBeVisible();
        await expect(hint).toHaveCSS("color", expected);
        expect(await contrastOnPanel(page, hint)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`the ready page hints clear 4.5:1 behind every line, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const fixture = await authoringFixture(page, {
        answer: () => {
          fixture.installs = [install("disabled", VERSION_1)];
          return Promise.resolve(run());
        },
      });
      await page.goto(CREATE);
      await fill(page, "Show my meetings", ["Run on a schedule"]);
      await page.getByRole("button", { name: "Build plugin" }).click();
      await expect(page.getByRole("heading", { name: "Meetings is ready." }))
        .toBeVisible();
      const expected = await tokenColor(
        page,
        "--muted-foreground",
      );
      const removeHelp = page.getByTestId("authoring-remove").getByText(
        /^Removing stops /,
      );
      await expect(removeHelp).toBeVisible();
      await expect(removeHelp).toHaveCSS("color", expected);
      expect(await contrastOnPanel(page, removeHelp)).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`the no-access page and a failed Turn on clear 4.5:1 behind every line, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await authoringFixture(page, { role: "viewer" });
      await page.goto(CREATE);
      for (
        const line of [
          page.getByText("You can't create plugins here"),
          page.getByText("Ask an admin to change your role."),
        ]
      ) {
        await expect(line).toBeVisible();
        expect(await contrastOnPanel(page, line)).toBeGreaterThanOrEqual(4.5);
      }
      const expected = await tokenColor(
        page,
        "--muted-foreground",
      );
      await expect(page.getByText("Ask an admin to change your role."))
        .toHaveCSS("color", expected);
    });

    test(`a failed Turn on banner message clears 4.5:1, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const fixture = await authoringFixture(page, {
        answer: () => {
          fixture.installs = [install("disabled", VERSION_1)];
          return Promise.resolve(run());
        },
      });
      await page.route(
        (url) => /^\/v1\/plugin-installs\/[^/]+$/.test(url.pathname),
        (route) => {
          if (route.request().method() !== "PATCH") return route.fallback();
          return route.fulfill(problem(500));
        },
      );
      await page.goto(CREATE);
      await fill(page, "Show my meetings", ["Run on a schedule"]);
      await page.getByRole("button", { name: "Build plugin" }).click();
      await page.getByRole("button", { name: "Turn on" }).click();
      const message = page.getByText("Bakery couldn't turn it on. Try again.");
      await expect(message).toBeVisible();
      expect(await contrastOnPanel(page, message)).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("while it builds, the spinner and its message share one row", async ({ page }) => {
    await authoringFixture(page, {
      answer: () => new Promise<never>(() => undefined),
    });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    const building = page.getByTestId("authoring-building");
    await expect(building).toBeVisible();
    const [spinner, message] = await Promise.all([
      building.locator('[data-slot="spinner"]').boundingBox(),
      building.getByText("Bakery is writing and checking your plugin")
        .boundingBox(),
    ]);
    expect(spinner).not.toBeNull();
    expect(message).not.toBeNull();
    const spinnerMiddle = (spinner?.y ?? 0) + (spinner?.height ?? 0) / 2;
    expect(spinnerMiddle).toBeGreaterThan(message?.y ?? 0);
    expect(spinnerMiddle).toBeLessThan(
      (message?.y ?? 0) + (message?.height ?? 0),
    );
    expect((spinner?.x ?? 0) + (spinner?.width ?? 0)).toBeLessThanOrEqual(
      message?.x ?? 0,
    );
  });

  test("on a phone every permission row is a 44px touch target", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    if ((page.viewportSize()?.width ?? 1440) >= 744) return;
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
      .toBe(true);
    const rows = page.getByTestId("authoring-capabilities").locator("label");
    await expect(rows).toHaveCount(7);
    const heights = await rows.evaluateAll((labels) =>
      labels.map((label) => label.getBoundingClientRect().height)
    );
    expect(heights.length).toBe(7);
    expect(heights.every((height) => height >= 44)).toBe(true);
  });

  test("a build that cannot start keeps the request and says so in an alert", async ({ page }) => {
    const fixture = await authoringFixture(page);
    fixture.refuseWith = 500;
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "Bakery could not start the build. Nothing was installed. Your request is still below, so you can try again.",
      }),
    ).toBeVisible();
    await expect(page.getByLabel("What should the plugin do?")).toHaveValue(
      "Show my meetings",
    );
  });

  test("changing a plugin that is missing or someone else's explains why, under the page's own title", async ({ page }) => {
    await authoringFixture(page, {
      installs: [{
        ...install("disabled", VERSION_1),
        pluginVersionId: id(999),
      }],
    });
    await page.goto(CHANGE);
    await expect(page.getByRole("heading", { name: "Change Meetings" }))
      .toBeVisible();
    await expect(page.getByTestId("authoring-not-available")).toContainText(
      "Only the person who made this plugin can ask for changes.",
    );
    await page.goto(`/settings/organization/plugins/${id(998)}/change`);
    await expect(page.getByRole("heading", { name: "Change plugin" }))
      .toBeVisible();
    await expect(page.getByTestId("authoring-not-available")).toContainText(
      "That plugin isn't here.",
    );
    await page.getByRole("button", { name: "Back to plugins" }).click();
    await expect(page).toHaveURL(/\/settings\/organization\/plugins$/);
  });

  test("while the plugin loads, the page keeps its own title and a skeleton", async ({ page }) => {
    await authoringFixture(page, {
      installs: [install("disabled", VERSION_1)],
    });
    await page.route(
      "**/v1/plugin-installs**",
      (route) =>
        route.request().method() === "GET"
          ? new Promise<void>(() => undefined)
          : route.fallback(),
    );
    await page.goto(CHANGE);
    await expect(page.getByRole("heading", { name: "Change plugin" }))
      .toBeVisible();
    await expect(page.getByRole("status", { name: "Loading the plugin" }))
      .toBeVisible();
  });

  test("a result that cannot find the plugin yet says Turn on and Remove wait for it", async ({ page }) => {
    await authoringFixture(page, { answer: () => run() });
    await page.goto(CREATE);
    await fill(page, "Show my meetings", ["Run on a schedule"]);
    await page.getByRole("button", { name: "Build plugin" }).click();
    await expect(
      page.getByText(
        "Bakery is still loading the plugin. Turn on and Remove unlock when it has.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Turn on" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Remove plugin" }))
      .toBeDisabled();
  });

  test("the form has no accessibility violations", async ({ page }) => {
    await authoringFixture(page);
    await page.goto(CREATE);
    await expect(page.getByLabel("What should the plugin do?")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`Create with AI evidence, ${viewport.name}`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: viewport.name === "phone",
      isMobile: viewport.name === "phone",
    });

    test("evidence: the form, building, the results and the failures", async ({ page }) => {
      test.skip(
        !process.env.BAKERY_EVIDENCE_DIR,
        "only captures stills when asked to",
      );
      test.setTimeout(laneBudgetMs(600_000));
      const illegible: string[] = [];
      const captured = async (target: Page, name: string) => {
        illegible.push(...await everyLineLegible(target, name));
        await still(target, name);
      };
      const hang = () => new Promise<void>(() => undefined);
      const fresh = async (
        options: Parameters<typeof authoringFixture>[1] = {},
      ) => {
        const next = await page.context().newPage();
        const fixture = await authoringFixture(next, options);
        next.on("requestfailed", (request) => {
          if (request.failure()?.errorText === "net::ERR_NETWORK_CHANGED") {
            void next.reload().catch(() => undefined);
          }
        });
        return { next, fixture };
      };
      const failTurnOn = (target: Page) =>
        target.route(
          (url) => /^\/v1\/plugin-installs\/[^/]+$/.test(url.pathname),
          (route) => {
            if (route.request().method() !== "PATCH") return route.fallback();
            return route.fulfill(problem(500));
          },
        );
      const build = async (target: Page) => {
        await target.goto(CREATE);
        await fill(target, "Show my meetings", ["Run on a schedule"]);
        await target.getByRole("button", { name: "Build plugin" }).click();
      };

      {
        const { next } = await fresh();
        await next.goto(CREATE);
        await expect(next.getByLabel("What should the plugin do?"))
          .toBeVisible();
        await captured(next, "authoring-form");
        await next.getByLabel("Spend limit").fill("lots");
        await next.getByRole("button", { name: "Build plugin" }).click();
        await expect(next.getByText("Say what the plugin should do."))
          .toBeVisible();
        await captured(next, "authoring-form-errors");
        await next.close();
      }

      {
        const { next } = await fresh();
        await next.goto(CREATE);
        await fill(next, "Show my meetings", [
          "Run on a schedule",
          "Read the data it has saved",
        ]);
        await captured(next, "authoring-form-filled");
        await next.close();
      }

      {
        const { next, fixture } = await fresh();
        fixture.refuseWith = 500;
        await build(next);
        await expect(next.getByText(/Bakery could not start the build/))
          .toBeVisible();
        await captured(next, "authoring-start-failed");
        await next.close();
      }

      {
        const { next, fixture } = await fresh();
        fixture.networkFailure = true;
        await build(next);
        await expect(next.getByText(/Bakery lost touch with the build/))
          .toBeVisible();
        await captured(next, "authoring-lost");
        await next.close();
      }

      {
        const { next } = await fresh({ answer: hang });
        await build(next);
        await expect(next.getByTestId("authoring-building")).toBeVisible();
        await captured(next, "authoring-building");
        await next.close();
      }

      {
        const { next } = await fresh({
          installs: [install("disabled", VERSION_1)],
        });
        await next.route(
          "**/v1/plugin-installs**",
          (route) =>
            route.request().method() === "GET" ? hang() : route.fallback(),
        );
        await next.goto(CHANGE);
        await expect(next.getByRole("status", { name: "Loading the plugin" }))
          .toBeVisible();
        await captured(next, "authoring-loading");
        await next.close();
      }

      {
        const { next } = await fresh({
          installs: [install("disabled", VERSION_1)],
        });
        await next.goto(CHANGE);
        await expect(next.getByText("Your earlier request: Show my meetings"))
          .toBeVisible();
        await next.getByRole("checkbox", { name: "Run on a schedule" })
          .check();
        await expect(next.getByText("New", { exact: true })).toBeVisible();
        await captured(next, "authoring-revision");
        await next.close();
      }

      {
        const { next } = await fresh({
          installs: [{
            ...install("disabled", VERSION_1),
            pluginVersionId: id(999),
          }],
        });
        await next.goto(CHANGE);
        await expect(
          next.getByText(
            "Only the person who made this plugin can ask for changes.",
          ),
        ).toBeVisible();
        await captured(next, "authoring-not-yours");
        await next.close();
      }

      {
        const { next } = await fresh();
        await next.goto(
          `/settings/organization/plugins/${id(998)}/change`,
        );
        await expect(next.getByText("That plugin isn't here.")).toBeVisible();
        await captured(next, "authoring-not-found");
        await next.close();
      }

      {
        const { next } = await fresh({ role: "viewer" });
        await next.goto(CREATE);
        await expect(next.getByText("You can't create plugins here"))
          .toBeVisible();
        await captured(next, "authoring-forbidden");
        await next.close();
      }

      {
        const { next, fixture } = await fresh({
          answer: () => {
            fixture.installs = [install("disabled", VERSION_1)];
            return run();
          },
        });
        await build(next);
        await expect(next.getByRole("heading", { name: "Meetings is ready." }))
          .toBeVisible();
        await captured(next, "authoring-ready");
        await next.getByRole("button", { name: "Turn on" }).click();
        await expect(next.getByRole("heading", { name: "Meetings is on." }))
          .toBeVisible();
        await captured(next, "authoring-ready-on");
        await next.close();
      }

      {
        const { next, fixture } = await fresh({
          answer: () => {
            fixture.installs = [install("disabled", VERSION_1)];
            return run();
          },
        });
        await failTurnOn(next);
        await build(next);
        await next.getByRole("button", { name: "Turn on" }).click();
        await expect(next.getByText("Bakery couldn't turn it on. Try again."))
          .toBeVisible();
        await captured(next, "authoring-turn-on-failed");
        await next.getByRole("button", { name: "Remove plugin" }).click();
        await expect(next.getByRole("alertdialog")).toBeVisible();
        await captured(next, "authoring-remove");
        await next.getByRole("alertdialog").getByRole("button", {
          name: "Remove",
          exact: true,
        }).click();
        await expect(next.getByRole("alertdialog").getByRole("alert"))
          .toBeVisible();
        await captured(next, "authoring-remove-failed");
        await next.close();
      }

      {
        const { next, fixture } = await fresh({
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
        await next.goto(CHANGE);
        await next.getByRole("checkbox", { name: "Run on a schedule" })
          .check();
        await next.getByLabel("What should the plugin do?").fill(
          "Also remind me",
        );
        await next.getByRole("button", { name: "Build plugin" }).click();
        await expect(
          next.getByRole("heading", { name: "Meetings is updated." }),
        ).toBeVisible();
        await captured(next, "authoring-updated");
        await next.close();
      }

      const outcomes: readonly [string, Record<string, unknown>, RegExp][] = [
        [
          "authoring-unchanged",
          { status: "unchanged", pluginInstallId: null },
          /Nothing changed/,
        ],
        [
          "authoring-blocked",
          {
            status: "blocked",
            maxAttempts: 2,
            pluginInstallId: null,
            attempts: [
              failedAttempt(1, ["old problem"]),
              failedAttempt(2, [
                "The plugin asks for ui.page, but you did not tick it.",
                { message: "The page file is missing." },
              ]),
            ],
          },
          /in 2 tries/,
        ],
        [
          "authoring-rolled-back",
          {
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
          },
          /took it off again/,
        ],
        [
          "authoring-budget",
          { status: "budget_exhausted", pluginInstallId: null },
          /spend limit of/,
        ],
        [
          "authoring-interrupted",
          { status: "interrupted", pluginInstallId: null },
          /The build stopped/,
        ],
      ];
      for (const [name, overrides, text] of outcomes) {
        const { next } = await fresh({ answer: () => run(overrides) });
        await build(next);
        await expect(next.getByText(text)).toBeVisible();
        await captured(next, name);
        await next.close();
      }
      expect(illegible).toEqual([]);
    });
  });
}
