import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { stillReadStates } from "./helpers/read-states.ts";
import { still } from "./helpers/stills.ts";

const PAGE_PATH = "/settings/installation/integrations";
const GITHUB_REGISTRATION_URL =
  "https://github.com/settings/apps/new?state=state-from-bakery";
const MANIFEST = JSON.stringify({ name: "Bakery", url: "https://bakery.test" });

const unregistered = {
  provider: "github",
  status: "unregistered",
  appId: null,
  slug: null,
  name: null,
  clientId: null,
  ownerLogin: null,
  ownerId: null,
  ownerType: null,
  public: null,
  htmlUrl: null,
  permissions: null,
  events: null,
  clientSecretConfigured: false,
  privateKeyConfigured: false,
  webhookSecretConfigured: false,
  clientSecretRevision: null,
  privateKeyRevision: null,
  webhookSecretRevision: null,
  registeredByPrincipalId: null,
  registeredAt: null,
  version: 0,
};

const registered = {
  ...unregistered,
  status: "registered",
  appId: 912345,
  slug: "bakery-test-912345",
  name: "Bakery Test 912345",
  clientId: "Iv23liPublicClientId",
  ownerLogin: "bakery-owner",
  ownerId: 4242,
  ownerType: "Organization",
  htmlUrl: "https://github.com/apps/bakery-test-912345",
  permissions: { metadata: "read", contents: "write", issues: "write" },
  events: ["pull_request"],
  clientSecretConfigured: true,
  privateKeyConfigured: true,
  webhookSecretConfigured: true,
  clientSecretRevision: 2,
  privateKeyRevision: 1,
  webhookSecretRevision: 1,
  registeredByPrincipalId: MOCK_PRINCIPAL_ID,
  registeredAt: "2026-10-26T18:00:00.000Z",
  version: 1,
};

/** One issue as the server serializes it: `path` is an array of segments. */
type ServerIssue = { path: readonly string[]; code: string; message: string };

function problem(
  status: number,
  code: string,
  reason?: string,
  issues?: readonly ServerIssue[],
) {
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
      ...(reason === undefined ? {} : { reason }),
      ...(issues === undefined ? {} : { issues }),
    }),
  };
}

/** A refused put: status, problem code, optional conflict reason and issues. */
type PutRefusal = {
  status: number;
  code: string;
  reason?: string;
  issues?: readonly ServerIssue[];
};

type Fixture = Awaited<ReturnType<typeof integrationsFixture>>;

/**
 * Mocks the registration read, the begin action and GitHub's registration
 * page. `current` is what the next read answers; `beginAnswer` is what the
 * next begin answers.
 */
async function integrationsFixture(
  page: Page,
  initial: Record<string, unknown> | "forbidden" | "error" = unregistered,
) {
  await mockAuthenticatedSession(page);
  const state = {
    current: initial,
    beginAnswer: "ok" as "ok" | "conflict" | "forbidden" | "error",
    storedOnConflict: null as Record<string, unknown> | null,
    putAnswer: "ok" as "ok" | PutRefusal,
    reads: 0,
    begins: [] as unknown[],
    puts: [] as {
      body: Record<string, unknown>;
      headers: Record<string, string>;
    }[],
    githubPosts: [] as { url: string; method: string; body: URLSearchParams }[],
  };
  await page.route("**/v1/integration-app-registrations/github", (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      state.puts.push({
        body: request.postDataJSON(),
        headers: request.headers(),
      });
      const answer = state.putAnswer;
      if (answer !== "ok") {
        return route.fulfill(
          problem(answer.status, answer.code, answer.reason, answer.issues),
        );
      }
      state.current = {
        ...registered,
        version: typeof state.current === "object" &&
            state.current.status === "registered"
          ? Number(state.current.version) + 1
          : 1,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(state.current),
      });
    }
    state.reads++;
    if (state.current === "forbidden") {
      return route.fulfill(problem(403, "AUTH_FORBIDDEN"));
    }
    if (state.current === "error") {
      return route.fulfill(problem(503, "DEPENDENCY_UNAVAILABLE"));
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(state.current),
    });
  });
  await page.route(
    "**/v1/integration-app-registrations/github/manifest",
    (route: Route) => {
      state.begins.push(route.request().postDataJSON());
      if (state.beginAnswer === "conflict") {
        if (state.storedOnConflict) state.current = state.storedOnConflict;
        return route.fulfill(problem(409, "STATE_CONFLICT"));
      }
      if (state.beginAnswer === "forbidden") {
        return route.fulfill(problem(403, "AUTH_FORBIDDEN"));
      }
      if (state.beginAnswer === "error") {
        return route.fulfill(problem(503, "DEPENDENCY_UNAVAILABLE"));
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          provider: "github",
          registrationUrl: GITHUB_REGISTRATION_URL,
          manifest: MANIFEST,
          state: "state-from-bakery",
          expiresAt: "2026-10-26T19:00:00.000Z",
        }),
      });
    },
  );
  await page.route("https://github.com/**", (route) => {
    const request = route.request();
    state.githubPosts.push({
      url: request.url(),
      method: request.method(),
      body: new URLSearchParams(request.postData() ?? ""),
    });
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>GitHub</title><p>Create GitHub App</p>",
    });
  });
  return state;
}

