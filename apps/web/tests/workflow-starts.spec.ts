import { expect, type Page, test } from "@playwright/test";
import {
  libraryFixture,
  PERSON_ORIGIN,
  uuid,
} from "./helpers/library-fixture.ts";
import {
  API,
  EDIT,
  installWorkflowEditor,
  json,
  type Setup,
  WEB,
  WORKFLOW,
} from "./helpers/workflow-editor-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const NEEDS = {
  repositoryId: { type: "uuid", required: true },
  brief: { type: "TaskBrief", required: true },
};
const SCHEDULE = {
  id: "nightly",
  on: { kind: "schedule", cron: "0 2 * * *", timezone: "Europe/London" },
};

async function editor(page: Page, setup: Setup = {}) {
  const server = await installWorkflowEditor(page, setup);
  await page.goto(EDIT);
  await expect(startCard(page)).toBeVisible();
  return server;
}

const startCard = (page: Page) => page.locator("[data-card='start']");
const openStart = (page: Page) =>
  startCard(page).getByRole("button").first().click();
const rows = (page: Page) => page.getByTestId("start-row");
const field = (page: Page, name: string, exact = false) =>
  rows(page).first().getByRole("combobox", { name, exact });
const add = (page: Page) => page.getByRole("button", { name: "Add a trigger" });

