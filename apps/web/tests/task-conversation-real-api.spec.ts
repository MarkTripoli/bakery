import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { submitUntilAccepted } from "./helpers/api-retry.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import { runScript } from "./helpers/script-runner.ts";

const realApi = process.env.BAKERY_REAL_API === "1";
const email = process.env.BAKERY_REAL_EMAIL ?? "fs26-admin@example.test";
const password = process.env.BAKERY_REAL_PASSWORD ?? "Fs26-Admin-Passw0rd-1";
const scriptDirectory = fileURLToPath(
  new URL("../../../tests/fixtures/scripted-coordinator/", import.meta.url),
);
const shotDirectory = process.env.BAKERY_FS26_SHOTS ?? "";
const helper = (name: string) =>
  fileURLToPath(new URL(`../../../tests/helpers/${name}.ts`, import.meta.url));

const placed: string[] = [];
/** Place a committed template as the scripted outcome for one conversation. */
function script(conversationId: string, template: string) {
  const target = `${scriptDirectory}${conversationId}.json`;
  copyFileSync(`${scriptDirectory}templates/${template}.json`, target);
  if (!placed.includes(target)) placed.push(target);
}

function helperScript(file: string, env: Record<string, string> = {}) {
  return runScript(helper(file), [email], { env: env });
}

async function shot(page: Page, name: string) {
  if (!shotDirectory) return;
  mkdirSync(shotDirectory, { recursive: true });
  await page.screenshot({
    path: `${shotDirectory}/${name}.png`,
    fullPage: true,
  });
}

const conversationRegion = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const message = (page: Page) =>
  page.getByRole("textbox", { name: "Message this task" });
const send = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
const approve = (page: Page, n: number) =>
  page.getByRole("button", { name: `Approve plan, version ${n}`, exact: true });

async function planningOnly(page: Page) {
  const toggle = page.getByRole("menuitemcheckbox", { name: "Planning only" });
  if (!(await toggle.isVisible())) {
    await page.getByRole("button", { name: "More task actions" }).click();
  }
  return toggle;
}

async function say(page: Page, intent: "Team note" | "Agent", body: string) {
  await page.getByLabel(intent, { exact: true }).check({ force: true });
  await message(page).fill(body);
  await send(page).click();
}

async function api<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path, {
    headers: { "Bakery-Organization-Id": organizationId },
  });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return await response.json() as T;
}

let organizationId = "";

test.afterAll(() => {
  for (const file of placed) rmSync(file, { force: true });
});