const createButton = (page: Page) =>
  page.getByRole("button", { name: "Create GitHub App" });

test.beforeEach(async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
});

test("AC1 unregistered administrator is offered Create GitHub App and sees no credentials", async ({ page }) => {
  await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  await expect(page.getByRole("heading", { level: 1, name: "Connections" }))
    .toBeVisible();
  await expect(page.getByText("No GitHub App registered")).toBeVisible();
  await expect(createButton(page)).toBeEnabled();
  await expect(page.getByTestId("github-existing-app-register")).toBeHidden();
  const form = await openExisting(page, "register");
  for (const name of ["appId", "clientId", "clientSecret", "webhookSecret"]) {
    await expect(form.locator(`input[name="${name}"]`)).toHaveValue("");
  }
  await expect(form.locator('textarea[name="privateKey"]')).toHaveValue("");
});

test(
  "the page sits in the installation section navigation and breadcrumb",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "the phone collapses section navigation into a menu",
    );
    await integrationsFixture(page);
    await page.goto(PAGE_PATH);
    await expect(
      page.locator('[data-slot="section-navigation"] a[href$="/integrations"]'),
    ).toHaveAttribute("aria-current", "page");
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(breadcrumb).toContainText("Server");
    await expect(breadcrumb).toContainText("Connections");
  },
);

test("AC2 Create GitHub App submits the manifest and state to GitHub", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  await createButton(page).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  const post = f.githubPosts[0];
  expect(post?.method).toBe("POST");
  expect(post?.url).toBe(GITHUB_REGISTRATION_URL);
  expect(post?.body.get("manifest")).toBe(MANIFEST);
  expect(post?.body.get("state")).toBe("state-from-bakery");
  // The prefilled name is Bakery plus this deployment's host.
  expect(f.begins).toEqual([{ name: "Bakery 127-0-0-1", public: true }]);
  // The single-use state never reaches storage. The click navigates the page to
  // GitHub, so evaluating in the page races that navigation ("Execution context
  // was destroyed") and, when it wins, reads GitHub's storage instead of
  // Bakery's. The context's storage state reads every origin the page visited,
  // Bakery's included, without needing a live execution context.
  const storage = await page.context().storageState();
  expect(JSON.stringify(storage.origins)).not.toContain("state-from-bakery");
});

test("the App name the administrator types is the name the manifest asks GitHub for", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const name = page.getByRole("textbox", { name: "App name" });
  await expect(name).toHaveValue("Bakery 127-0-0-1");
  await expect(
    page.getByText("if GitHub says the name is already taken"),
  ).toBeVisible();
  // Empty, blank and over 34 characters are refused before any request.
  for (const value of ["", "   ", "x".repeat(35)]) {
    await name.fill(value);
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Enter a name of 1 to 34 characters."))
      .toBeVisible();
    await expect(createButton(page)).toBeDisabled();
  }
  await name.fill("  Acme Bakery Staging  ");
  await expect(name).not.toHaveAttribute("aria-invalid", "true");
  await createButton(page).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toEqual([{ name: "Acme Bakery Staging", public: true }]);
});

test("AC3 an unknown or expired state is a recoverable error that changes nothing", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(`${PAGE_PATH}?githubAppRegistration=state_rejected`);
  await expect(
    page.getByText("The registration link expired or was not recognised"),
  )
    .toBeVisible();
  await expect(page.getByText("No GitHub App registered")).toBeVisible();
  expect(f.begins).toHaveLength(0);
  expect(f.githubPosts).toHaveLength(0);
  const reads = f.reads;
  await page.getByRole("button", { name: "Start again" }).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toHaveLength(1);
  expect(f.reads).toBe(reads);
});

test("AC4 a viewer who is not an Installation administrator sees forbidden and no action", async ({ page }) => {
  const f = await integrationsFixture(page, "forbidden");
  await page.goto(PAGE_PATH);
  await expect(
    page.getByText(
      "Only installation administrators can view or change connections.",
    ),
  ).toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start again" }))
    .toHaveCount(0);
  expect(f.begins).toHaveLength(0);
});

test("AC4 an authority revoked after load shows forbidden and removes the action", async ({ page }) => {
  const f = await integrationsFixture(page);
  f.beginAnswer = "forbidden";
  await page.goto(PAGE_PATH);
  await createButton(page).click();
  await expect(
    page.getByText(
      "Only installation administrators can view or change connections.",
    ),
  ).toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
  expect(f.githubPosts).toHaveLength(0);
});

