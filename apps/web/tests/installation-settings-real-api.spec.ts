import type { ChildProcess } from "node:child_process";
import { type Page, test } from "@playwright/test";
import {
  type ChildServer,
  control,
  expect,
  forwardToApi,
  shot,
  startChild,
  stopChild,
} from "./helpers/real-api.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";

const enabled = process.env.BAKERY_REAL_API === "1" &&
  process.env.BAKERY_REAL_API_INSTALLATION === "1";

test.describe("Installation settings against the real API", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 and BAKERY_REAL_API_INSTALLATION=1 with a test database for the child API",
  );
  let child: ChildProcess | undefined;
  let server: ChildServer;
  test.beforeAll(async () => {
    test.setTimeout(laneBudgetMs(180_000));
    ({ child, server } = await startChild<ChildServer>(
      "tests/helpers/installation-server.child.ts",
    ));
  });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
  test.afterAll(async () => {
    test.setTimeout(laneBudgetMs(120_000));
    await stopChild(child);
  });

  const open = async (
    page: Page,
    baseURL: string | undefined,
    path: string,
    cookie = server.adminCookie,
  ) => {
    await forwardToApi(page, baseURL!, server, cookie);
    await page.goto(path);
  };

  const post = (path: string, body: Record<string, unknown>) =>
    control<{ status: number }>(server, path, body);
  const settingsOnServer = (who: "admin" | "developer" = "admin") =>
    control<{
      status: number;
      code: string | null;
      body: {
        registrationMode: string;
        organizationCreationPolicy: string;
        version: number;
      } | null;
    }>(
      server,
      `/probe?who=${who}&path=${
        encodeURIComponent("/v1/installation/settings")
      }`,
    );
  const radio = (page: Page, name: RegExp) => page.getByRole("radio", { name });

  test("an administrator reads the saved settings, changes them, and the server keeps them", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    const before = await settingsOnServer();
    expect(before.body?.registrationMode).toBe("invitation");
    expect(before.body?.organizationCreationPolicy).toBe("installation_admins");
    expect(before.body?.version).toBe(1);

    await open(page, baseURL, "/installation/settings");
    await expect(radio(page, /^Invitation only/)).toBeChecked();
    await expect(radio(page, /^Installation administrators only/))
      .toBeChecked();
    await radio(page, /^Closed/).check();
    await radio(page, /^Any user/).check();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Changes saved.")).toBeVisible();
    await shot(page, "installation-real-saved");

    const after = await settingsOnServer();
    expect(after.body?.registrationMode).toBe("closed");
    expect(after.body?.organizationCreationPolicy).toBe("any_user");
    expect(after.body?.version).toBe(2);

    await page.reload();
    await expect(radio(page, /^Closed/)).toBeChecked();
    await expect(radio(page, /^Any user/)).toBeChecked();
  });

  test("a change made elsewhere is refused as a conflict, and Reload latest shows what the server holds", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    await open(page, baseURL, "/installation/settings");
    await expect(radio(page, /^Closed/)).toBeChecked();
    expect(
      (await post("/settings", {
        registrationMode: "closed",
        organizationCreationPolicy: "installation_admins",
      })).status,
    ).toBe(200);

    await radio(page, /^Invitation only/).check();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings changed while you were editing"))
      .toBeVisible();
    await shot(page, "installation-real-conflict");

    const held = await settingsOnServer();
    expect(held.body?.registrationMode).toBe("closed");
    expect(held.body?.organizationCreationPolicy).toBe("installation_admins");
    expect(held.body?.version).toBe(3);

    await page.getByRole("button", { name: "Reload latest" }).click();
    await expect(radio(page, /^Closed/)).toBeChecked();
    await expect(radio(page, /^Installation administrators only/))
      .toBeChecked();
  });

  test("a member who is not an installation administrator can neither read nor change the settings", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    const refused = await settingsOnServer("developer");
    expect(refused.status).toBe(403);
    expect(refused.body).not.toHaveProperty("registrationMode");

    await open(page, baseURL, "/installation/settings", server.developerCookie);
    await expect(
      page.getByText(
        "Only installation administrators can view or change these settings.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save settings" }))
      .toHaveCount(0);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await shot(page, "installation-real-member");
  });
});