test.describe("workflow editor: how it starts", () => {
  test("a start is added, scoped to a repository and saved with the draft", async ({ page }) => {
    const server = await editor(page);
    await expect(startCard(page)).toContainText("From a task");
    await openStart(page);
    await expect(
      page.getByText(
        "Add one to have Bakery start this workflow when something happens",
      ),
    ).toBeVisible();
    await still(page, "starts-none");
    await add(page).click();
    await expect(startCard(page)).toContainText(
      "From a task · 1 trigger",
    );
    await expect(field(page, "Repository")).toHaveValue("");
    await expect(field(page, "Repository").locator("option")).toHaveText([
      "Any connected repository",
      "acme/api",
    ]);
    await field(page, "When").selectOption("work_item.labeled");
    await expect(page.getByText("Any label counts.")).toBeVisible();
    await field(page, "Repository").selectOption(API.id);
    await expect.poll(() => server.saves.at(-1)).toEqual([{
      id: "start-1",
      budgetUsd: 5,
      on: {
        kind: "event",
        eventKind: "work_item.labeled",
        filter: { repositoryId: 5001 },
      },
    }]);
    await still(page, "starts-event");
  });

  test("without spend limits a trigger asks for no spend amount", async ({ page }) => {
    const server = await editor(page, { spendLimits: false });
    await openStart(page);
    await add(page).click();
    await expect(field(page, "Repository")).toBeVisible();
    await expect(page.getByRole("textbox", { name: /Spend limit/ }))
      .toHaveCount(0);
    await expect(rows(page).first()).not.toContainText("USD");
    await expect.poll(() => server.saves.at(-1)?.length).toBe(1);
  });

  test("a workflow with required inputs asks for them before it publishes", async ({ page }) => {
    const server = await editor(page, { inputs: NEEDS });
    await openStart(page);
    await add(page).click();
    await expect(startCard(page)).toContainText("Needs setup");
    await expect(page.getByText("Choose the repository this start runs in."))
      .toBeVisible();
    await still(page, "starts-needs-input");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "Trigger: choose a repository.",
    );
    await expect(dialog.getByRole("button", { name: "Publish and use" }))
      .toHaveCount(0);
    await still(page, "starts-publish-blocked");
    await dialog.getByRole("button", { name: "Show me" }).first().click();
    await expect(field(page, "Repository")).toBeFocused();
    await field(page, "Repository").selectOption(WEB.id);
    await expect(
      page.getByText("Events from other repositories are recorded as failed"),
    ).toBeVisible();
    const title = page.getByRole("textbox", { name: /Task title/ });
    await title.fill("Triage the issue");
    await title.blur();
    await expect(startCard(page)).not.toContainText("Needs setup");
    await expect.poll(() => server.saves.at(-1)?.[0]?.inputs).toEqual({
      repositoryId: WEB.id,
      brief: {
        title: "Triage the issue",
        description: "",
        taskType: "feature",
      },
    });
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "Publish and use also switches on 1 trigger.",
    );
    await still(page, "starts-publish");
  });

  test("what is typed in a start is saved without leaving the box", async ({ page }) => {
    const server = await editor(page, { inputs: NEEDS });
    await openStart(page);
    await add(page).click();
    const title = page.getByRole("textbox", { name: /Task title/ });
    await title.pressSequentially("Triage the new issue", { delay: 60 });
    await expect.poll(
      () =>
        (server.saves.at(-1)?.[0]?.inputs as { brief?: { title: string } })
          ?.brief?.title,
      { timeout: 10_000 },
    ).toBe("Triage the new issue");
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("Triage the new issue");
    const budget = page.getByRole("textbox", { name: /Spend limit/ });
    await budget.fill("");
    await budget.pressSequentially("12.5", { delay: 60 });
    await expect(budget).toHaveValue("12.5");
    await expect.poll(() => server.saves.at(-1)?.[0]?.budgetUsd).toBe(12.5);
  });

  test("a hand-written schedule is shown as written, and removing it can be undone", async ({ page }) => {
    const written = {
      ...SCHEDULE,
      on: { ...SCHEDULE.on, cron: "*/15 2 * * *" },
      inputs: { repositoryId: API.id },
    };
    const server = await editor(page, { starts: [written] });
    await expect(startCard(page)).toContainText(
      "From a task · 1 trigger",
    );
    await openStart(page);
    await expect(field(page, "Repeats")).toHaveValue("custom");
    await expect(field(page, "Repeats").locator("option:checked"))
      .toHaveText("As written: */15 2 * * *");
    await expect(field(page, "Time", true)).toHaveCount(0);
    await expect(field(page, "Time zone")).toHaveValue("Europe/London");
    await page.getByRole("button", { name: "Remove trigger 1" })
      .click();
    await expect.poll(() => server.saves.at(-1)).toEqual([]);
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByText("Trigger 1 deleted")).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect.poll(() => server.saves.at(-1)).toEqual([written]);
  });

  test("a start is put on a schedule, with its next starts listed", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-27T10:30:00.000Z"));
    const server = await editor(page);
    await openStart(page);
    await add(page).click();
    await field(page, "When").selectOption({ label: "On a schedule" });
    await expect(field(page, "Repeats")).toHaveValue("weekdays");
    await expect(field(page, "Time", true)).toHaveValue("09:00");
    await expect(field(page, "Repository")).toHaveValue(API.id);
    await expect.poll(() => server.saves.at(-1)?.[0]).toMatchObject({
      inputs: { repositoryId: API.id },
      on: { kind: "schedule", cron: "0 9 * * 1-5" },
    });
    await field(page, "Repeats").selectOption("mon");
    await field(page, "Time", true).selectOption("07:30");
    await field(page, "Time zone").selectOption("Europe/London");
    await field(page, "Repository").selectOption(WEB.id);
    await expect.poll(() => server.saves.at(-1)?.[0]).toMatchObject({
      inputs: { repositoryId: WEB.id },
      on: { kind: "schedule", cron: "30 7 * * 1", timezone: "Europe/London" },
    });
    const next = page.getByTestId("start-next");
    await expect(next).toContainText("Mon, Nov 30 07:30");
    await expect(next).toContainText("Mon, Dec 28 07:30");
    await expect(page.getByText("If the clocks skip this time")).toBeVisible();
    await still(page, "starts-schedule");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "Publish and use also switches on 1 trigger.",
    );
    await expect(page.getByRole("alertdialog")).not.toContainText(
      "Triggers changed.",
    );
    await page.getByRole("button", { name: "Keep editing" }).click();
    await field(page, "When").selectOption("work_item.opened");
    await expect(field(page, "Repeats")).toHaveCount(0);
    await expect.poll(() => server.saves.at(-1)?.[0]?.on).toMatchObject({
      kind: "event",
      eventKind: "work_item.opened",
    });
  });

  test("a schedule written without a repository asks for one", async ({ page }) => {
    await editor(page, { starts: [SCHEDULE] });
    await expect(startCard(page)).toContainText("Needs setup");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByRole("alertdialog")
      .getByRole("button", { name: "Show me" }).click();
    await expect(field(page, "Repository")).toBeFocused();
    await expect(page.getByText("Choose the repository this start runs in."))
      .toBeVisible();
  });

  test("repositories that cannot be loaded say so, and Try again loads them", async ({ page }) => {
    const server = await editor(page, { repositoriesStatus: 500 });
    await openStart(page);
    await add(page).click();
    await expect(page.getByText("Repositories could not be loaded."))
      .toBeVisible();
    await expect(field(page, "Repository")).toBeDisabled();
    server.repositoriesStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(field(page, "Repository")).toBeEnabled();
  });
});