test("returning from GitHub through the back/forward cache re-enables Create", async ({ page }) => {
  await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  // Keep the page in place, as the back/forward cache does on return.
  await page.evaluate(() => {
    HTMLFormElement.prototype.submit = () => {};
  });
  await createButton(page).click();
  await expect(page.getByRole("button", { name: "Opening GitHub" }))
    .toBeDisabled();
  await page.evaluate(() =>
    globalThis.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    )
  );
  await expect(createButton(page)).toBeEnabled();
  await expect(page.getByText("Taking you to GitHub to confirm the App."))
    .toHaveCount(0);
});

test("AC5 a valid state shows the registered App name, id, owner and permissions", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(`${PAGE_PATH}?githubAppRegistration=registered`);
  await expect(page.getByText("GitHub App registered.")).toBeVisible();
  const main = page.getByTestId("installation-integrations");
  await expect(main.getByText("Bakery Test 912345")).toBeVisible();
  await expect(main.getByText("912345", { exact: true })).toBeVisible();
  await expect(main.getByText("bakery-test-912345")).toBeVisible();
  await expect(main.getByText("bakery-owner (Organization)")).toBeVisible();
  const permissions = main.getByRole("list", {
    name: "GitHub App permissions",
  });
  await expect(permissions.getByRole("listitem")).toHaveCount(3);
  await expect(
    permissions.getByRole("listitem").filter({ hasText: "contents" }),
  )
    .toContainText("Write");
  await expect(
    permissions.getByRole("listitem").filter({ hasText: "metadata" }),
  )
    .toContainText("Read");
  await expect(
    main.getByText(
      "The client secret, private key and webhook secret are stored encrypted and never shown.",
    ),
  ).toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
  await expect(main.getByText("Iv23liPublicClientId")).toHaveCount(0);
});

test("dismissing the registered outcome clears the query string", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(`${PAGE_PATH}?githubAppRegistration=registered`);
  await page.getByRole("button", { name: /dismiss/i }).click();
  await expect(page).toHaveURL(PAGE_PATH);
  await expect(page.getByText("GitHub App registered.")).toHaveCount(0);
});

for (
  const [outcome, text, retry] of [
    [
      "conversion_failed",
      "GitHub could not finish creating the App. Nothing was stored.",
      true,
    ],
    [
      "storage_failed",
      "GitHub created the App but Bakery could not store its credentials.",
      true,
    ],
    [
      "already_registered",
      "A GitHub App is already registered, so nothing was changed.",
      false,
    ],
  ] as const
) {
  test(
    `${outcome} outcome is reported${
      retry ? " with a way to start again" : ""
    }`,
    async ({ page }) => {
      const f = await integrationsFixture(
        page,
        outcome === "already_registered" ? registered : unregistered,
      );
      await page.goto(`${PAGE_PATH}?githubAppRegistration=${outcome}`);
      await expect(page.getByText(text)).toBeVisible();
      await expect(page.getByRole("button", { name: "Start again" }))
        .toHaveCount(retry ? 1 : 0);
      expect(f.begins).toHaveLength(0);
    },
  );
}

test("an unknown outcome value is ignored", async ({ page }) => {
  await integrationsFixture(page);
  await page.goto(`${PAGE_PATH}?githubAppRegistration=%3Cb%3Eboom`);
  await expect(page.getByText("No GitHub App registered")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start again" }))
    .toHaveCount(0);
});

test("begin conflict with an App already stored shows the registered App", async ({ page }) => {
  const f: Fixture = await integrationsFixture(page);
  f.beginAnswer = "conflict";
  await page.goto(PAGE_PATH);
  f.storedOnConflict = registered;
  await expect(createButton(page)).toBeVisible();
  await createButton(page).click();
  await expect(page.getByText("Bakery Test 912345")).toBeVisible();
  expect(f.githubPosts).toHaveLength(0);
});

test("begin conflict without an App shows a recoverable setup-unavailable error", async ({ page }) => {
  const f = await integrationsFixture(page);
  f.beginAnswer = "conflict";
  await page.goto(PAGE_PATH);
  await createButton(page).click();
  await expect(page.getByText(/GitHub App setup is not available/))
    .toBeVisible();
  await expect(page.getByText("No GitHub App registered")).toBeVisible();
  f.beginAnswer = "ok";
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
});

test("its loading, failed and refused reads each say so", async ({ page }) => {
  await integrationsFixture(page);
  await stillReadStates(page, "integrations", {
    path: PAGE_PATH,
    endpoint: "/v1/integration-app-registrations/github",
    failed: "The GitHub App could not be loaded.",
    refused: "Only installation administrators can view or change connections.",
  });
});

test("a failed begin is a recoverable error and a failed read offers retry", async ({ page }) => {
  const f = await integrationsFixture(page, "error");
  await page.goto(PAGE_PATH);
  await expect(page.getByText("The GitHub App could not be loaded."))
    .toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
  f.current = unregistered;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(createButton(page)).toBeVisible();
  f.beginAnswer = "error";
  await createButton(page).click();
  await expect(page.getByText("GitHub App setup could not start."))
    .toBeVisible();
  await still(page, "integrations-create-error");
  await expect(page.getByText(/secrets key/)).toHaveCount(0);
  expect(f.githubPosts).toHaveLength(0);
});

test("Create GitHub App is single-flight", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  await createButton(page).dblclick();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toHaveLength(1);
});

