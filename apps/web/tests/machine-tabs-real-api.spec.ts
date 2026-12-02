import type { ChildProcess } from "node:child_process";
import { type Page, test } from "@playwright/test";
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
  process.env.BAKERY_REAL_API_MACHINE_TABS === "1";

test.describe("Machine tabs against the real API", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 and BAKERY_REAL_API_MACHINE_TABS=1 with a test database for the child API",
  );
  let child: ChildProcess | undefined;
  let server: AdminChildServer & { workerHostId: string };
  test.beforeAll(async () => {
    test.setTimeout(laneBudgetMs(180_000));
    ({ child, server } = await startChild<
      AdminChildServer & { workerHostId: string }
    >(
      "tests/helpers/machine-tabs-server.child.ts",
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
  ) => {
    await forwardToApi(page, baseURL!, server, server.adminCookie);
    await page.goto(path);
  };
  const machineOnServer = () =>
    control<{
      status: number;
      body: {
        name: string;
        os: string;
        architecture: string;
        desiredMode: string;
      };
    }>(
      server,
      `/probe?path=${encodeURIComponent(`/v1/workers/${server.workerHostId}`)}`,
    );
  const tab = (page: Page, name: string) =>
    page.getByRole("tab", { name, exact: true });

  test("the list opens the machine and each tab shows what the server holds", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    const held = await machineOnServer();
    expect(held.status).toBe(200);
    expect(held.body).toMatchObject({
      name: "build-box",
      os: "linux",
      architecture: "x64",
    });

    await open(page, baseURL, "/machines");
    await page.getByRole("row", { name: /build-box/ })
      .getByText("Open", { exact: true }).click();
    const detail = page.getByTestId("machine-detail-page");
    await expect(page).toHaveURL(
      new RegExp(`/machines/${server.workerHostId}$`),
    );
    await expect(detail).toContainText("Linux · x86_64");
    await shot(page, "machine-real-overview");

    for (
      const [name, path, text] of [
        ["Accounts", "accounts", "Nothing to sign in to yet"],
        ["Models", "models", "No models yet"],
        ["Work", "work", "Nothing is running on this machine."],
        ["Checks and software", "checks", "No software has been reported."],
      ] as const
    ) {
      await tab(page, name).click();
      await expect(page).toHaveURL(new RegExp(`/${path}$`));
      await expect(detail.getByText(text)).toBeVisible();
      await shot(page, `machine-real-${path}`);
    }
    await page.reload();
    await expect(tab(page, "Checks and software")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(detail.getByText("No failed checks reported.")).toBeVisible();
  });

  test("pausing from the page is saved on the server and Take work again resumes it", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    expect((await machineOnServer()).body.desiredMode).toBe("accepting");
    await open(page, baseURL, `/machines/${server.workerHostId}`);
    const mode = page.getByTestId("machine-mode");
    await expect(mode.getByRole("radio", { name: "Taking work" }))
      .toBeChecked();
    await mode.getByRole("radio", { name: "Paused" }).click({ force: true });
    await expect(
      page.getByText("It takes no new work until someone resumes it."),
    )
      .toBeVisible();
    await expect.poll(async () => (await machineOnServer()).body.desiredMode)
      .toBe("paused");
    await shot(page, "machine-real-paused");

    await page.reload();
    await expect(mode.getByRole("radio", { name: "Paused" })).toBeChecked();
    await page.getByRole("button", { name: "Take work again" }).click();
    await expect(mode.getByText("Taking work again.")).toBeVisible();
    await expect.poll(async () => (await machineOnServer()).body.desiredMode)
      .toBe("accepting");
    await shot(page, "machine-real-resumed");
  });
});