test.describe("workflow editor: a published workflow", () => {
  test("an edit opens a draft first and is saved into it with the starts", async ({ page }) => {
    await libraryFixture(page, {
      workflows: [WORKFLOW],
      versions: [{
        id: uuid(1001),
        workflowId: WORKFLOW.id,
        revision: 1,
        status: "published",
        steps: [{ id: "brief", uses: "task.brief" }],
      }],
    });
    const writes: string[] = [];
    const published = {
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      sourceYaml: "",
      normalizedSpec: { steps: [{ id: "brief", uses: "task.brief" }] },
      ...PERSON_ORIGIN,
      digest: "01".repeat(32),
      status: "published",
      createdBy: uuid(1),
      createdAt: "2026-02-02T10:00:00.000Z",
      updatedAt: "2026-02-02T10:00:00.000Z",
      version: 3,
      starts: [SCHEDULE],
    };
    let draft: Record<string, unknown> | null = null;
    let sentStarts: unknown;
    await page.route(
      (url) => url.pathname === `/v1/workflows/${WORKFLOW.id}/versions`,
      (route) => {
        if (route.request().method() === "GET") {
          return route.fulfill(json({
            items: draft === null ? [published] : [draft, published],
            nextCursor: null,
          }));
        }
        writes.push("create");
        draft = {
          ...published,
          id: uuid(1002),
          revision: 2,
          status: "draft",
          version: 1,
          starts: [],
        };
        return route.fulfill(json(draft, 201));
      },
    );
    await page.route(
      (url) =>
        /\/versions\/[^/]+$/.test(url.pathname) &&
        url.pathname.includes(WORKFLOW.id),
      (route) => {
        const id = new URL(route.request().url()).pathname.split("/").at(-1);
        writes.push(id === uuid(1002) ? "save draft" : "save published");
        if (id !== uuid(1002)) {
          return route.fulfill(
            json({
              type: "about:blank",
              title: "x",
              status: 409,
              code: "STATE_CONFLICT",
            }, 409),
          );
        }
        const body = route.request().postDataJSON() as {
          definition: Record<string, unknown>;
          starts?: unknown;
        };
        sentStarts = body.starts;
        draft = {
          ...draft,
          normalizedSpec: body.definition,
          starts: body.starts ?? [],
          version: 2,
        };
        return route.fulfill(json(draft));
      },
    );
    await page.goto(EDIT);
    await page.getByRole("button", { name: /Add a step after/ }).last().click();
    await page.getByTestId("step-picker")
      .locator("[data-pick-step='review.independent']").click();
    await expect.poll(() => writes).toEqual(["create", "save draft"]);
    expect(sentStarts).toEqual([SCHEDULE]);
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(page.locator("[data-card]")).toHaveCount(3);
  });

  test("a spend limit that cannot be saved as typed blocks publishing", async ({ page }) => {
    const server = await editor(page);
    await openStart(page);
    await add(page).click();
    const limit = page.getByRole("textbox", { name: /Spend limit/ });
    for (const typed of ["$25", "5,00", "-1", "abc", "20000"]) {
      await limit.fill(typed);
      await expect(limit).toHaveValue(typed);
      await expect(limit).toHaveAttribute("aria-invalid", "true");
      await expect(page.getByText("Write an amount from 0 to 10000"))
        .toBeVisible();
      await expect(startCard(page)).toContainText("Needs setup");
    }
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "Trigger: fix the spend limit.",
    );
    await expect(dialog).toContainText("How it starts");
    await expect(dialog).not.toContainText("Started by hand");
    await expect(dialog.getByRole("button", { name: "Publish and use" }))
      .toHaveCount(0);
    await still(page, "starts-budget-blocked");
    await dialog.getByRole("button", { name: "Show me" }).click();
    await expect(limit).toBeFocused();
    await limit.fill("2.50");
    await expect(page.getByText("Write an amount from 0 to 10000"))
      .toHaveCount(0);
    await expect.poll(() => server.saves.at(-1)?.[0]?.budgetUsd).toBe(2.5);
    expect(JSON.stringify(server.saves)).not.toContain("budgetTyped");
  });

  test("Show me puts the cursor in the field each problem names", async ({ page }) => {
    await editor(page, {
      inputs: {
        ...NEEDS,
        goal: { type: "string", required: true },
        retries: { type: "number", required: true },
      },
    });
    await openStart(page);
    await add(page).click();
    const show = async (sentence: string) => {
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await page.getByRole("alertdialog")
        .locator("[data-problem-row]", { hasText: sentence })
        .getByRole("button", { name: "Show me" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
    };
    await show("write a value for Goal");
    await expect(page.getByRole("textbox", { name: /^Goal/ })).toBeFocused();
    await show("write a task title");
    await expect(page.getByRole("textbox", { name: /Task title/ }))
      .toBeFocused();
    await show("Retries cannot be filled in here");
    await expect(page.locator(":focus")).toContainText(
      "This workflow asks for Retries",
    );
    await show("choose a repository");
    await expect(field(page, "Repository")).toBeFocused();
  });

  for (const inUse of ["none", "listed"] as const) {
    test(`a version published but not used can be put in use, in use before: ${inUse}`, async ({ page }) => {
      const server = await editor(page, { inUse });
      await openStart(page);
      await add(page).click();
      await expect.poll(() => server.saves.length).toBeGreaterThan(0);
      const publish = page.getByRole("button", {
        name: "Publish",
        exact: true,
      });
      const dialog = page.getByRole("alertdialog");
      await publish.click();
      await dialog.getByRole("button", { name: "Publish only" }).click();
      await expect(dialog).toHaveCount(0);
      await publish.click();
      await expect(dialog).toContainText("Use version 2");
      await expect(dialog).toContainText(
        "Using it also switches on 1 trigger.",
      );
      await expect(dialog.getByRole("button", { name: "Publish only" }))
        .toHaveCount(0);
      await still(page, "starts-use-published");
      await dialog.getByRole("button", { name: "Use this version" }).click();
      await expect(dialog).toHaveCount(0);
      expect(server.activations.map((one) => one.body.versionId)).toEqual([
        uuid(1002),
      ]);
      expect(server.publishes).toBe(1);
    });
  }

  for (const earlier of ["5", ""]) {
    test(`a limit typed past what can be saved leaves the earlier limit saved: "${earlier}"`, async ({ page }) => {
      const server = await editor(page);
      await openStart(page);
      await add(page).click();
      const limit = page.getByRole("textbox", { name: /Spend limit/ });
      const saved = () => String(server.saves.at(-1)?.[0]?.budgetUsd ?? "");
      await expect.poll(saved).toBe("5");
      for (const typed of ["20000", "1e3"]) {
        await limit.fill(earlier);
        await limit.blur();
        await expect.poll(saved).toBe(earlier);
        await limit.focus();
        await limit.press("ControlOrMeta+a");
        await limit.pressSequentially(typed, { delay: 800 });
        await expect(limit).toHaveAttribute("aria-invalid", "true");
        await expect.poll(saved).toBe(earlier);
      }
    });
  }

  test("after Publish only, the next edit is offered as the next version", async ({ page }) => {
    const server = await editor(page, { inUse: "none" });
    await openStart(page);
    await add(page).click();
    await expect.poll(() => server.saves.length).toBeGreaterThan(0);
    const publish = page.getByRole("button", { name: "Publish", exact: true });
    const dialog = page.getByRole("alertdialog");
    await publish.click();
    await expect(dialog).toContainText("Publish version 2");
    await dialog.getByRole("button", { name: "Publish only" }).click();
    await expect(dialog).toHaveCount(0);
    const before = server.saves.length;
    await field(page, "When").selectOption("work_item.labeled");
    await expect.poll(() => server.saves.length).toBeGreaterThan(before);
    await publish.click();
    await expect(dialog).toContainText("Publish version 3");
  });

  test("the workflow page says a version with a start also starts by itself", async ({ page }) => {
    await editor(page, { starts: [SCHEDULE], inUse: "none" });
    await page.goto(`/library/workflows/${WORKFLOW.id}`);
    await expect(startCard(page)).toContainText("How it starts");
    await expect(startCard(page)).toContainText("1 trigger");
    await expect(page.getByText("Started by hand")).toHaveCount(0);
    await still(page, "starts-workflow-page");
  });

  test("with several triggers a problem names the trigger by number", async ({ page }) => {
    await editor(page, {
      starts: [
        { ...SCHEDULE, id: "nightly-1", inputs: { repositoryId: API.id } },
        { ...SCHEDULE, id: "nightly-2" },
      ],
    });
    await openStart(page);
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Trigger 2: choose a repository.");
    await expect(dialog).not.toContainText("Trigger 1:");
  });
});

const THREE_STARTS = [1, 2, 3].map((number) => ({
  ...SCHEDULE,
  id: `nightly-${number}`,
  inputs: { repositoryId: API.id },
}));
const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];
const PANEL =
  "[data-ui-component='sidePanel'], [data-ui-component='sheet'][open]";