test("a registered row missing its name shows the load error and no Create", async ({ page }) => {
  await integrationsFixture(page, { ...registered, name: null });
  await page.goto(PAGE_PATH);
  await expect(page.getByText("The GitHub App could not be loaded."))
    .toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
});

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test(
  "Tab order runs from the section navigation to Create GitHub App, which Enter activates",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "the phone collapses section navigation into a menu",
    );
    const f = await integrationsFixture(page);
    await page.goto(PAGE_PATH);
    await expect(createButton(page)).toBeVisible();
    const current = page.locator(
      '[data-slot="section-navigation"] a[aria-current="page"]',
    );
    await current.focus();
    const seen: string[] = [];
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      seen.push(
        await page.evaluate(() =>
          document.activeElement?.textContent?.trim() ?? ""
        ),
      );
      if (
        await createButton(page).evaluate((node) =>
          node === document.activeElement
        )
      ) break;
    }
    await expect(createButton(page)).toBeFocused();
    expect(seen.at(-1)).toBe("Create GitHub App");
    await page.keyboard.press("Enter");
    await expect.poll(() => f.githubPosts.length).toBe(1);
  },
);

test(
  "Tab reaches Dismiss before the registered details and Shift+Tab returns",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "the phone collapses section navigation into a menu",
    );
    await integrationsFixture(page, registered);
    await page.goto(`${PAGE_PATH}?githubAppRegistration=registered`);
    const dismiss = page.getByRole("button", { name: /dismiss/i });
    await expect(dismiss).toBeVisible();
    await page.locator(
      '[data-slot="section-navigation"] a[aria-current="page"]',
    )
      .focus();
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      if (
        await dismiss.evaluate((node) => node === document.activeElement)
      ) break;
    }
    await expect(dismiss).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dismiss).not.toBeFocused();
    await expect(createButton(page)).toHaveCount(0);
  },
);

for (
  const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]
) {
  test(
    `integrations has no axe violations and reflows at ${viewport.width}`,
    async ({ page }, testInfo) => {
      test.skip(
        testInfo.project.name === "mobile",
        "viewports are set explicitly in the desktop project",
      );
      await integrationsFixture(page, registered);
      await page.setViewportSize(viewport);
      await page.goto(`${PAGE_PATH}?githubAppRegistration=registered`);
      await expect(page.getByText("Bakery Test 912345")).toBeVisible();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      expect(await noHorizontalScroll(page)).toBe(true);
    },
  );
}

test("every connection tab shows its whole name in one scrollable row on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  const tabs = page.getByRole("tablist", { name: "Connection sections" })
    .getByRole("tab");
  await expect(tabs).toHaveText([
    "App",
    "Replace credentials",
    "Provider credentials",
    "Storage",
  ]);
  const list = page.getByRole("tablist", { name: "Connection sections" });
  const box = (await list.boundingBox())!;
  const firstTop = (await tabs.first().boundingBox())!.y;
  expect(await list.evaluate((node) => getComputedStyle(node).overflowX))
    .toBe("auto");
  for (const tab of await tabs.all()) {
    await tab.scrollIntoViewIfNeeded();
    const at = (await tab.boundingBox())!;
    expect(at.y).toBeCloseTo(firstTop, 0);
    expect(at.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(await tab.evaluate((node) => node.scrollWidth <= node.clientWidth))
      .toBe(true);
  }
  await list.evaluate((node) => {
    node.scrollLeft = 0;
  });
  expect(await noHorizontalScroll(page)).toBe(true);
  await still(page, "integrations-tabs-phone");
});

test("integrations stays usable at 200% zoom", async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name === "mobile",
    "zoom runs in the desktop project",
  );
  await integrationsFixture(page);
  await page.setViewportSize({ width: 640, height: 450 });
  await page.goto(PAGE_PATH);
  await expect(createButton(page)).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await createButton(page).scrollIntoViewIfNeeded();
  await expect(createButton(page)).toBeInViewport();
});

test(
  "integrations honours reduced motion and the dark theme",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "media emulation runs in the desktop project",
    );
    await integrationsFixture(page);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.goto(PAGE_PATH);
    await expect(createButton(page)).toBeVisible();
    const longest = await page.evaluate(() =>
      Math.max(
        0,
        ...[...document.querySelectorAll<HTMLElement>("main *")].map((
          element,
        ) => parseFloat(getComputedStyle(element).transitionDuration)),
      )
    );
    expect(longest).toBeLessThanOrEqual(0.01);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  },
);

