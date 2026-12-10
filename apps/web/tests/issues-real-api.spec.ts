import type { ChildProcess } from "node:child_process";
import { type Page, type Route, test } from "@playwright/test";
import {
  type AdminChildServer,
  control,
  expect,
  forwardToApi,
  shot,
  startChild,
  stopChild,
} from "./helpers/real-api.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";

const enabled = process.env.BAKERY_REAL_API === "1" &&
  process.env.BAKERY_REAL_API_ISSUES === "1";
const APP_NAME = "Acme Issues Proof";
const CONNECT_PAGE = "/settings/organization/integrations";
const INSTALLATION_PAGE = "/settings/installation/integrations";

test.describe("Issues against the real API and the fake GitHub App", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 and BAKERY_REAL_API_ISSUES=1 with a test database for the child API",
  );

  let child: ChildProcess | undefined;
  let server: AdminChildServer;

  test.beforeAll(async () => {
    test.setTimeout(laneBudgetMs(180_000));
    const started = await startChild<AdminChildServer>(
      "tests/helpers/issues-server.child.ts",
    );
    child = started.child;
    server = started.server;
  });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
  test.afterAll(async () => {
    test.setTimeout(laneBudgetMs(120_000));
    await stopChild(child);
  });

  const post = (path: string, body: Record<string, unknown>) =>
    control<Record<string, string>>(server, path, body);

  const open = async (page: Page, baseURL: string | undefined) => {
    await forwardToApi(
      page,
      baseURL!,
      { ...server, developerCookie: server.adminCookie },
      server.adminCookie,
    );
    const redirect = (route: Route, path: string) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><title>GitHub</title><script>location.replace(${
          JSON.stringify(`${baseURL}${path}`)
        })</script>`,
      });
    await page.route("https://github.com/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const state = url.searchParams.get("state") ?? "";
      if (
        request.method() === "POST" && url.pathname === "/settings/apps/new"
      ) {
        const manifest = new URLSearchParams(request.postData() ?? "").get(
          "manifest",
        )!;
        const { code } = await post("/manifest", { manifest });
        return redirect(
          route,
          `/v1/integration-auth/github/manifest-callback?${new URLSearchParams({
            code,
            state,
          })}`,
        );
      }
      const install = /^\/apps\/([a-z0-9-]+)\/installations\/new$/.exec(
        url.pathname,
      );
      if (install) {
        const { installationId } = await post("/install", {
          slug: install[1],
        });
        return redirect(
          route,
          `/v1/integration-auth/github/setup?${new URLSearchParams({
            installation_id: String(installationId),
            setup_action: "install",
            state,
          })}`,
        );
      }
      if (url.pathname === "/login/oauth/authorize") {
        const { code } = await post("/authorize", {
          authorizationUrl: url.href,
        });
        return redirect(
          route,
          `/v1/integration-auth/github/callback?${new URLSearchParams({
            code,
            state,
          })}`,
        );
      }
      return route.fulfill({ status: 404, body: "not a GitHub page here" });
    });
  };

  const sourcesOnServer = async () => {
    const probe = await control<{
      status: number;
      body: {
        items: {
          id: string;
          enabled: boolean;
          externalContainerId: string;
          repositoryId: string;
        }[];
      };
    }>(
      server,
      `/probe?path=${encodeURIComponent("/v1/ticket-sources")}`,
    );
    expect(probe.status, JSON.stringify(probe)).toBe(200);
    return probe.body.items;
  };
  const chooseSheet = (page: Page) =>
    page.getByRole("dialog", { name: "Choose repositories" });
  const repositorySwitch = (page: Page) =>
    chooseSheet(page).getByRole("switch", {
      name: "Take issues from this repository",
    });

  test("an administrator connects GitHub and adds its repository to a project", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(180_000));
    await open(page, baseURL);
    await page.goto(INSTALLATION_PAGE);
    await page.getByRole("textbox", { name: "App name" }).fill(APP_NAME);
    await page.getByRole("button", { name: "Create GitHub App" }).click();
    await expect(page).toHaveURL(/githubAppRegistration=registered/, {
      timeout: 30_000,
    });
    await page.goto(CONNECT_PAGE);
    await page.getByRole("button", { name: "Connect GitHub", exact: true })
      .click();
    await expect(page).toHaveURL(
      /\/settings\/organization\/integrations\/[0-9a-f-]{36}\?githubConnection=pending/,
      { timeout: 30_000 },
    );
    await page.getByRole("checkbox", { name: "bakery" }).check();
    await page.getByRole("button", { name: "Save selection" }).click();
    await expect(page.getByText("Repositories (1 selected)")).toBeVisible();
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByText("Not checked yet").first()).toBeVisible({
      timeout: 30_000,
    });

    await page.goto("/tasks/issues");
    await expect(
      page.getByText("Bakery isn't taking issues from any repository"),
    ).toBeVisible();
    await shot(page, "issues-real-first-use");
    await page.getByRole("button", { name: "Choose repositories" }).first()
      .click();
    await expect(
      chooseSheet(page).getByText(
        "Bakery does not work in any repository yet. Add one in Repositories first.",
      ),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/projects");
    await page.getByRole("button", { name: "Add a repository" }).first()
      .click();
    await page.getByRole("button", { name: /acme-org\/bakery/ }).click();
    await page.getByLabel("Application name").fill("Acme Web");
    await page.getByLabel("Application short name").fill("acme-web");
    await page.getByRole("button", { name: "Add repository", exact: true })
      .last().click();
    await expect(page.getByText("No repositories yet")).toHaveCount(0);
    await expect(page.getByText("Adding acme-org/bakery.")).toHaveCount(0);
    await shot(page, "issues-real-project");
  });

  test("choosing the repository for issues is saved by the server with its stable GitHub id", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    expect(await sourcesOnServer()).toEqual([]);
    await open(page, baseURL);
    await page.goto("/tasks/issues");
    await page.getByRole("button", { name: "Choose repositories" }).first()
      .click();
    await expect(chooseSheet(page).getByText("acme-org/bakery")).toBeVisible();
    await repositorySwitch(page).click();
    await expect(page.getByLabel("Start work label")).toHaveValue("bakery");
    await shot(page, "issues-real-choose");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(chooseSheet(page)).toHaveCount(0);
    await expect(page.getByText("Bakery hasn't read your repositories yet"))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(1);

    const [source] = await sourcesOnServer();
    expect(source?.enabled).toBe(true);
    expect(source?.externalContainerId).toMatch(/^[0-9]+$/);
    await shot(page, "issues-real-chosen");
  });

  test("Refresh reads GitHub and says so only until the read is done, then the repository is turned off", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    await open(page, baseURL);
    await page.goto("/tasks/issues");
    await expect(page.getByText("Bakery hasn't read your repositories yet"))
      .toBeVisible();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByText("Updated from GitHub just now")).toBeVisible();
    const reading = page.getByText(
      "Bakery is reading GitHub. The list updates when it's done.",
    );
    await expect(reading).toHaveCount(0);
    await shot(page, "issues-real-read");

    await page.getByRole("button", { name: "Choose repositories" }).first()
      .click();
    await expect(repositorySwitch(page)).toBeChecked();
    await repositorySwitch(page).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(chooseSheet(page)).toHaveCount(0);
    await expect.poll(async () => (await sourcesOnServer())[0]?.enabled)
      .toBe(false);
    await expect(reading).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(0);
    await expect(
      page.getByText("Bakery isn't taking issues from any repository"),
    ).toBeVisible();
    await shot(page, "issues-real-off");
    await page.getByRole("button", { name: "Choose repositories" }).last()
      .click();
    await expect(repositorySwitch(page)).not.toBeChecked();
    await repositorySwitch(page).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(chooseSheet(page)).toHaveCount(0);
    await expect.poll(async () => (await sourcesOnServer())[0]?.enabled)
      .toBe(true);
    await expect(page.getByText("Updated from GitHub just now")).toBeVisible();
    await shot(page, "issues-real-on-again");
  });
});