async function openPanel(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await editor(page, { starts: THREE_STARTS });
  await openStart(page);
  const bar = page.getByTestId("editor-step-bar");
  if (await bar.isVisible()) await bar.click();
  const panel = page.locator(PANEL);
  await expect(panel).toBeVisible();
  return panel;
}

test.describe("workflow editor: the start panel is reachable", () => {
  for (const size of SIZES) {
    test(`the panel scrolls to its last control, keeps its header clear of the top bar and covers nothing at ${size.width}x${size.height}`, async ({ page }) => {
      const panel = await openPanel(page, size);
      const last = panel.getByRole("button", {
        name: "Remove trigger 3",
      });
      const box = await panel.boundingBox();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + 120);
      await expect.poll(async () => {
        if (await last.isVisible() && await last.evaluate(inView)) return true;
        await page.mouse.wheel(0, 1200);
        return false;
      }).toBe(true);
      await expect(last).toBeInViewport({ ratio: 1 });
      expect(await last.evaluate(topmost)).toBe(true);
      if (size.width < 1280) return;
      await page.evaluate(() =>
        globalThis.scrollTo(0, document.documentElement.scrollHeight)
      );
      const heading = panel.locator("[data-panel-title]");
      await expect(heading).toBeInViewport({ ratio: 1 });
      expect(await heading.evaluate(topmost)).toBe(true);
      const hide = panel.getByRole("button", { name: "Hide panel" });
      await expect(hide).toBeInViewport({ ratio: 1 });
      expect(await hide.evaluate(topmost)).toBe(true);
    });
  }

  test("the wheel moves the panel first and the page after it", async ({ page }) => {
    const panel = await openPanel(page, { width: 1280, height: 720 });
    const body = panel.locator(".ui-side-panel__body");
    const box = await panel.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 120);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => body.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await page.evaluate(() => globalThis.scrollY)).toBe(0);
    await expect.poll(async () => {
      await page.mouse.wheel(0, 400);
      return page.evaluate(() => globalThis.scrollY);
    }).toBeGreaterThan(0);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("Remove is a full-size touch target", async ({ page }) => {
      const panel = await openPanel(page, { width: 390, height: 844 });
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      const remove = panel.getByRole("button", {
        name: "Remove trigger 1",
      });
      await remove.scrollIntoViewIfNeeded();
      const box = await remove.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    });
  });
});