test("the registered owner type is translated, not GitHub's raw word", async ({ page }) => {
  await integrationsFixture(page, registered);
  await mockUserPreferences(page, { effectiveLocale: "en-XA" });
  await page.goto(PAGE_PATH);
  const main = page.getByTestId("installation-integrations");
  await expect(main.getByText("bakery-owner")).toBeVisible();
  await expect(main.getByText("(Organization)")).toHaveCount(0);
});

test(
  "pseudo-locale and RTL render translated copy with logical layout",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "locale emulation runs in the desktop project",
    );
    await integrationsFixture(page);
    await mockUserPreferences(page, {
      effectiveLocale: "ar-XB",
      direction: "rtl",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PAGE_PATH);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(
      page.getByTestId("installation-integrations").getByRole("heading", {
        level: 1,
      }),
    ).not.toHaveText("Connections");
    await expect(
      page.getByRole("button", { name: "Create GitHub App", exact: true }),
    ).toHaveCount(0);
    expect(await noHorizontalScroll(page)).toBe(true);
  },
);

test(
  "the en-XA pseudo-locale renders translated copy without horizontal scroll",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "locale emulation runs in the desktop project",
    );
    await integrationsFixture(page);
    await mockUserPreferences(page, {
      effectiveLocale: "en-XA",
      direction: "ltr",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PAGE_PATH);
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(
      page.getByTestId("installation-integrations").getByRole("heading", {
        level: 1,
      }),
    ).not.toHaveText("Connections");
    await expect(
      page.getByRole("button", { name: "Create GitHub App", exact: true }),
    ).toHaveCount(0);
    expect(await noHorizontalScroll(page)).toBe(true);
  },
);

const PRIVATE_KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nprivate-key-body-from-github\n-----END RSA PRIVATE KEY-----\n";
const SECRETS = {
  clientSecret: "client-secret-typed-once",
  privateKey: PRIVATE_KEY,
  webhookSecret: "webhook-secret-typed-once",
};

async function openExisting(page: Page, mode: "register" | "replace") {
  const form = page.getByTestId(`github-existing-app-${mode}`);
  if (mode === "replace") {
    await page.getByRole("tab", { name: "Replace credentials" }).click();
  } else if (!(await form.isVisible())) {
    await page.getByText("Use an existing GitHub App", { exact: true }).click();
  }
  await expect(form).toBeVisible();
  return form;
}

async function fillExistingApp(
  page: Page,
  mode: "register" | "replace",
  values: Partial<
    Record<
      "appId" | "clientId" | "clientSecret" | "privateKey" | "webhookSecret",
      string
    >
  >,
) {
  const form = await openExisting(page, mode);
  for (const [name, value] of Object.entries(values)) {
    const field = name === "privateKey"
      ? form.locator('textarea[name="privateKey"]')
      : form.locator(`input[name="${name}"]`);
    await field.fill(value);
  }
  return form;
}

/** No typed secret is left in the DOM, the URL or browser storage. */
async function expectNoSecretRetained(page: Page) {
  const retained = await page.evaluate(() =>
    JSON.stringify({
      html: document.documentElement.outerHTML,
      values: [...document.querySelectorAll("input, textarea")].map((node) =>
        (node as HTMLInputElement).value
      ),
      url: location.href,
      local: { ...localStorage },
      session: { ...sessionStorage },
    })
  );
  for (
    const secret of [
      SECRETS.clientSecret,
      SECRETS.webhookSecret,
      "private-key-body-from-github",
    ]
  ) expect(retained).not.toContain(secret);
}

