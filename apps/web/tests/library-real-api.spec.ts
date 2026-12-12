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
  process.env.BAKERY_REAL_API_LIBRARY === "1";

type Probe = {
  status: number;
  code: string | null;
  body: {
    items?: { id: string; name: string; activeVersionId?: string | null }[];
  } | null;
};

test.describe("the Library against the real API", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 and BAKERY_REAL_API_LIBRARY=1 with a test database for the child API",
  );

  let child: ChildProcess | undefined;
  let server: ChildServer;
  let copyAddress = "";

  test.beforeAll(async () => {
    test.setTimeout(laneBudgetMs(180_000));
    ({ child, server } = await startChild<ChildServer>(
      "tests/helpers/library-server.child.ts",
    ));
  });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
  test.afterAll(async () => {
    await stopChild(child);
  });
  test.beforeEach(() => {
    test.setTimeout(laneBudgetMs(120_000));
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
  const workflowsAs = async (who: "admin" | "developer") => {
    const probe = await control<Probe>(
      server,
      `/probe?who=${who}&path=${encodeURIComponent("/v1/workflows")}`,
    );
    expect(probe.status, JSON.stringify(probe)).toBe(200);
    return probe.body?.items ?? [];
  };
  const toBePublished = async () => {
    const [kept] = await workflowsAs("admin");
    expect(kept?.activeVersionId, JSON.stringify(kept)).toBeTruthy();
  };

  test("an administrator reads a built-in workflow, makes a copy of it, and the server keeps the copy", async ({ page, baseURL }) => {
    expect(await workflowsAs("admin")).toEqual([]);
    await open(page, baseURL, "/library/built-in/fixed-coding-reviewed");
    const root = page.getByTestId("builtin-workflow-page");
    await expect(
      page.getByRole("heading", {
        name: "Coding with independent review",
        level: 1,
      }),
    ).toBeVisible();
    await expect(root).toContainText(
      "Built-in workflows cannot be changed. Make a copy to edit it.",
    );
    await shot(page, "library-real-built-in");

    await page.getByRole("button", { name: "Make a copy" }).click();
    const form = page.getByRole("dialog", { name: "Make a copy" });
    await expect(form.getByLabel("Name")).toHaveValue(
      "Coding with independent review (copy)",
    );
    await form.getByLabel("Name").fill("Our release flow");
    await form.getByRole("button", { name: "Make a copy" }).click();

    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    copyAddress = new URL(page.url()).pathname;
    await expect(
      page.getByRole("heading", { name: "Our release flow", level: 1 }),
    ).toBeVisible();
    await shot(page, "library-real-copy");

    const kept = await workflowsAs("admin");
    expect(kept.map((item) => item.name)).toEqual(["Our release flow"]);
    expect(copyAddress).toBe(`/library/workflows/${kept[0]!.id}`);
  });

  test("publishing the draft puts the copy in use, and the server says which version", async ({ page, baseURL }) => {
    const [before] = await workflowsAs("admin");
    expect(before?.activeVersionId ?? null).toBeNull();
    await open(page, baseURL, `${copyAddress}/edit`);
    await page.getByRole("button", { name: "Publish" }).click();
    const dialog = page.getByRole("alertdialog", { name: /Publish version/ });
    await expect(dialog).toBeVisible();
    await shot(page, "library-real-publish", [], { windowOnly: true });
    await dialog.getByRole("button", { name: "Publish and use" }).click();
    await expect(dialog).toHaveCount(0);
    await toBePublished();

    await page.goto(copyAddress);
    await expect(
      page.getByRole("heading", { name: "Our release flow", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("No version in use")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit", exact: true }))
      .toHaveCount(1);
    await shot(page, "library-real-in-use");
  });

  test("the copy is listed with the organization's workflows after a reload", async ({ page, baseURL }) => {
    await open(page, baseURL, "/library");
    await expect(
      page.getByTestId("library-organization").getByRole("link", {
        name: "Open Our release flow",
      }),
    ).toBeVisible();
    await expect(page.getByText("No version in use")).toHaveCount(0);
    await shot(page, "library-real-list");
  });

  test("a member reads the Library and the copy, and is offered nothing to change", async ({ page, baseURL }) => {
    expect((await workflowsAs("developer")).map((item) => item.name)).toEqual([
      "Our release flow",
    ]);
    await open(page, baseURL, "/library", server.developerCookie);
    const builtIn = page.getByTestId("library-built-in");
    await expect(builtIn.getByRole("link", { name: "Fixed coding" }))
      .toBeVisible();
    await expect(builtIn.getByRole("button", { name: /Make a copy/ }))
      .toHaveCount(0);
    await page.goto(copyAddress);
    await expect(
      page.getByRole("heading", { name: "Our release flow", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit", exact: true }))
      .toHaveCount(0);
    await shot(page, "library-real-member");
  });
  test("a member opening the editor is offered no Publish, and the server still has one workflow", async ({ page, baseURL }) => {
    await open(page, baseURL, `${copyAddress}/edit`, server.developerCookie);
    await expect(page.locator("[data-card='start']")).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
    expect(await workflowsAs("developer")).toHaveLength(1);
  });

  test("a second copy under the same name is a separate workflow with its own address", async ({ page, baseURL }) => {
    await open(page, baseURL, "/library/built-in/fixed-coding");
    await page.getByRole("button", { name: "Make a copy" }).click();
    const form = page.getByRole("dialog", { name: "Make a copy" });
    await form.getByLabel("Name").fill("Our release flow");
    await form.getByRole("button", { name: "Make a copy" }).click();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    expect(new URL(page.url()).pathname).not.toBe(copyAddress);

    const kept = await workflowsAs("admin");
    expect(kept.map((item) => item.name)).toEqual([
      "Our release flow",
      "Our release flow",
    ]);
    expect(new Set(kept.map((item) => item.id)).size).toBe(2);

    await page.goto("/library");
    await expect(
      page.getByTestId("library-organization").getByRole("link", {
        name: "Open Our release flow",
      }),
    ).toHaveCount(2);
    await shot(page, "library-real-two-copies");
  });

  test("New workflow starts blank, the real server accepts it, and the editor opens on the new draft", async ({ page, baseURL }) => {
    const before = await workflowsAs("admin");
    await open(page, baseURL, "/library");
    await page.getByRole("button", { name: "New workflow" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New workflow" });
    await expect(dialog.getByRole("radio").first()).toBeChecked();
    await expect(dialog.getByRole("radio")).toHaveCount(9);
    await dialog.getByRole("textbox", { name: "Name" }).fill("Release notes");
    await shot(page, "new-workflow-real-dialog", [], { windowOnly: true });
    await dialog.getByRole("button", { name: "Create blank workflow" }).click();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole("heading", { name: "Release notes", level: 1 }),
    ).toBeVisible();
    const after = await workflowsAs("admin");
    expect(after).toHaveLength(before.length + 1);
    expect(after.map((item) => item.name)).toContain("Release notes");
    await shot(page, "new-workflow-real-created", [], { windowOnly: true });
  });

  test("New workflow from a template card creates that template as a draft on the real server", async ({ page, baseURL }) => {
    const before = await workflowsAs("admin");
    await open(page, baseURL, "/library");
    await page.getByRole("button", { name: "New workflow" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New workflow" });
    await dialog.getByRole("radio", { name: "Fixed coding" }).click();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Our coding flow");
    await dialog.getByRole("button", { name: "Create from template" }).click();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole("heading", { name: "Our coding flow", level: 1 }),
    ).toBeVisible();
    const after = await workflowsAs("admin");
    expect(after).toHaveLength(before.length + 1);
  });
});