function inView(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= innerHeight;
}

function topmost(element: Element): boolean {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
  );
  return hit !== null && element.contains(hit);
}

test.describe("workflow editor: form and webhook starts", () => {
  test("a form start takes typed fields and shows its link until it goes live", async ({ page }) => {
    const server = await editor(page);
    const keys: string[] = [];
    await page.route(
      (url) => url.pathname.startsWith(`/v1/workflows/${WORKFLOW.id}/starts/`),
      (route) => {
        keys.push(new URL(route.request().url()).searchParams.get("key") ?? "");
        return route.fulfill(json({
          webhookUrl: "http://localhost/v1/workflow-hooks/a/b/c",
          formUrl: "http://localhost/forms/a/b/c",
          signingSecret: "bkwhsec_example",
          live: false,
        }));
      },
    );
    await openStart(page);
    await add(page).click();
    await field(page, "When").selectOption("@form");
    await expect(page.getByTestId("start-fields-editor")).toBeVisible();
    await expect(page.getByText("Runs when someone fills in this form."))
      .toBeVisible();
    await expect(rows(page).first()).toContainText("Trigger");
    await expect(rows(page).first()).not.toContainText("Trigger 1 of");
    await expect(page.getByRole("textbox", { name: "Signing secret" }))
      .toHaveCount(0);
    await expect(page.getByTestId("start-address-state")).toHaveAttribute(
      "data-live",
      "false",
    );
    await expect(page.getByRole("textbox", { name: "Form link" }))
      .toHaveValue("http://localhost/forms/a/b/c");
    await expect.poll(() => {
      const saved = server.saves.at(-1)?.[0] as
        | { on?: { kind?: string; fields?: unknown[] } }
        | undefined;
      return saved?.on?.kind === "form" ? saved.on.fields?.length : 0;
    }).toBe(1);
    await expect(startCard(page)).toContainText("Contact us form is filled in");
    expect(
      keys.length > 0 && keys.every((key) => /^[A-Za-z0-9_-]{24}$/.test(key)),
    )
      .toBe(true);
  });
});