test("AC1 an existing App's pasted credentials are sent once and the registered App shows", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const form = await fillExistingApp(page, "register", {
    appId: "912345",
    clientId: "Iv23liPublicClientId",
    ...SECRETS,
  });
  await form.getByRole("button", { name: "Verify and save" }).click();
  await expect(page.getByText("GitHub confirmed the App. Credentials stored."))
    .toBeVisible();
  await expect(page.getByText("Bakery Test 912345")).toBeVisible();
  expect(f.puts).toHaveLength(1);
  expect(f.puts[0].body).toEqual({
    appId: 912345,
    clientId: "Iv23liPublicClientId",
    ...SECRETS,
  });
  expect(f.puts[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(f.puts[0].headers["if-match"]).toBeUndefined();
  await expectNoSecretRetained(page);
});

for (
  const [label, refusal, copy] of [
    [
      "AC2 GitHub not confirming the App",
      {
        status: 422,
        code: "UNPROCESSABLE",
        issues: [{
          path: ["appId"],
          code: "app_not_confirmed",
          message: "app not confirmed",
        }],
      },
      "GitHub did not confirm this App ID and client ID with this private key.",
    ],
    [
      "AC3 a malformed private key",
      {
        status: 400,
        code: "MALFORMED_REQUEST",
        issues: [{
          path: ["privateKey"],
          code: "invalid_private_key",
          message: "Private key must be an RSA private key in PEM format.",
        }],
      },
      "The private key is not an RSA private key in PEM format.",
    ],
    [
      "GitHub being unreachable",
      { status: 503, code: "DEPENDENCY_UNAVAILABLE" },
      "Bakery could not reach GitHub to confirm the App.",
    ],
    [
      "a missing secrets key",
      { status: 409, code: "STATE_CONFLICT" },
      "Credentials cannot be stored until",
    ],
    [
      "another administrator registering first",
      { status: 409, code: "STATE_CONFLICT", reason: "provider_registered" },
      "The registration changed since this page loaded.",
    ],
  ] as const
) {
  test(`${label} shows a safe error, keeps the page and clears every secret field`, async ({ page }) => {
    const f = await integrationsFixture(page);
    f.putAnswer = refusal;
    await page.goto(PAGE_PATH);
    const form = await fillExistingApp(page, "register", {
      appId: "912345",
      clientId: "Iv23liPublicClientId",
      ...SECRETS,
    });
    await form.getByRole("button", { name: "Verify and save" }).click();
    await expect(page.getByText(copy, { exact: false })).toBeVisible();
    await expect(page.getByText("No GitHub App registered")).toBeVisible();
    await expect(form.locator('input[name="appId"]')).toHaveValue("912345");
    await expect(form.locator('input[name="clientId"]')).toHaveValue(
      "Iv23liPublicClientId",
    );
    await expect(form.locator('input[name="clientSecret"]')).toHaveValue("");
    await expect(form.locator('textarea[name="privateKey"]')).toHaveValue("");
    await expect(form.getByRole("button", { name: "Verify and save" }))
      .toBeDisabled();
    expect(f.puts).toHaveLength(1);
    await expectNoSecretRetained(page);
  });
}

test("Verify and save waits for a whole-number App ID, client ID, client secret and key", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const form = await openExisting(page, "register");
  const submit = form.getByRole("button", { name: "Verify and save" });
  await expect(submit).toBeDisabled();
  await fillExistingApp(page, "register", {
    appId: "12a",
    clientId: "Iv23liPublicClientId",
    privateKey: PRIVATE_KEY,
  });
  await expect(form.getByText("Enter the App ID as a whole number."))
    .toBeVisible();
  await expect(submit).toBeDisabled();
  await fillExistingApp(page, "register", { appId: "912345" });
  await expect(submit).toBeDisabled();
  await fillExistingApp(page, "register", {
    clientSecret: SECRETS.clientSecret,
  });
  await expect(submit).toBeEnabled();
  // Values past the contract bounds never leave the form.
  await fillExistingApp(page, "register", { clientId: "I".repeat(101) });
  await expect(
    form.getByText("This value is longer than GitHub issues", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(form.locator('input[name="clientId"]')).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await fillExistingApp(page, "register", {
    clientId: "Iv23liPublicClientId",
    privateKey: "k".repeat(16385),
  });
  const privateKey = form.locator('textarea[name="privateKey"]');
  await expect(privateKey).toHaveAttribute("aria-invalid", "true");
  await expect(submit).toBeDisabled();
  await fillExistingApp(page, "register", { privateKey: PRIVATE_KEY });
  await expect(privateKey).not.toHaveAttribute("aria-invalid");
  await expect(submit).toBeEnabled();
  expect(f.puts).toHaveLength(0);
});

test("AC5 stored secrets render as empty write-only fields with their revision only", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  const form = await openExisting(page, "replace");
  await expect(form.getByRole("heading", { name: "Replace credentials" }))
    .toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Replace credentials" }))
    .toBeVisible();
  await expect(form.locator('input[name="appId"]')).toHaveValue("912345");
  await expect(form.locator('input[name="appId"]')).toHaveAttribute(
    "readonly",
    "",
  );
  await expect(form.locator('input[name="clientId"]')).toHaveValue(
    "Iv23liPublicClientId",
  );
  for (const name of ["clientSecret", "webhookSecret"]) {
    const input = form.locator(`input[name="${name}"]`);
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("type", "password");
    await expect(input).toHaveAttribute("autocomplete", "new-password");
  }
  await expect(form.locator('textarea[name="privateKey"]')).toHaveValue("");
  await expect(
    form.getByText("Stored (revision 2). Leave empty to keep it."),
  ).toBeVisible();
  await expect(form.getByText(/Stored \(revision 1\)\. Paste the key again/))
    .toBeVisible();
});

test("AC4 replacing sends If-Match and only the secrets typed, then shows the new revisions", async ({ page }) => {
  const f = await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  const form = await fillExistingApp(page, "replace", {
    privateKey: PRIVATE_KEY,
    clientSecret: SECRETS.clientSecret,
  });
  await form.getByRole("button", { name: "Verify and replace" }).click();
  await expect(page.getByText("GitHub confirmed the App. Credentials stored."))
    .toBeVisible();
  expect(f.puts).toHaveLength(1);
  expect(f.puts[0].headers["if-match"]).toBe('"v1"');
  expect(f.puts[0].body).toEqual({
    appId: 912345,
    clientId: "Iv23liPublicClientId",
    clientSecret: SECRETS.clientSecret,
    privateKey: PRIVATE_KEY,
  });
  await expectNoSecretRetained(page);
});

for (
  const [label, refusal, copy] of [
    [
      "a stale version",
      { status: 412, code: "PRECONDITION_FAILED" },
      "The registration changed since this page loaded.",
    ],
    [
      "another App's credentials",
      { status: 409, code: "STATE_CONFLICT", reason: "app_mismatch" },
      "A different GitHub App is registered.",
    ],
  ] as const
) {
  test(`replacing with ${label} stores nothing and says why`, async ({ page }) => {
    const f = await integrationsFixture(page, registered);
    f.putAnswer = refusal;
    await page.goto(PAGE_PATH);
    const reads = f.reads;
    const form = await fillExistingApp(page, "replace", {
      privateKey: PRIVATE_KEY,
    });
    await form.getByRole("button", { name: "Verify and replace" }).click();
    await expect(page.getByText(copy, { exact: false })).toBeVisible();
    await expect(form.locator('textarea[name="privateKey"]')).toHaveValue("");
    if (refusal.status === 412) {
      await expect.poll(() => f.reads).toBeGreaterThan(reads);
    }
    await expectNoSecretRetained(page);
  });
}

test("Verify and save is single-flight", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.route(
    "**/v1/integration-app-registrations/github",
    async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 300));
      return route.fallback();
    },
  );
  await page.goto(PAGE_PATH);
  const form = await fillExistingApp(page, "register", {
    appId: "912345",
    clientId: "Iv23liPublicClientId",
    ...SECRETS,
  });
  await form.evaluate((node) => {
    const element = node as HTMLFormElement;
    element.requestSubmit();
    element.requestSubmit();
  });
  await expect(page.getByText("Bakery Test 912345")).toBeVisible();
  expect(f.puts).toHaveLength(1);
});

