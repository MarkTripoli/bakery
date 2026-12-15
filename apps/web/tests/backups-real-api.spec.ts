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
  process.env.BAKERY_REAL_API_BACKUPS === "1";

const loaded = { timeout: laneBudgetMs(60_000) };

type Held<T> = { status: number; body: T };
type Status = { runnerConfigured: boolean; waitingRunId: string | null };

test.describe("Backups and restore against the real API", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ timezoneId: "America/Bogota" });
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 and BAKERY_REAL_API_BACKUPS=1 with a test database for the child API",
  );
  let child: ChildProcess | undefined;
  let server: ChildServer;
  test.beforeAll(async () => {
    test.setTimeout(laneBudgetMs(180_000));
    ({ child, server } = await startChild<ChildServer>(
      "tests/helpers/backups-server.child.ts",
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
  const held = <T>(path: string) =>
    control<Held<T>>(server, `/probe?path=${encodeURIComponent(path)}`);
  const status = async () =>
    (await held<Status>("/v1/installation/backups/status")).body;
  const asBackupService = async <T>(
    key: string,
    path: string,
    body: unknown,
  ) => {
    const response = await fetch(`${server.apiUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        origin: server.publicOrigin,
      },
      body: JSON.stringify(body),
    });
    expect(response.status, path).toBe(200);
    return await response.json() as T;
  };

  test("the key made on the page lets the backup service finish the backup asked for there", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(150_000));
    expect((await status()).runnerConfigured).toBe(false);
    await open(page, baseURL, "/installation/backups");
    await expect(
      page.getByRole("heading", { name: "Backups need the backup service" }),
    ).toBeVisible(loaded);
    await shot(page, "backups-real-no-service");
    await page.getByRole("button", { name: "Make the key" }).click();
    const dialog = page.getByRole("dialog", { name: "The backup service key" });
    const shown = dialog.locator("[data-value='runner-key']");
    await expect(shown).toHaveText(/\S{20,}/);
    const key = (await shown.textContent())!.trim();
    await dialog.getByRole("checkbox", { name: "I have copied it" }).check();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);

    await page.getByRole("button", { name: "Back up now" }).click();
    await expect.poll(async () => (await status()).waitingRunId).not.toBeNull();
    const asked = (await status()).waitingRunId;
    await expect(
      page.getByText("Waiting for the backup service to start it."),
    ).toBeVisible();
    await expect(
      page.getByText("It starts when the backup service picks it up."),
    ).toHaveCount(0);
    await shot(page, "backups-real-waiting");

    const claim = await asBackupService<
      { claimed: boolean; runId: string; leaseToken: string }
    >(key, "/v1/backup-runner/claims", {});
    expect(claim).toMatchObject({ claimed: true, runId: asked });
    await asBackupService(
      key,
      `/v1/backup-runner/runs/${claim.runId}/reports`,
      {
        leaseToken: claim.leaseToken,
        sequence: 1,
        status: "completed",
        sizeBytes: "1610612736",
        locations: ["server-host"],
      },
    );

    await page.reload();
    const run = page.locator("[data-run]").first();
    await expect(run).toContainText("A person", loaded);
    await expect(run).toContainText("1.6 GB");
    await expect(run).toContainText("This server");
    expect(
      (await held<{ items: { id: string; status: string }[] }>(
        "/v1/installation/backups",
      )).body.items[0],
    ).toMatchObject({ id: asked, status: "completed" });
    await shot(page, "backups-real-finished");
  });

  test("the schedule saved on the settings page is what the server holds", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(120_000));
    await open(page, baseURL, "/installation/backups/settings");
    const schedule = page.locator("[data-section='schedule']");
    await schedule.getByLabel("Back up automatically").check();
    await schedule.getByLabel("How often").selectOption("weekly");
    await schedule.getByLabel("At (UTC)").fill("04:30");
    await schedule.getByLabel("Keep each backup for").fill("45");
    await schedule.getByRole("button", { name: "Save schedule" }).click();
    await expect(schedule.locator("[data-result='saved']"))
      .toContainText("Schedule saved.");
    expect((await held("/v1/installation/backup-schedule")).body)
      .toMatchObject({
        enabled: true,
        interval: "weekly",
        timeOfDayUtc: "04:30",
        daysToKeep: 45,
      });
    await page.reload();
    await expect(schedule.getByLabel("How often")).toHaveValue(
      "weekly",
      loaded,
    );
    await expect(schedule.getByLabel("At (UTC)")).toHaveValue("04:30");
    await expect(schedule).toContainText("Sunday 23:30 your time.");
    await shot(page, "backups-real-schedule");
  });

  test("a held restore is turned back on in three confirmed steps", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(150_000));
    await open(page, baseURL, "/installation/restore");
    await expect(page.getByText("No restore is waiting")).toBeVisible(loaded);
    await expect(page.getByRole("heading", { name: "Restore", exact: true }))
      .toBeVisible();
    const { backupName } = await control<{ backupName: string }>(
      server,
      "/restore",
      {},
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Finish the restore" }))
      .toBeVisible(loaded);
    const record = page.getByTestId("restore-record");
    await expect(record).toContainText(backupName);
    await expect(record).toContainText("3 outside actions are held");
    await shot(page, "backups-real-restore-held");

    for (
      const [step, button] of [
        ["intake", "Turn on new work"],
        ["dispatch", "Start background work"],
        ["workers", "Let machines take work"],
      ] as const
    ) {
      const card = page.locator(`[data-restore-step="${step}"]`);
      await expect(card).toHaveAttribute("data-restore-state", "next");
      if (step !== "intake") {
        await card.getByRole("checkbox", {
          name: "I have done this on the server.",
        }).check();
      }
      await page.locator(`#restore-confirm-${step}`).fill(backupName);
      await page.getByRole("button", { name: button }).click();
      await expect(card).toHaveAttribute("data-restore-state", "done");
    }
    await expect(page.getByText("Restore finished")).toBeVisible();
    const after = await held<{
      restore: {
        backupName: string;
        nextStep: string | null;
        releasedAt: string | null;
      };
    }>("/v1/installation/restore");
    expect(after.body.restore).toMatchObject({ backupName, nextStep: null });
    expect(after.body.restore.releasedAt).not.toBeNull();
    await page.reload();
    await expect(page.getByText("Restore finished")).toBeVisible(loaded);
    await expect(page.getByText(/then look at the 3 held outside actions\.$/))
      .toBeVisible();
    await shot(page, "backups-real-restore-finished");
  });

  test("a developer is told only an installation administrator sees backups", async ({ page, baseURL }) => {
    test.setTimeout(laneBudgetMs(90_000));
    await open(page, baseURL, "/installation/backups", server.developerCookie);
    await expect(
      page.getByText("Only an installation administrator can see backups."),
    ).toBeVisible(loaded);
    await expect(page.getByRole("button", { name: "Back up now" }))
      .toHaveCount(0);
  });
});