const HOSTED = "/forms/" + WORKFLOW.id + "/intake/HostedToken0000000000000000";
const HOSTED_API = "**/v1/workflow-forms/**";

test.describe("hosted form", () => {
  test("a form that cannot load says so and offers another try", async ({ page }) => {
    await installWorkflowEditor(page);
    await page.route(HOSTED_API, (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({ title: "Unavailable", status: 503 }),
      }));
    await page.goto(HOSTED);
    const error = page.getByTestId("hosted-form-error");
    await expect(error).toContainText("This form couldn't load");
    await expect(error).toContainText(
      "Try again in a moment. If it keeps happening, ask whoever sent you the link.",
    );
    await expect(page.getByRole("button", { name: "Try again" }))
      .toBeVisible();
    await still(page, "hosted-form-error");
  });

  test("a required yes or no question is marked and says what is wrong", async ({ page }) => {
    await installWorkflowEditor(page);
    await page.route(
      HOSTED_API,
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              title: "Book a demo",
              fields: [{
                name: "agree",
                label: "May we email you?",
                type: "yesNo",
                required: true,
              }],
            }),
          })
          : route.fulfill({
            status: 422,
            contentType: "application/problem+json",
            body: JSON.stringify({
              title: "Invalid",
              status: 422,
              issues: [{ path: ["values", "agree"], message: "Required" }],
            }),
          }),
    );
    await page.goto(HOSTED);
    const question = page.locator("[data-slot='form-field']");
    await expect(question).toContainText("May we email you?");
    await expect(question.locator("label > span[aria-hidden='true']"))
      .toHaveText("*");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(question).toContainText("Fill this in with a valid value.");
    await expect(page.getByRole("checkbox", { name: "May we email you?" }))
      .toHaveAttribute("aria-invalid", "true");
    await still(page, "hosted-form-yes-no-required");
  });
});