test("the App's owner is the account and any account can install it by default, and an organization needs its name before anything is sent", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const owner = page.getByRole("radiogroup", { name: "Who owns the app" });
  await expect(owner.getByRole("radio", { name: "Your GitHub account" }))
    .toBeChecked();
  const install = page.getByRole("radiogroup", { name: "Who can install it" });
  await expect(install.getByRole("radio", { name: "Any GitHub account" }))
    .toBeChecked();
  await expect(install.getByRole("radio", { name: "Only your account" }))
    .not.toBeChecked();
  await owner.getByRole("radio", { name: "An organization" }).check();
  const organization = page.getByRole("textbox", { name: "Organization" });
  await expect(
    page.getByText(
      "Its name on GitHub, as in github.com/name. You need to be an owner.",
    ),
  ).toBeVisible();
  await createButton(page).click();
  await expect(page.getByText("Enter the organization's name on GitHub."))
    .toBeVisible();
  await expect(organization).toBeFocused();
  expect(f.begins).toHaveLength(0);
  await organization.fill(" acme-org ");
  await install.getByRole("radio", { name: "Only acme-org" }).check();
  await createButton(page).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toEqual([{
    name: "Bakery 127-0-0-1",
    public: false,
    organizationLogin: "acme-org",
  }]);
});

test("an App any GitHub account can install says what that means and sends it as public", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const install = page.getByRole("radiogroup", { name: "Who can install it" });
  await expect(install.getByRole("radio", { name: "Any GitHub account" }))
    .toBeChecked();
  await expect(
    install.getByText(
      "Bakery uses an installation only after someone in a Bakery organization connects it.",
      { exact: false },
    ),
  ).toBeVisible();
  await createButton(page).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toEqual([{ name: "Bakery 127-0-0-1", public: true }]);
});

test("an App only its account can install says so and sends it as private", async ({ page }) => {
  const f = await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  const install = page.getByRole("radiogroup", { name: "Who can install it" });
  await install.getByRole("radio", { name: "Only your account" }).check();
  await expect(
    install.getByText("Other accounts and organizations can't install it."),
  ).toBeVisible();
  await createButton(page).click();
  await expect.poll(() => f.githubPosts.length).toBe(1);
  expect(f.begins).toEqual([{ name: "Bakery 127-0-0-1", public: false }]);
});