test(
  "task conversation loop on the real API",
  async ({ browser }, testInfo) => {
    test.skip(
      !realApi,
      "set BAKERY_REAL_API=1 against the owned scripted stack",
    );
    test.setTimeout(laneBudgetMs(240_000));
    expect(process.env.BAKERY_ENV, "needs the isolated test environment").toBe(
      "test",
    );

    helperScript("web-auth-seed", { WEB_AUTH_SEED_PASSWORD: password });
    const seeded = JSON.parse(
      helperScript("web-conversation-seed").trim().split("\n").at(-1) ?? "null",
    ) as { organizationId: string; repositoryId: string };
    organizationId = seeded.organizationId;

    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    await page.goto("/sign-in");
    await submitUntilAccepted(page, "/api/auth/sign-in/email", async () => {
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
    });
    await expect(page).toHaveURL("/tasks/new");

    // A previous interrupted run may have left a pseudo-locale preference.
    const stored = await (await page.request.get("/v1/user-preferences"))
      .json() as {
        locale: string | null;
        casVersion: number;
      };
    if (stored.locale !== null) {
      await page.request.patch("/v1/user-preferences", {
        headers: {
          "Idempotency-Key": crypto.randomUUID(),
          Origin: new URL(page.url()).origin,
        },
        data: { locale: null, expectedCasVersion: stored.casVersion },
      });
      await page.reload();
    }

    // ---- Plan first creates the task and no run ---------------------------
    await page.goto("/tasks/new");
    await page.getByRole("combobox", { name: /^Repository/ }).selectOption(
      seeded.repositoryId,
    );
    await page.getByRole("textbox", { name: "What should the agent do?" }).fill(
      "Repository onboarding\n\nChoose a repository and check the worker toolchain.",
    );
    await page.getByText("More options").click();
    await page.getByRole("switch", { name: "Ask for a plan first" }).check();
    await page.getByRole("button", { name: "Start task", exact: true }).click();
    // Task creation is three server round trips (create, tasks.list and
    // workflowPresets.list refetches) before the page navigates.
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/, {
      timeout: 30_000,
    });
    const taskId = page.url().split("/").at(-1)!;
    const task = await api<{
      conversationId: string;
      status: string;
      currentRunId: string | null;
      approvalPolicy: { plan: string; presetId?: string };
    }>(page, `/v1/tasks/${taskId}`);
    expect(task.approvalPolicy).toEqual({
      plan: "human_approval",
      presetId: "fixed-coding",
    });
    expect(task.currentRunId).toBeNull();
    const conversationId = task.conversationId;
    await expect(conversationRegion(page)).toBeVisible();
    await expect(page.locator('[data-stage="plan"]')).toContainText(
      "Human approval",
    );
    expect(
      (await api<{ items: unknown[] }>(page, `/v1/tasks/${taskId}/runs`)).items,
    ).toHaveLength(0);
    await shot(page, "01-plan-first-empty");

    // ---- discuss does not start an agent turn ------------------------------
    await say(page, "Team note", "Let's make onboarding feel straightforward.");
    await expect(page.getByRole("log").getByText("Let's make onboarding"))
      .toBeVisible();
    expect(
      (await api<{ items: unknown[] }>(
        page,
        `/v1/conversations/${conversationId}/turns`,
      )).items,
    ).toHaveLength(0);

    // ---- ask agent: queued/active turn, then the agent reply replays -------
    script(conversationId, "fs26-reply");
    await say(page, "Agent", "What do you think?");
    await expect(page.getByText("I read the task.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.locator('[data-variant="agent"]').first()).toContainText(
      "Agent",
    );
    await expect(page.locator('[data-ui-region="turn-status"]')).toHaveCount(
      0,
      {
        timeout: 30_000,
      },
    );

    // ---- a durable question appears and is answered ------------------------
    script(conversationId, "fs26-question");
    await say(page, "Agent", "Plan it, please.");
    await expect(page.getByText("Which repositories should we import?"))
      .toBeVisible({
        timeout: 60_000,
      });
    await shot(page, "02-question");
    // The answer enqueues one follow-up turn; script the plan first.
    script(conversationId, "fs26-plan");
    await page.getByLabel("Bakery only").check({ force: true });
    await page.getByRole("button", { name: "Send answer" }).click();
    await expect(page.getByText("Recorded answer")).toBeVisible();

    // ---- plan revision 1 with numbered steps -------------------------------
    const plan = page.locator('[data-ui-region="plan-revision"]');
    await expect(plan).toContainText("Plan, version 1", { timeout: 60_000 });
    await expect(plan.getByRole("listitem")).toHaveCount(3);
    await expect(plan).toContainText("1. Select the repository");
    await expect(approve(page, 1)).toBeEnabled();
    await shot(page, "03-plan-revision-1");

    // A second browser page keeps revision 1 on screen; its reads are then
    // blocked so it cannot learn about the newer revision.
    const stale = await context.newPage();
    const planReads = (url: URL) =>
      url.pathname === "/v1/plan-revisions" || url.pathname === "/v1/approvals";
    const blockPlanReads = (route: Route) => route.abort();
    await stale.goto(`/tasks/${taskId}`);
    await expect(approve(stale, 1)).toBeVisible({ timeout: 30_000 });
    await stale.route(planReads, blockPlanReads);

    // ---- request changes -> new turn -> revision 2 supersedes 1 ------------
    script(conversationId, "fs26-plan-revised");
    await page.getByRole("button", { name: "Request changes", exact: true })
      .click();
    await page.getByRole("textbox", { name: "What should change?" }).fill(
      "Please give the retry action its own step.",
    );
    await page.getByRole("button", { name: "Send change request" }).click();
    await expect(plan).toContainText("Plan, version 2", { timeout: 60_000 });
    await expect(plan.getByRole("listitem")).toHaveCount(4);
    await expect(page.getByRole("log").getByText("give the retry action"))
      .toBeVisible();
    await expect(approve(page, 2)).toBeEnabled();
    await shot(page, "04-plan-revision-2");

    // ---- approving the obsolete revision is refused ------------------------
    await approve(stale, 1).click();
    await expect(stale.getByText("Nothing was decided")).toBeVisible();
    await stale.unroute(planReads, blockPlanReads);
    await expect(stale.getByText("Plan, version 1 is out of date"))
      .toBeVisible(
        {
          timeout: 30_000,
        },
      );
    await expect(approve(stale, 2)).toBeVisible();
    await shot(stale, "05-obsolete-conflict");
    await stale.close();

    // ---- reject/changes-requested prevent the gated run --------------------
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Fixed coding",
    });
    await page.getByRole("button", { name: "Start agent" }).click();
    await expect(page.getByText("The server did not admit the run."))
      .toBeVisible({
        timeout: 30_000,
      });
    expect(
      (await api<{ items: unknown[] }>(page, `/v1/tasks/${taskId}/runs`)).items,
    ).toHaveLength(0);

    // ---- reload continues the same durable conversation --------------------
    await page.reload();
    await expect(plan).toContainText("Plan, version 2");
    await expect(page.getByRole("log").getByText("Let's make onboarding"))
      .toBeVisible();
    await expect(page.getByText("I read the task.")).toBeVisible();

    // ---- the draft is private: persisted, never sent until Send ------------
    const sentMessages: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" && request.url().includes("/messages")
      ) sentMessages.push(request.postData() ?? "");
    });
    await message(page).fill("A private thought");
    await page.reload();
    await expect(message(page)).toHaveValue("A private thought");
    expect(sentMessages).toHaveLength(0);
    await message(page).fill("");

    // ---- planning-only is kept across reload -------------------------------
    await (await planningOnly(page)).check({ force: true });
    await expect(await planningOnly(page)).toBeChecked();
    await page.reload();
    await expect(await planningOnly(page)).toBeChecked();
    expect(
      (await api<{ planningOnly: boolean }>(page, `/v1/tasks/${taskId}`))
        .planningOnly,
    ).toBe(true);
    await (await planningOnly(page)).uncheck({ force: true });
    await expect(await planningOnly(page)).not.toBeChecked();
    await page.keyboard.press("Escape");

    // ---- approve the exact revision, then the run starts -------------------
    await approve(page, 2).click();
    await expect(page.getByText("You approved plan, version 2")).toBeVisible();
    await expect(approve(page, 2)).toHaveCount(0);
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Fixed coding",
    });
    await page.getByRole("button", { name: "Start agent" }).click();
    await expect.poll(
      async () =>
        (await api<{ currentRunId: string | null }>(
          page,
          `/v1/tasks/${taskId}`,
        ))
          .currentRunId,
      { timeout: 60_000 },
    ).not.toBeNull();
    const started = await api<{ currentRunId: string }>(
      page,
      `/v1/tasks/${taskId}`,
    );
    await page.reload();
    await expect(conversationRegion(page)).toBeVisible();
    await expect(plan).toContainText("Plan, version 2");
    await expect(page.getByText("A run is in progress.")).toBeVisible();
    await shot(page, "06-run-started");
    expect(
      (await api<{ items: { id: string }[] }>(page, `/v1/tasks/${taskId}/runs`))
        .items.map((run) => run.id),
    ).toContain(started.currentRunId);

    // ---- questions during execution are preserved and routed ---------------
    const controls = await api<
      { actions: { action: string; canRequest: boolean; reason: string }[] }
    >(page, `/v1/runs/${started.currentRunId}/controls`);
    for (const control of controls.actions.filter((item) => !item.canRequest)) {
      expect(["no_active_attempt", "unsupported", "already_terminal"])
        .toContain(
          control.reason,
        );
    }
    script(conversationId, "fs26-results");
    await say(page, "Agent", "How is the run going?");
    await expect(page.getByText("The run finished.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole("log").getByText("How is the run going?"))
      .toBeVisible();

    // ---- final results are discussed and a revision is requested (AC3) -----
    script(conversationId, "fs26-plan-revised");
    await say(page, "Agent", "Revise the plan to add retries.");
    await expect(plan).toContainText("Plan, version 3", { timeout: 60_000 });
    await shot(page, "07-results-revision");

    // ---- keyboard: send with Control+Enter, focus stays in the composer ----
    await message(page).focus();
    await page.keyboard.type("Thanks, noted.");
    await page.keyboard.press("Control+Enter");
    await expect(page.getByRole("log").getByText("Thanks, noted."))
      .toBeVisible();

    // ---- a11y and narrow RTL zoom on real data -----------------------------
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const preferences = await api<{ casVersion: number }>(
      page,
      "/v1/user-preferences",
    );
    const patched = await page.request.patch("/v1/user-preferences", {
      headers: {
        "Bakery-Organization-Id": organizationId,
        "Idempotency-Key": crypto.randomUUID(),
        Origin: new URL(page.url()).origin,
      },
      data: { locale: "ar-XB", expectedCasVersion: preferences.casVersion },
    });
    expect(patched.ok(), await patched.text()).toBe(true);
    const patchedVersion =
      ((await patched.json()) as { casVersion: number }).casVersion;
    await page.setViewportSize({ width: 320, height: 800 });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    // The region name is pseudo-localized here, so address it by its marker.
    await expect(page.locator('[data-ui-region="task-conversation"]'))
      .toBeVisible();
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
    await shot(page, "08-rtl-320");
    const reset: Locator = page.locator("html");
    await expect(reset).toHaveAttribute("dir", "rtl");
    const restored = await page.request.patch("/v1/user-preferences", {
      headers: {
        "Bakery-Organization-Id": organizationId,
        "Idempotency-Key": crypto.randomUUID(),
        Origin: new URL(page.url()).origin,
      },
      data: { locale: null, expectedCasVersion: patchedVersion },
    });
    expect(restored.ok(), await restored.text()).toBe(true);
    testInfo.annotations.push({ type: "task", description: taskId });

    // ---- reject prevents the gated run on a second task --------------------
    await page.setViewportSize({ width: 1440, height: 1000 });
    const created = await page.request.post("/v1/tasks", {
      headers: {
        "Bakery-Organization-Id": organizationId,
        "Idempotency-Key": crypto.randomUUID(),
        Origin: new URL(page.url()).origin,
      },
      data: {
        applicationId: (await api<{ applicationId: string }>(
          page,
          `/v1/tasks/${taskId}`,
        )).applicationId,
        repositoryId: seeded.repositoryId,
        taskType: "feature",
        title: "Reject path",
        description: "A plan the person rejects.",
        approvalPolicy: { plan: "human_approval" },
      },
    });
    expect(created.status()).toBe(201);
    const second = await created.json() as {
      id: string;
      conversationId: string;
    };
    script(second.conversationId, "fs26-plan");
    await page.goto(`/tasks/${second.id}`);
    await say(page, "Agent", "Plan this one.");
    await expect(approve(page, 1)).toBeEnabled({ timeout: 60_000 });
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Reject", exact: true })
      .click();
    await expect(page.getByText("You rejected plan, version 1")).toBeVisible();
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Fixed coding",
    });
    await page.getByRole("button", { name: "Start agent" }).click();
    await expect(page.getByText("The server did not admit the run."))
      .toBeVisible({
        timeout: 30_000,
      });
    expect(
      (await api<{ items: unknown[] }>(page, `/v1/tasks/${second.id}/runs`))
        .items,
    ).toHaveLength(0);
    await context.close();
  },
);