for (
  const [label, value, text, link] of [
    ["any account", true, "Any GitHub account", null],
    [
      "its owner only",
      false,
      "Only bakery-owner. Other organizations can't install it.",
      "https://github.com/organizations/bakery-owner/settings/apps/bakery-test-912345/advanced",
    ],
    [
      "an unknown audience",
      null,
      "Not known",
      "https://github.com/organizations/bakery-owner/settings/apps/bakery-test-912345/advanced",
    ],
  ] as const
) {
  test(`a registered App for ${label} says who can install it`, async ({ page }) => {
    await integrationsFixture(page, { ...registered, public: value });
    await page.goto(PAGE_PATH);
    const main = page.getByTestId("installation-integrations");
    await expect(main.getByText("Who can install", { exact: true }))
      .toBeVisible();
    await expect(main.getByText(text, { exact: true })).toBeVisible();
    const change = main.getByRole("link", { name: /Change on GitHub/ });
    if (link === null) await expect(change).toHaveCount(0);
    else {
      await expect(change).toHaveAttribute("href", link);
      await expect(change).toHaveAttribute("target", "_blank");
    }
  });
}

test("a registered App its user owns links to the account's App settings", async ({ page }) => {
  await integrationsFixture(page, {
    ...registered,
    ownerType: "User",
    public: false,
  });
  await page.goto(PAGE_PATH);
  const main = page.getByTestId("installation-integrations");
  await expect(
    main.getByText("Only your account. Other organizations can't install it."),
  ).toBeVisible();
  await expect(main.getByRole("link", { name: /Change on GitHub/ }))
    .toHaveAttribute(
      "href",
      "https://github.com/settings/apps/bakery-test-912345/advanced",
    );
});

test("a registered App opens on its details and Replace credentials is its own tab", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  const app = page.getByRole("tab", { name: "App", exact: true });
  await expect(app).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Permissions" }))
    .toBeVisible();
  await expect(page.getByTestId("github-existing-app-replace")).toHaveCount(0);
  await still(page, "integrations-app");
  await page.getByRole("tab", { name: "Replace credentials" }).click();
  await expect(page.getByTestId("github-existing-app-replace")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Permissions" }))
    .toHaveCount(0);
  await page.evaluate(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
  });
  await still(page, "integrations-replace");
});

test("the notice that credentials were stored is above the tabs, whichever one is open", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  const form = await fillExistingApp(page, "replace", {
    privateKey: PRIVATE_KEY,
  });
  await form.getByRole("button", { name: "Verify and replace" }).click();
  const saved = page.getByText("GitHub confirmed the App. Credentials stored.");
  await expect(saved).toBeVisible();
  await page.getByRole("tab", { name: "App", exact: true }).click();
  await expect(saved).toBeVisible();
});

test("with no App yet only the create path shows and the existing App form is folded under it", async ({ page }) => {
  await integrationsFixture(page);
  await page.goto(PAGE_PATH);
  await expect(createButton(page)).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText([
    "App",
    "Provider credentials",
    "Storage",
  ]);
  await still(page, "integrations-new");
  await page.getByText("Use an existing GitHub App", { exact: true }).click();
  await expect(page.getByTestId("github-existing-app-register")).toBeVisible();
  await still(page, "integrations-new-existing");
});

test("Provider credentials and Storage are their own tabs, each with its own address", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(PAGE_PATH);
  await expect(page.getByTestId("linear-credentials")).toHaveCount(0);
  await expect(page.getByTestId("skill-storage")).toHaveCount(0);
  await page.getByRole("tab", { name: "Provider credentials" }).click();
  await expect(page).toHaveURL(/\?tab=providers$/);
  await expect(page.getByTestId("linear-credentials")).toBeVisible();
  await expect(page.getByTestId("slack-credentials")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Permissions" }))
    .toHaveCount(0);
  await still(page, "integrations-providers");
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page).toHaveURL(/\?tab=storage$/);
  await expect(page.getByTestId("skill-storage")).toBeVisible();
  await expect(page.getByTestId("linear-credentials")).toHaveCount(0);
  await still(page, "integrations-storage");
  await page.reload();
  await expect(page.getByRole("tab", { name: "Storage", selected: true }))
    .toBeVisible();
  await page.getByRole("tab", { name: "App", exact: true }).click();
  await expect(page).not.toHaveURL(/tab=/);
  await expect(page.getByRole("heading", { name: "Permissions" }))
    .toBeVisible();
});

test("with no App yet the Provider credentials and Storage tabs are there too", async ({ page }) => {
  await integrationsFixture(page);
  await page.goto(`${PAGE_PATH}?tab=providers`);
  await expect(page.getByRole("tab", { name: "Replace credentials" }))
    .toHaveCount(0);
  await expect(page.getByTestId("linear-credentials")).toBeVisible();
  await expect(createButton(page)).toHaveCount(0);
  await page.getByRole("tab", { name: "App", exact: true }).click();
  await expect(createButton(page)).toBeVisible();
});

test("a registration notice in the address survives a tab change", async ({ page }) => {
  await integrationsFixture(page, registered);
  await page.goto(`${PAGE_PATH}?githubAppRegistration=registered`);
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page).toHaveURL(/githubAppRegistration=registered/);
  await expect(page).toHaveURL(/tab=storage/);
});
