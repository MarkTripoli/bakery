import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  AGENT_NO_PERSON_VERSIONS,
  type Entry,
  filesFixture,
  TREE,
} from "./helpers/files-fixture.ts";
import { uuid } from "./helpers/issues-fixture.ts";
import { expectBackSkipsDeadEnd } from "./helpers/dead-end.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

test.use({ timezoneId: "UTC", locale: "en-US" });

const counted = (tree: Entry[]): Entry[] =>
  tree.map((entry) =>
    entry.kind === "folder"
      ? {
        ...entry,
        totalBytes: entry.totalBytes ?? 2_400_000,
        fileCount: entry.fileCount ?? 3,
      }
      : entry
  );

/**
 * The panel is one long-lived component on desktop: choosing another file swaps
 * its contents without remounting it. On a phone the file is a page of its own,
 * so there is no shared state to keep and nothing to prove.
 */
test.describe("desktop: a refusal belongs to one file", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a refusal stays on the file it was found on", async ({ page }) => {
    const damaged = {
      ...TREE.find((entry) => entry.id === 41)!,
      id: 84,
      name: "damaged.webm",
      path: "/projects/web-app/damaged.webm",
    };
    const healthy = {
      ...TREE.find((entry) => entry.id === 43)!,
      id: 85,
      parent: 20,
      name: "diagram.png",
      path: "/projects/web-app/diagram.png",
    };
    const tree = [...TREE, damaged, healthy];
    await filesFixture(page, { tree, mismatchId: 84 });
    await page.goto(`/files/projects/web-app?file=${uuid(84)}`);
    const details = page.getByTestId("file-details");
    await expect(details.getByRole("button", { name: "Download" }))
      .toBeVisible();
    await details.getByRole("button", { name: "Download" }).click();
    await expect(details.getByText(/does not match its record/i))
      .toBeVisible();
    await expect(details.getByRole("button", { name: "Download" }))
      .toHaveCount(0);

    await details.getByRole("button", { name: "Next file" }).click();
    await expect(details.getByText(/does not match its record/i))
      .toHaveCount(0);
    await expect(details.getByRole("button", { name: "Download" }))
      .toBeVisible();
    await expect(details.getByRole("region", { name: "Preview" }))
      .toBeVisible();
    await page.mouse.move(700, 700);
    await still(page, "files-refusal-does-not-follow-the-next-file");
  });
});

test.describe("phone: long file names", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a long name stops at two lines and the details sit under it", async ({ page }) => {
    const spaced = "quarterly " + "delivery review notes ".repeat(10) +
      "final.md";
    const unbroken = "x".repeat(240) + ".md";
    const base = TREE.find((entry) => entry.id === 41)!;
    const tree = [
      ...TREE,
      { ...base, id: 90, name: spaced, path: `/projects/web-app/${spaced}` },
      {
        ...base,
        id: 91,
        name: unbroken,
        path: `/projects/web-app/${unbroken}`,
      },
    ];
    await filesFixture(page, { tree });
    await page.goto("/files/projects/web-app");
    for (const name of [spaced, unbroken]) {
      const row = page.getByRole("listitem").filter({
        has: page.getByRole("link", { name, exact: true }),
      });
      await expect(row).toHaveCount(1);
      const link = row.getByRole("link", { name, exact: true });
      const details = row.locator("[data-slot=row-details]");
      await expect(details).toBeVisible();
      const linkBox = (await link.boundingBox())!;
      const detailsBox = (await details.boundingBox())!;
      const lineHeight = await link.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).lineHeight)
      );
      expect(linkBox.height).toBeLessThanOrEqual(lineHeight * 2 + 1);
      expect(detailsBox.y).toBeGreaterThanOrEqual(
        linkBox.y + linkBox.height - 1,
      );
    }
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - globalThis.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.mouse.move(380, 800);
    await still(page, "files-long-names-phone");
  });
});

/** The files browser (#445): folders, a file's details, its versions and uses. */
for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: files`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    /** The filters: beside the search on desktop, in one bottom sheet on a phone. */
    const withFilters = async (
      page: Page,
      use: (filters: Page | Locator) => Promise<unknown>,
    ) => {
      if (viewport.name !== "phone") {
        await use(page);
        return;
      }
      await page.getByRole("button", { name: /^Filters/ }).click();
      const sheet = page.getByRole("dialog", { name: "Filters" });
      await expect(sheet).toBeVisible();
      await use(sheet);
      await sheet.getByRole("button", { name: "Show results" }).click();
      await expect(sheet).toBeHidden();
    };

    test("the top of the tree lists the folders with what each holds", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files");
      await expect(page.getByRole("heading", { name: "Files", level: 1 }))
        .toBeVisible();
      const files = page.getByTestId("files-page");
      await expect(files.getByRole("link", { name: /^Projects/ }))
        .toBeVisible();
      await expect(files.getByRole("link", { name: /^Shared/ }))
        .toBeVisible();
      await expect(files.getByRole("link", { name: /^Library/ }))
        .toBeVisible();
      await expect(files.getByRole("link", { name: /^Your files/ }))
        .toBeVisible();
      await expect(page.getByText(
        "Each project's documents, run outputs, workspaces and reference files.",
      )).toBeVisible();
      await expect(page.getByText(
        "Your own uploads and scratch files. Only you can see them.",
      )).toBeVisible();
      if (viewport.name === "desktop") {
        // The rail lists Files, and marks it as the page the person is on.
        await expect(
          page.locator('[data-slot="nav-rail"] a[aria-current="page"]'),
        ).toHaveText("Files");
      }
      await page.mouse.move(700, 700);
      await still(page, "files-top");
    });

    test("a root folder card says how many files it holds and how big they are, and Trash and System sit under Other", async ({ page }) => {
      await filesFixture(page, {
        tree: counted([
          ...TREE.map((entry) =>
            entry.id === 10
              ? { ...entry, totalBytes: 8_500_000, fileCount: 12 }
              : entry
          ),
          {
            id: 90,
            parent: null,
            path: "/trash",
            name: "trash",
            kind: "folder",
            policy: "working",
          },
          {
            id: 91,
            parent: null,
            path: "/system",
            name: "system",
            kind: "folder",
            policy: "working",
          },
        ]),
      });
      await page.goto("/files");
      const files = page.getByTestId("files-page");
      await expect(files.getByRole("link", { name: /^Projects/ }))
        .toContainText("12 files · 8.1 MB");
      await expect(files.getByRole("heading", { name: "Folders" }))
        .toBeVisible();
      const other = files.getByRole("list", { name: "Other" });
      await expect(other.getByRole("link", { name: /^Trash/ })).toBeVisible();
      await expect(other.getByRole("link", { name: /^System/ })).toBeVisible();
      await expect(
        files.getByRole("list", { name: "Folders" }).getByRole("link", {
          name: /^Trash/,
        }),
      ).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-root-cards");
      await files.getByRole("link", { name: /^Projects/ }).click();
      await expect(page).toHaveURL(/\/files\/projects$/);
    });

    test("inside a folder the root folders stay on top with the current one marked, except on a phone", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      const cards = page.getByRole("list", { name: "Folders" });
      const shared = cards.getByRole("link", { name: /^Shared/ });
      if (viewport.name === "phone") {
        await expect(shared).toHaveCount(0);
        return;
      }
      await expect(shared).toBeVisible();
      await expect(cards.getByRole("link", { name: /^Projects/ }))
        .toHaveAttribute("aria-current", "true");
      await expect(shared).not.toHaveAttribute("aria-current", "true");
    });

    test("a file page ends the breadcrumb with the file name and its folder links back", async ({ page }) => {
      test.skip(viewport.name === "phone", "a phone has a link back instead");
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const trail = page.getByRole("navigation", { name: "Folder path" });
      await expect(trail.locator('[aria-current="page"]')).toHaveText(
        "plan.md",
      );
      await trail.getByRole("link", { name: "web-app" }).click();
      await expect(page).toHaveURL(/\/files\/projects\/web-app$/);
      await expect(page.getByTestId("file-details")).toHaveCount(0);
    });

    test("inside your personal folder every file shows its own name, and only the top reads Your files", async ({ page }) => {
      const mine = ["notes.md", "budget.csv", "trip.pdf"].map((
        name,
        index,
      ) => ({
        id: 70 + index,
        parent: 12,
        path: `/users/me/${name}`,
        name,
        kind: "file" as const,
        policy: "personal" as const,
        sizeBytes: 100,
      }));
      await filesFixture(page, { tree: [...TREE, ...mine] });
      await page.goto("/files/users/me");
      const files = page.getByTestId("files-page");
      for (const entry of mine) {
        await expect(
          files.locator(`[data-entry-id="${uuid(entry.id)}"]`),
        ).toContainText(entry.name);
      }
      await expect(
        files.locator(`[data-entry-id="${uuid(70)}"]`).getByText(
          "Your files",
        ),
      ).toHaveCount(0);
    });

    test("a search over 200 characters says so under the box and sends nothing", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.clock.install();
      await page.goto("/files/projects/web-app");
      const box = page.getByRole("searchbox", { name: "Search files by name" });
      await box.fill("a".repeat(201));
      await expect(
        page.getByText("Use 200 characters or fewer. This search has 201."),
      ).toBeVisible();
      await expect(box).toHaveAttribute("aria-invalid", "true");
      await page.clock.runFor(700);
      await expect(page.getByText("The search did not run.")).toHaveCount(0);
      expect(seen.searches.filter((search) => search.includes("aaaa")))
        .toHaveLength(0);
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      await box.fill("a".repeat(200));
      await expect(page.getByText(/Use 200 characters or fewer/)).toHaveCount(
        0,
      );
      await expect(box).not.toHaveAttribute("aria-invalid", "true");
    });

    test("an address that carries over 200 characters of search shows the same error, not a failed search", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto(`/files/projects/web-app?q=${"b".repeat(230)}`);
      await expect(
        page.getByText("Use 200 characters or fewer. This search has 230."),
      ).toBeVisible();
      await expect(page.getByText("The search did not run.")).toHaveCount(0);
      expect(seen.searches.filter((search) => search.includes("bbbb")))
        .toHaveLength(0);
    });

    test("a folder lists its folders first, then its files, with kind, size and date", async ({ page }) => {
      await filesFixture(page, { tree: counted(TREE) });
      await page.goto("/files/projects/web-app");
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      await expect(page.locator(`[data-entry-id="${uuid(30)}"]`))
        .toContainText("3 files");
      const plan = page.locator(`[data-entry-id="${uuid(40)}"]`);
      await expect(plan).toContainText("Plan");
      await expect(plan).toContainText("4.1 KB");
      const noKind = page.locator(`[data-entry-id="${uuid(41)}"]`);
      await expect(noKind).toContainText("3.2 MB");
      await expect(noKind).toContainText("Video");
      await expect(noKind.getByText("—")).toHaveCount(0);
      if (viewport.name === "phone") {
        // A phone has a link back to the parent, not the whole trail.
        await expect(
          page.getByRole("link", { name: "Projects", exact: true }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole("navigation", { name: "Folder path" }),
        ).toContainText("web-app");
      }
      await page.mouse.move(700, 700);
      await still(page, "files-folder");
    });

    test("a folder shows its size and file count, and Counting… until its total is known", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await expect(page.locator(`[data-entry-id="${uuid(30)}"]`)).toContainText(
        "Counting…",
      );
      await filesFixture(page, {
        tree: TREE.map((entry) =>
          entry.id === 30
            ? { ...entry, totalBytes: 1_288_490_189, fileCount: 34 }
            : entry
        ),
      });
      await page.goto("/files/projects/web-app");
      const docs = page.locator(`[data-entry-id="${uuid(30)}"]`);
      await expect(docs).toContainText("34 files");
      await expect(docs).toContainText("1.2 GB");
      await expect(docs).not.toContainText("Counting");
      await page.mouse.move(700, 700);
      await still(page, "files-folder-totals");
    });

    test("the list sorts by Size, Changed or Name, keeps folders first, and the sort lives in the address", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      if (viewport.name === "phone") {
        await page.getByRole("button", { name: /^Sort by/ }).click();
        await page.getByText("Size, largest first", { exact: true }).click();
      } else {
        await page.getByRole("columnheader", { name: /^Size/ })
          .getByRole("button").click();
        await expect(page.getByRole("columnheader", { name: /^Size/ }))
          .toHaveAttribute("aria-sort", "descending");
      }
      await expect(page).toHaveURL(/sort=size&dir=desc/);
      await expect.poll(() => seen.orders).toContain("size:desc");
      const names = await page.locator("[data-entry-id]").evaluateAll((rows) =>
        rows.map((row) => row.querySelector("[data-name]")?.textContent ?? "")
      );
      expect(names[0]).toBe("docs");
      expect(names.indexOf("demo.webm")).toBeLessThan(names.indexOf("plan.md"));
      await page.mouse.move(700, 700);
      await still(page, "files-sorted");
      await page.reload();
      await expect.poll(() => seen.orders.at(-1)).toBe("size:desc");
    });

    test("the arrow keys move between rows and Backspace goes up one folder", async ({ page }) => {
      test.skip(viewport.name === "phone", "a phone has no keyboard rows");
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      const first = page.locator("[data-entry-id] [data-name]").first();
      await first.focus();
      await page.keyboard.press("ArrowDown");
      await expect(page.locator("[data-entry-id] [data-name]").nth(1))
        .toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(first).toBeFocused();
      await page.keyboard.press("Backspace");
      await expect(page).toHaveURL(/\/files\/projects$/);
    });

    test("opening a folder from the top goes down the breadcrumb", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files");
      const files = page.getByTestId("files-page");
      await files.getByRole("link", { name: "projects" }).click();
      await expect(page).toHaveURL(/\/files\/projects$/);
      await files.getByRole("link", { name: "web-app" }).last().click();
      await expect(page).toHaveURL(/\/files\/projects\/web-app$/);
      await expect(page.getByRole("link", { name: "plan.md" })).toBeVisible();
    });

    test("a path that is not a folder says it was not found, and Go to Files goes back", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/nowhere");
      await expect(page.getByText("This folder was not found")).toBeVisible();
      await still(page, "files-folder-missing");
      await page.getByRole("button", { name: "Go to Files" }).click();
      await expect(page).toHaveURL(/\/files$/);
      await expectBackSkipsDeadEnd(page, /\/files\/projects\/nowhere/);
    });

    test("a folder shows skeleton rows while it loads", async ({ page }) => {
      await filesFixture(page);
      await page.route(
        (url) => /^\/v1\/storage\/folders\/[^/]+\/entries$/.test(url.pathname),
        () => undefined,
      );
      await page.goto("/files/projects/web-app");
      await expect(
        page.locator('[data-slot="loading-rows"]').locator(":scope > div"),
      ).toHaveCount(3);
      await expect(page.getByText("This folder is empty")).toHaveCount(0);
      if (viewport.name === "phone") {
        await expect(page.getByRole("link", { name: "Projects", exact: true }))
          .toBeVisible();
      }
      await still(page, "files-loading");
    });

    test("an empty folder says so", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app/docs");
      await expect(page.getByText("This folder is empty")).toBeVisible();
    });

    test("an empty Trash says deleted files appear there", async ({ page }) => {
      await filesFixture(page, {
        tree: [...TREE, {
          id: 90,
          parent: null,
          path: "/trash",
          name: "trash",
          kind: "folder",
          policy: "working",
        }],
      });
      await page.goto("/files/trash");
      await expect(page.getByText("Files you delete appear here."))
        .toBeVisible();
      await expect(page.getByText(/saved here/)).toHaveCount(0);
      await still(page, "files-trash-empty");
    });

    test("on a phone Your files links back to Files", async ({ page }) => {
      test.skip(viewport.name !== "phone");
      await filesFixture(page);
      await page.goto("/files/users/me");
      const back = page.getByRole("link", { name: "Files", exact: true });
      await expect(back).toBeVisible();
      await expect(page.getByRole("link", { name: "users" })).toHaveCount(0);
      await still(page, "files-your-files-phone");
      await back.click();
      await expect(page).toHaveURL(/\/files$/);
    });

    test("a folder that fails to load offers Try again", async ({ page }) => {
      await filesFixture(page, { entriesFail: true });
      await page.goto("/files/projects/web-app");
      await expect(page.getByText("Can't load this folder")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      if (viewport.name === "phone") {
        await expect(page.getByRole("link", { name: "Projects", exact: true }))
          .toBeVisible();
      }
      await still(page, "files-failed");
    });

    test("Load more adds the next page of a long folder", async ({ page }) => {
      await filesFixture(page, { pageSize: 2 });
      await page.goto("/files/projects/web-app");
      await expect(page.getByRole("link", { name: "demo.webm" })).toHaveCount(
        0,
      );
      await page.getByRole("button", { name: "Load more" }).click();
      await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
    });

    test("a link to a file past the first page opens its details", async ({ page }) => {
      await filesFixture(page, { pageSize: 2 });
      // plan.md is the fourth entry, so it is on the second page of two.
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByTestId("file-details")).toContainText(
        "Projects / web-app / plan.md",
      );
    });

    test("a link to a file that is not in the folder says so", async ({ page }) => {
      await filesFixture(page, { pageSize: 2 });
      await page.goto(`/files/projects/web-app?file=${uuid(99)}`);
      await expect(page.getByText(/That file is not in this folder/))
        .toBeVisible();
      await expect(page.getByTestId("file-details")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-file-missing");
    });

    test("a folder is found however long the list it sits in", async ({ page }) => {
      await filesFixture(page, { pageSize: 1 });
      await page.goto("/files/projects/web-app/media");
      await expect(page.getByRole("link", { name: "broken.md" }))
        .toBeVisible();
      await expect(page.getByText(/This folder was not found|not found/i))
        .toHaveCount(0);
    });

    test("a folder is found past twenty pages of its parent's list", async ({ page }) => {
      // Twenty-five folders sort ahead of web-app, one entry per page: the walk
      // must read more than twenty pages of /projects to reach it.
      const tree = [
        ...TREE,
        ...Array.from({ length: 25 }, (_, index) => ({
          id: 2000 + index,
          parent: 10,
          path: `/projects/a-${String(index).padStart(3, "0")}`,
          name: `a-${String(index).padStart(3, "0")}`,
          kind: "folder" as const,
        })),
      ];
      const { seen } = await filesFixture(page, { tree, pageSize: 1 });
      await page.goto("/files/projects/web-app/media");
      await expect(page.getByRole("link", { name: "broken.md" }))
        .toBeVisible();
      await expect(page.getByText("This folder was not found")).toHaveCount(0);
      expect(seen.entries.filter((id) => id === uuid(10)).length)
        .toBeGreaterThan(20);
    });

    test("losing the connection while a linked file is found keeps the list in view, with no scene over it", async ({ page, context }) => {
      const { seen } = await filesFixture(page, {
        pageSize: 2,
        holdAfterFirstPage: true,
      });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByText("Finding that file…")).toBeVisible();
      await expect.poll(() => seen.entries.length).toBeGreaterThan(1);
      await context.setOffline(true);
      await expect(page.getByTestId("offline-read")).toBeVisible();
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      await expect(
        page.locator('[data-ui-component="scene"], [data-slot="scene"]'),
      ).toHaveCount(0);
      await context.setOffline(false);
    });

    test("a file link whose next page fails shows the error, not a search that never ends", async ({ page }) => {
      await filesFixture(page, { pageSize: 2, failAfterFirstPage: true });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByText("Can't load this folder")).toBeVisible();
      await expect(page.getByText("Finding that file…")).toHaveCount(0);
    });

    test("selecting a file opens its details, then Versions and Used by", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await page.getByRole("link", { name: "plan.md" }).click();
      await expect(page).toHaveURL(new RegExp(`file=${uuid(40)}`));
      const panel = page.getByTestId("file-details");
      await expect(panel).toContainText("Projects / web-app / plan.md");
      await expect(panel).not.toContainText("/projects/web-app/plan.md");
      await expect(panel).toContainText("text/markdown");
      await expect(panel).toContainText(
        "plan, a step of Fix the login redirect",
      );
      await page.mouse.move(700, 700);
      await still(page, "files-details");
      await page.getByRole("tab", { name: "Versions" }).click();
      await expect(page).toHaveURL(/tab=versions/);
      await expect(panel).toContainText("Version 2");
      await expect(panel).toContainText("Current");
      await expect(panel).toContainText("Ana Reyes");
      await expect(panel).toContainText(
        "Every version of a record is kept until its retention ends.",
      );
      await page.getByRole("tab", { name: "Used by" }).click();
      await expect(panel).toContainText("Fix the login redirect");
      await expect(panel).toContainText("used version 2");
      expect(seen.uses).toBeGreaterThan(0);
      await page.getByRole("link", { name: "web-app", exact: true }).click();
      await expect(page).not.toHaveURL(/file=/);
      await expect(page.getByTestId("file-details")).toHaveCount(0);
    });

    test("Change this opens a new task on the version being shown (#446)", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await panel.getByRole("button", { name: "More actions" }).click();
      const change = page.getByRole("button", { name: "Change this" });
      await expect(change).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-change-this");
      await change.click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks/new\\?file=${uuid(40)}&version=${uuid(502)}`),
      );
    });

    for (const width of [1440, 1920]) {
      test(`the Changed date stays on one line in its column at ${width}px (#446)`, async ({ page }) => {
        test.skip(viewport.name === "phone", "a phone lists rows, not columns");
        await page.setViewportSize({ width, height: 900 });
        await filesFixture(page);
        await page.goto("/files/projects/web-app");
        const date = await page.getByRole("row").filter({ hasText: "plan.md" })
          .getByRole("cell").last().evaluate((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            const rects = [...range.getClientRects()];
            return {
              lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
              spills: cell.scrollWidth > cell.clientWidth,
            };
          });
        expect(date).toEqual({ lines: 1, spills: false });
      });

      test(`a video row keeps its name on one line at ${width}px (#446)`, async ({ page }) => {
        test.skip(viewport.name === "phone", "a phone lists rows, not columns");
        await page.setViewportSize({ width, height: 900 });
        await filesFixture(page, {
          tree: TREE.map((entry) =>
            entry.id === 41
              ? { ...entry, durationMs: 30_000, madeByStepKey: "render_cut" }
              : entry
          ),
        });
        await page.goto("/files/projects/web-app");
        const row = page.locator(`[data-entry-id="${uuid(41)}"]`);
        const link = row.locator('[data-name="true"]');
        await expect(link).toBeVisible();
        expect((await row.boundingBox())!.height).toBeLessThanOrEqual(64);
        expect(
          await link.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            ).size;
          }),
        ).toBe(1);
        expect(
          await page.getByRole("columnheader").evaluateAll((cells) =>
            cells.filter((cell) => cell.scrollWidth > cell.clientWidth).length
          ),
        ).toBe(0);
        await still(page, `files-video-row-panel-${width}`);
      });
    }

    test("Change this on an older version names that version, not the current one (#446)", async ({ page }) => {
      await filesFixture(page);
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=details&version=1`,
      );
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("button", { name: "Change this" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks/new\\?file=${uuid(40)}&version=${uuid(501)}`),
      );
    });

    test("a file that is not text offers no Change this (#446)", async ({ page }) => {
      await filesFixture(page, {
        versions: [{
          revision: 1,
          isCurrent: true,
          sizeBytes: 90,
          mediaType: "image/png",
        }],
      });
      await page.goto(`/files/projects/web-app/media?file=${uuid(43)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel.getByRole("button", { name: "Download" }))
        .toBeVisible();
      await expect(panel.getByRole("button", { name: "Change this" }))
        .toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-change-this-hidden");
    });

    test("a version a task made names that task, linked to it (#446)", async ({ page }) => {
      await filesFixture(page, {
        versions: [
          {
            revision: 2,
            isCurrent: true,
            sizeBytes: 4200,
            makerKind: "agent",
            agentName: "Reviewer",
            sourceTaskId: 700,
            sourceTaskTitle: "Tighten the summary",
          },
          { revision: 1, isCurrent: false, sizeBytes: 3900 },
        ],
      });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel.getByText("From task", { exact: false }))
        .toBeVisible();
      await expect(panel.getByRole("link", { name: /Tighten the summary/ }))
        .toHaveAttribute("href", `/tasks/${uuid(700)}`);
      await page.getByRole("tab", { name: "Versions" }).click();
      await expect(panel).toContainText("from task Tighten the summary");
      await page.mouse.move(700, 700);
      await still(page, "files-from-task");
    });

    test("the preview shows the current text, and an older version says it is not the current one", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByText("The current plan: fix the redirect"))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-preview");
      await page.getByRole("tab", { name: "Versions" }).click();
      await page.getByRole("button", { name: "Show version 1" }).click();
      await expect(page).toHaveURL(/version=1/);
      await expect(page.getByText("The first draft of the plan."))
        .toBeVisible();
      await expect(page.getByText(
        /You are looking at version 1 of 2, saved .* It is not the current version\./,
      )).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Download this version" }),
      ).toBeVisible();
      expect(seen.contents).toContain("1");
      await page.mouse.move(700, 700);
      await still(page, "files-older-version");
      await page.getByRole("button", { name: "Back to current" }).click();
      await expect(page).not.toHaveURL(/version=/);
      await expect(page.getByText("The current plan: fix the redirect"))
        .toBeVisible();
    });

    test("Details for an older version describe that version, and the current one describes the file", async ({ page }) => {
      await filesFixture(page, {
        versions: [
          { revision: 2, isCurrent: true, sizeBytes: 4200 },
          {
            revision: 1,
            isCurrent: false,
            sizeBytes: 14,
            mediaType: "text/plain",
            createdAt: "2026-02-03T10:00:00.000Z",
          },
        ],
      });
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=details&version=1`,
      );
      const details = page.getByTestId("file-details");
      const row = (title: string) =>
        details
          .locator("[data-slot=detail-item]")
          .filter({ has: page.getByText(title, { exact: true }) })
          .locator("dd")
          .first();
      await expect(row("Type")).toHaveText("text/plain");
      await expect(row("Size")).toHaveText("14 B");
      await expect(row("Changed")).toContainText("Feb 3, 2026");
      await page.goto(`/files/projects/web-app?file=${uuid(40)}&tab=details`);
      await expect(row("Type")).toHaveText("text/markdown");
      await expect(row("Size")).toHaveText("4.1 KB");
      await expect(row("Changed")).toContainText("Jan 2, 2026");
    });

    test("a version in the address opens that version", async ({ page }) => {
      await filesFixture(page);
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=versions&version=1`,
      );
      await expect(page.getByText("The first draft of the plan."))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Back to current" }))
        .toBeVisible();
    });

    test("searching a folder lists the matching files, and a hit opens in its folder", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("plan");
      const results = page.getByTestId("files-results");
      await expect(results.getByRole("link", { name: "plan.md" }))
        .toBeVisible();
      await expect(results.getByRole("link", { name: "demo.webm" }))
        .toHaveCount(0);
      await expect(page).toHaveURL(/q=plan/);
      expect(
        seen.searches.some((query) =>
          query.includes("path=%2Fprojects%2Fweb-app")
        ),
      )
        .toBe(true);
      await page.mouse.move(700, 700);
      await still(page, "files-search");
      await results.getByRole("link", { name: "plan.md" }).click();
      await expect(page).toHaveURL(new RegExp(`file=${uuid(40)}`));
      await expect(page).not.toHaveURL(/q=/);
      await expect(page.getByTestId("file-details")).toContainText("plan.md");
    });

    test("the Kind and Made by filters narrow a search and live in the address", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await withFilters(
        page,
        (filters) =>
          filters.getByRole("combobox", { name: "Kind" }).selectOption("plan"),
      );
      await expect(page).toHaveURL(/kind=plan/);
      await expect(page.getByRole("link", { name: "plan.md" })).toBeVisible();
      await expect(page.getByRole("link", { name: "demo.webm" })).toHaveCount(
        0,
      );
      expect(seen.searches.some((search) => search.includes("kind=plan")))
        .toBe(true);
      await withFilters(page, async (filters) => {
        await filters.getByLabel("Made by").selectOption({
          label: "Ana Reyes",
        });
        if (viewport.name === "phone") await still(page, "files-filters-sheet");
      });
      await expect(page).toHaveURL(new RegExp(`by=${uuid(8800)}`));
      await page.mouse.move(700, 700);
      await still(page, "files-filters");
      expect(
        seen.searches.some((search) =>
          search.includes(`producerId=${uuid(8800)}`)
        ),
      ).toBe(true);
      await withFilters(
        page,
        (filters) =>
          filters.getByLabel("Made by").selectOption({ label: "Build worker" }),
      );
      await expect(page.getByText("Nothing matches")).toBeVisible();
      // Only a filter is set, so the hint names filters, not letters.
      await expect(page.getByText("Try another filter, or All files."))
        .toBeVisible();
      await expect(
        page.locator('[data-slot="list-state"][data-state-kind="empty"]'),
      ).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-empty-filters");
      await page.getByRole("button", { name: /^Clear (search|filters)/ })
        .filter({ hasText: /^Clear (search|filters)/ })
        .click();
      await expect(page).not.toHaveURL(/kind=|by=/);
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
    });

    test("the Library copy is read only: sections, then a table of what the Library holds", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files");
      await page.getByTestId("files-page").getByRole("link", {
        name: /^Library/,
      }).click();
      await expect(page).toHaveURL(/\/files\/library$/);
      await expect(page.getByText("Read only", { exact: true })).toBeVisible();
      await expect(page.getByText("This folder is a copy of the Library."))
        .toBeVisible();
      await expect(page.getByText("To change anything here, open the Library."))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-library-root");
      await page.getByTestId("files-page").getByRole("link", {
        name: "Workflows",
        exact: true,
      }).click();
      await expect(page).toHaveURL(/\/files\/library\/workflows$/);
      await expect(
        page.getByText("Open a workflow to see or change it in the Library."),
      ).toBeVisible();
      // A workflow's name opens its Library page by id; the date says Added.
      await expect(page.getByRole("link", { name: "Ship a change" }))
        .toHaveAttribute("href", `/library/workflows/${uuid(7001)}`);
      await expect(page.getByText(/^Workflow( ·|$)/).first()).toBeVisible();
      if (viewport.name === "desktop") {
        await expect(page.getByRole("columnheader", { name: "Added" }))
          .toBeVisible();
      } else {
        await expect(page.getByText(/Added Jan 1, 2026/).first())
          .toBeVisible();
      }
      // Nothing under /library can be changed: no rename, move, upload or delete.
      await expect(
        page.getByRole("button", { name: /Rename|Move|Upload|Delete/ }),
      ).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-library");
      // The search field is on the page and searches this folder.
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("ship");
      const results = page.getByTestId("files-results");
      await expect(results.getByRole("link", { name: "Ship a change" }))
        .toBeVisible();
      await expect(results.getByRole("link", { name: "Coder" })).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-library-search");
      await page.getByRole("button", { name: /^Clear (search|filters)/ })
        .filter({ hasText: /^Clear (search|filters)/ })
        .click();
      await page.getByRole("button", { name: "Open the Library" }).click();
      await expect(page).toHaveURL(/\/library$/);
    });

    test("the Library copy leaves models out, and the Kinds folder stays plain text", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/library");
      const listing = page.getByTestId("files-page");
      await expect(
        listing.getByRole("link", { name: "Workflows", exact: true }),
      )
        .toBeVisible();
      await expect(listing.getByRole("link", { name: /^(Models|agents)$/ }))
        .toHaveCount(0);
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("coder");
      await expect(page.getByText("Nothing matches")).toBeVisible();
      await expect(page.getByRole("link", { name: "Coder" })).toHaveCount(0);
      await page.goto("/files/library/agents");
      await expect(page.getByText("This folder was not found")).toBeVisible();
      await expect(page.getByRole("link", { name: "Coder" })).toHaveCount(0);
      await page.goto("/files/library/kinds");
      await expect(
        page.locator("td, li, [role=listitem]").filter({ hasText: "Plan" })
          .first(),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Plan", exact: true }))
        .toHaveCount(0);
      await expect(page.getByText("To change anything here, open the Library."))
        .toBeVisible();
    });

    test("a Library folder that does not exist says so", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files");
      await page.goto("/files/library/nothing");
      await expect(page.getByText("This folder was not found")).toBeVisible();
      await page.getByRole("button", { name: "Go to Files" }).click();
      await expect(page).toHaveURL(/\/files$/);
      await expectBackSkipsDeadEnd(page, /\/files\/library\/nothing/);
    });

    test("Clear filters resets the filters and keeps the typed text", async ({ page }) => {
      test.skip(viewport.name !== "phone");
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("plan");
      await withFilters(
        page,
        (filters) =>
          filters.getByRole("combobox", { name: "Kind" }).selectOption("plan"),
      );
      await expect(page).toHaveURL(/kind=plan/);
      await page.getByRole("button", { name: /^Filters/ }).click();
      const sheet = page.getByRole("dialog", { name: "Filters" });
      await sheet.getByRole("button", { name: "Clear filters" }).click();
      // The sheet stays open, the selects are reset, the text is kept.
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("combobox", { name: "Kind" }))
        .toHaveValue("");
      await expect(sheet.getByRole("button", { name: "Clear filters" }))
        .toBeDisabled();
      await expect(page).not.toHaveURL(/kind=/);
      await expect(page).toHaveURL(/q=plan/);
    });

    test("a Library hit uses the Library's words, shows a dash for what it lacks, and opens its page", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/library?q=ship");
      const results = page.getByTestId("files-results");
      const hit = results.getByRole("link", { name: "Ship a change" });
      await expect(hit).toBeVisible();
      // The same word the folder table uses, not the catalog's raw "workflow".
      await expect(results.getByText("Workflow").first()).toBeVisible();
      await expect(results.getByText("workflow", { exact: true })).toHaveCount(
        0,
      );
      if (viewport.name === "desktop") {
        // Made by and Size are empty for a Library item: a dash, never a blank.
        await expect(results.getByRole("cell", { name: "\u2014" }))
          .toHaveCount(2);
      }
      await expect(hit).toHaveAttribute(
        "href",
        `/library/workflows/${uuid(7001)}`,
      );
      await hit.click();
      await expect(page).toHaveURL(
        new RegExp(`/library/workflows/${uuid(7001)}$`),
      );
    });

    test("in the Library the path comes before the search, and a phone has a link back to the Library", async ({ page }) => {
      await filesFixture(page);
      const above = async (first: Locator, second: Locator) => {
        const a = await first.boundingBox();
        const b = await second.boundingBox();
        expect(a).not.toBeNull();
        expect(b).not.toBeNull();
        expect(a!.y).toBeLessThan(b!.y);
      };
      const search = page.getByRole("searchbox", {
        name: "Search files by name",
      });
      await page.goto("/files/library/workflows");
      if (viewport.name === "phone") {
        const back = page.getByRole("link", { name: "Library", exact: true });
        await expect(back).toBeVisible();
        await above(back, search);
        await expect(page.getByText("Read only", { exact: true }))
          .toBeVisible();
        await page.goto("/files/library");
        await expect(page.getByRole("link", { name: "Files", exact: true }))
          .toBeVisible();
      } else {
        const path = page.getByRole("navigation", { name: "Folder path" });
        await expect(path).toBeVisible();
        await above(path, search);
        await expect(page.getByText("Read only", { exact: true }))
          .toBeVisible();
      }
    });

    test("text typed just before a filter is kept with it, not left to a timer that can undo the filter", async ({ page }) => {
      test.skip(viewport.name !== "desktop");
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("plan");
      await page.getByRole("combobox", { name: "Kind" }).selectOption("plan");
      await page.waitForURL(/kind=plan/);
      // Read at once, before any pause could have committed the text: the
      // filter's own change carries it, so one write holds both.
      expect(new URL(page.url()).searchParams.get("q")).toBe("plan");
      // Text and a filter are both set, and the button says so.
      const clearBoth = page.getByRole("button", {
        name: "Clear search and filters",
      });
      await expect(clearBoth).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-clear-both");
      await clearBoth.click();
      await expect(page).not.toHaveURL(/kind=|q=/);
    });

    test("a fact in the address without a kind narrows nothing", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app?fact=risk:high");
      // Nothing is searching: the folder shows as it is, and no search was asked.
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
      await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
      expect(seen.searches.every((search) => !search.includes("factKey")))
        .toBe(true);
    });

    test("the Fact filter waits for a kind, lists that kind's facts, lives in the address, and goes when the kind changes", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await withFilters(page, async (filters) => {
        const fact = filters.getByRole("combobox", { name: "Fact" });
        // Facts belong to a kind: nothing to choose until one is set.
        await expect(fact).toHaveCount(0);
        await filters.getByRole("combobox", { name: "Kind" })
          .selectOption("plan");
        await expect(fact).toBeEnabled();
        await fact.selectOption({ label: "Risk is high" });
        if (viewport.name === "phone") await still(page, "files-fact-sheet");
      });
      await expect(page).toHaveURL(/fact=risk(%3A|:)high/);
      await expect(page.getByRole("link", { name: "plan.md" })).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-fact-filter");
      await expect(page.getByRole("link", { name: "demo.webm" })).toHaveCount(
        0,
      );
      expect(
        seen.searches.some((search) =>
          search.includes("factKey=risk") && search.includes("factValue=high")
        ),
      ).toBe(true);
      expect(seen.facts.every((read) => read.includes("kind=plan"))).toBe(true);
      // Changing the kind drops the fact, which belonged to the old one.
      await withFilters(
        page,
        (filters) =>
          filters.getByRole("combobox", { name: "Kind" }).selectOption(""),
      );
      await expect(page).not.toHaveURL(/fact=|kind=/);
    });

    test("Made by and Kind list every page, an inactive account is marked, and an unlisted one is not shown as an id", async ({ page }) => {
      await filesFixture(page, {
        principalCount: 101,
        kindCount: 101,
        disabledPrincipal: true,
      });
      await page.goto("/files/projects/web-app");
      await withFilters(page, async (filters) => {
        const by = filters.getByLabel("Made by");
        // 101 people beside the three: the last of them is past the first page.
        await expect(by.locator("option", { hasText: "Person 101" }))
          .toHaveCount(1);
        await expect(by.locator("option", { hasText: "Old Bot (inactive)" }))
          .toHaveCount(1);
        const kind = filters.getByRole("combobox", { name: "Kind" });
        await expect(kind.locator("option", { hasText: "Kind 101" }))
          .toHaveCount(1);
        await by.selectOption({ label: "Person 101" });
      });
      await expect(page).toHaveURL(new RegExp(`by=${uuid(9101)}`));
      // An id nobody lists reads as a plain word.
      await page.goto(`/files/projects/web-app?by=${uuid(7777)}`);
      await withFilters(page, async (filters) => {
        const by = filters.getByLabel("Made by");
        await expect(by.locator("option:checked")).toHaveText(
          "Unknown account",
        );
        await expect(by.locator("option", { hasText: uuid(7777) }))
          .toHaveCount(0);
        if (viewport.name === "phone") {
          await still(page, "files-filters-by-unknown-sheet");
        }
      });
      if (viewport.name !== "phone") {
        await page.mouse.move(700, 700);
        await still(page, "files-filters-by-unknown");
      }
      // The inactive account, chosen: it keeps its name, marked.
      await page.goto(`/files/projects/web-app?by=${uuid(8802)}`);
      await withFilters(page, async (filters) => {
        await expect(filters.getByLabel("Made by").locator("option:checked"))
          .toHaveText("Old Bot (inactive)");
        if (viewport.name === "phone") {
          await still(page, "files-filters-by-inactive-sheet");
        }
      });
      if (viewport.name !== "phone") {
        await page.mouse.move(700, 700);
        await still(page, "files-filters-by-inactive");
      }
    });

    test("the file type filter narrows a search, and Clear search goes back to the folder", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await withFilters(
        page,
        (filters) => filters.getByLabel("File type").selectOption("video"),
      );
      const results = page.getByTestId("files-results");
      await expect(results.getByRole("link", { name: "demo.webm" }))
        .toBeVisible();
      await expect(results.getByRole("link", { name: "plan.md" }))
        .toHaveCount(0);
      await page.getByRole("button", { name: /^Clear (search|filters)/ })
        .filter({ hasText: /^Clear (search|filters)/ })
        .click();
      await expect(page.getByTestId("files-results")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "docs" })).toBeVisible();
    });

    test("All files searches beyond the folder, and no match says so", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto("/files/projects/web-app/media");
      await withFilters(
        page,
        (filters) => filters.getByLabel("Where").selectOption("all"),
      );
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("plan");
      await expect(
        page.getByTestId("files-results").getByRole("link", {
          name: "plan.md",
        }),
      ).toBeVisible();
      expect(seen.searches.at(-1)).not.toContain("path=");
      await page.getByRole("searchbox", { name: "Search files by name" })
        .fill("zzzz");
      await expect(page.getByText("Nothing matches")).toBeVisible();
      await expect(page.getByText("Try fewer letters.", { exact: true }))
        .toBeVisible();
    });

    test("a link to a saved version opens its file in its folder at that version", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/versions/${uuid(501)}`);
      await expect(page).toHaveURL(/\/files\/projects\/web-app\?/);
      await expect(page).toHaveURL(/version=1/);
      await expect(page).toHaveURL(new RegExp(`file=${uuid(40)}`));
      await expect(page.getByText("The first draft of the plan."))
        .toBeVisible();
    });

    test("a link to the current version opens the file without a version", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/versions/${uuid(502)}`);
      await expect(page).toHaveURL(new RegExp(`file=${uuid(40)}`));
      await expect(page).not.toHaveURL(/version=/);
      await expect(page.getByText("The current plan: fix the redirect"))
        .toBeVisible();
    });

    test("a version that is not found says so", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/versions/${uuid(999)}`);
      await expect(page.getByText("This version was not found")).toBeVisible();
      await page.getByRole("button", { name: "Go to Files" }).click();
      await expect(page).toHaveURL(/\/files$/);
      await expectBackSkipsDeadEnd(page, new RegExp(uuid(999)));
    });

    test("each kind of preview has its state", async ({ page }) => {
      // A zip is a kind the page has no preview for; the shared tree has none.
      const zip = {
        ...TREE.find((entry) => entry.id === 43)!,
        id: 46,
        name: "bundle.zip",
        path: "/projects/web-app/media/bundle.zip",
        mediaType: "application/zip",
        kindName: null,
      };
      await filesFixture(page, { tree: [...TREE, zip] });
      const open = async (id: number) => {
        await page.goto(`/files/projects/web-app/media?file=${uuid(id)}`);
        await expect(page.getByTestId("file-details")).toBeVisible();
      };
      await open(43);
      await expect(page.getByRole("img", { name: "Image: diagram.png" }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-preview-image");
      await open(42);
      await expect(
        page.getByText(/too large to preview \(4\.8 MB; the limit is 1 MB\)/),
      ).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-preview-too-large");
      await page.goto(`/files/projects/web-app?file=${uuid(41)}`);
      await expect(page.locator("video")).toBeVisible();
      await open(46);
      await expect(
        page.getByText(
          "Can't show a preview of this file. Use Download to open it elsewhere.",
        ),
      )
        .toBeVisible();
      const zipDetails = page.getByTestId("file-details");
      await expect(zipDetails.getByRole("button", { name: "Download" }))
        .toHaveAttribute("data-variant", "default");
      await page.mouse.move(700, 700);
      await still(page, "files-preview-none");
      await open(45);
      await expect(page.getByText("Can't load the preview")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-preview-failed");
    });

    test("a picture opens full size on a page of its own, with no Open step", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/projects/web-app/media?file=${uuid(43)}`);
      const details = page.getByTestId("file-details");
      await expect(details).toBeVisible();
      await expect(page.getByRole("img", { name: "Image: diagram.png" }))
        .toHaveCount(1);
      await expect(details.getByRole("button", { name: "Open", exact: true }))
        .toHaveCount(0);
      await expect(details.getByRole("button", { name: "Download" }))
        .toHaveAttribute("data-variant", "default");
      await expect(page).not.toHaveURL(/view=/);
      await expect(page.locator("[data-entry-id]")).toHaveCount(0);
      await expect(details.getByRole("button", { name: "More actions" }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(
        page,
        viewport.name === "phone" ? "files-picture-page" : "files-open-image",
      );
    });

    test("a picture whose thumbnail is ready shows it in its row; pending, none and a failed thumbnail keep the glyph", async ({ page }) => {
      const picture = (
        id: number,
        name: string,
        state: "ready" | "pending" | "none",
      ) => ({
        ...TREE.find((entry) => entry.id === 43)!,
        id,
        name,
        path: `/projects/web-app/media/${name}`,
        thumbnailState: state,
      });
      const tree = [
        ...TREE,
        picture(49, "ready.png", "ready"),
        picture(50, "broken.png", "ready"),
        picture(51, "pending.png", "pending"),
        picture(52, "none.png", "none"),
      ];
      const { seen } = await filesFixture(page, { tree });
      await page.goto("/files/projects/web-app/media");
      const poster = (id: number) =>
        page.locator(
          `[data-entry-id="${uuid(id)}"] [data-slot=media-poster]`,
        ).first();
      await expect(poster(49).locator("img")).toBeVisible();
      await expect(poster(49)).toHaveAttribute("data-thumbnail", "true");
      await expect(poster(50).locator("img")).toHaveCount(0);
      await expect(poster(51).locator("img")).toHaveCount(0);
      await expect(poster(52).locator("img")).toHaveCount(0);
      expect(seen.thumbnails.sort()).toEqual([uuid(49), uuid(50)].sort());
      await page.mouse.move(700, 700);
      await still(page, "files-thumbnails");
    });

    test("a video whose poster is ready shows it in its row; a video still pending keeps the glyph", async ({ page }) => {
      const video = (
        id: number,
        name: string,
        state: "ready" | "pending" | "none",
      ) => ({
        ...TREE.find((entry) => entry.id === 43)!,
        id,
        name,
        path: `/projects/web-app/media/${name}`,
        mediaType: "video/mp4",
        kindName: null,
        thumbnailState: state,
      });
      const tree = [
        ...TREE,
        video(49, "walkthrough.mp4", "ready"),
        video(50, "recording.mp4", "pending"),
        video(51, "clip.mp4", "none"),
      ];
      const { seen } = await filesFixture(page, { tree });
      await page.goto("/files/projects/web-app/media");
      const poster = (id: number) =>
        page.locator(
          `[data-entry-id="${uuid(id)}"] [data-slot=media-poster]`,
        ).first();
      await expect(poster(49).locator("img")).toBeVisible();
      await expect(poster(49)).toHaveAttribute("data-thumbnail", "true");
      await expect(poster(50).locator("img")).toHaveCount(0);
      await expect(poster(51).locator("img")).toHaveCount(0);
      expect(seen.thumbnails).toEqual([uuid(49)]);
      await page.mouse.move(700, 700);
      await still(page, "files-video-poster");
    });

    test("the viewer shows the thumbnail while the full picture loads, then the full picture", async ({ page }) => {
      const tree = TREE.map((entry) =>
        entry.id === 43 ? { ...entry, thumbnailState: "ready" as const } : entry
      );
      await filesFixture(page, { tree });
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        (url) => /^\/v1\/storage\/files\/[^/]+\/content$/.test(url.pathname),
        async (route) => {
          await held;
          await route.fallback();
        },
      );
      await page.goto(`/files/projects/web-app/media?file=${uuid(43)}`);
      const picture = page.getByRole("img", { name: "Image: diagram.png" });
      await expect(picture).toHaveAttribute("src", /\/thumbnail\?/);
      await page.mouse.move(700, 700);
      await still(page, "files-viewer-thumbnail");
      release();
      await expect(picture).not.toHaveAttribute("src", /\/thumbnail\?/);
      await expect(picture).toBeVisible();
    });

    test("a long picture name wraps in the list instead of being cut off", async ({ page }) => {
      test.skip(viewport.name === "phone", "a phone lists rows, not columns");
      const long = {
        ...TREE.find((entry) => entry.id === 43)!,
        id: 51,
        name: "quarterly-architecture-diagram-final.png",
        path:
          "/projects/web-app/media/quarterly-architecture-diagram-final.png",
        thumbnailState: "ready" as const,
      };
      await filesFixture(page, { tree: [...TREE, long] });
      await page.goto("/files/projects/web-app/media");
      const names = page.locator("tbody a[data-name]");
      await expect(names.first()).toBeVisible();
      const clipped = await names.evaluateAll((links) =>
        links
          .filter((link) => link.scrollWidth > link.clientWidth)
          .map((link) =>
            `${link.textContent} ${link.scrollWidth}>${link.clientWidth}`
          )
      );
      expect(clipped).toEqual([]);
      await page.mouse.move(700, 800);
      await still(page, "files-viewer-long-name");
    });

    test("a text file shows all of its lines in the viewer", async ({ page }) => {
      const long = {
        ...TREE.find((entry) => entry.id === 43)!,
        id: 49,
        name: "long.txt",
        path: "/projects/web-app/media/long.txt",
        mediaType: "text/plain",
        kindName: null,
        sizeBytes: 300,
      };
      await filesFixture(page, { tree: [...TREE, long] });
      await page.goto(`/files/projects/web-app/media?file=${uuid(49)}`);
      const details = page.getByTestId("file-details");
      await expect(details.getByText("Line 1", { exact: true })).toBeVisible();
      await page.mouse.move(900, 600);
      await page.mouse.wheel(0, 4000);
      await expect(details.getByText("Line 40")).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-open-text");
    });

    test("the viewer shows a loading state while the file is read", async ({ page }) => {
      await filesFixture(page);
      await page.route(
        (url) => /^\/v1\/storage\/files\/[^/]+\/content$/.test(url.pathname),
        () => undefined,
      );
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByTestId("file-details")).toBeVisible();
      await expect(
        page.getByTestId("file-details").locator(
          '[data-slot="skeleton"]',
        ),
      )
        .not.toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-viewer-loading");
    });

    test("the viewer says plainly when the file cannot be read", async ({ page }) => {
      await filesFixture(page);
      await page.route(
        (url) => /^\/v1\/storage\/files\/[^/]+\/content$/.test(url.pathname),
        (route) =>
          route.fulfill({
            status: 403,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Forbidden",
              status: 403,
              code: "FORBIDDEN",
            }),
          }),
      );
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByText("Can't load the preview")).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-viewer-no-access");
    });

    test("the menu handle resizes the menu beside Files and the page keeps its layout", async ({ page }) => {
      test.skip(viewport.name !== "desktop");
      await filesFixture(page);
      for (const width of [1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
        await expect(page.getByTestId("file-details")).toBeVisible();
        const handle = page.getByRole("separator", { name: "Resize the menu" });
        await expect(handle).toBeVisible();
        const before =
          (await page.getByRole("navigation").first().boundingBox())!;
        await handle.focus();
        await page.keyboard.press("ArrowRight");
        const after =
          (await page.getByRole("navigation").first().boundingBox())!;
        expect(after.width).toBeGreaterThan(before.width);
        await expect(page.getByTestId("file-details")).toBeVisible();
        await still(page, "files-menu-handle-" + width);
        await page.evaluate(() => localStorage.clear());
      }
    });

    test("the menu opens over a file page on a phone", async ({ page }) => {
      test.skip(viewport.name !== "phone");
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByTestId("file-details")).toBeVisible();
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
      await still(page, "files-phone-menu-open");
    });

    test("a 1280 pixel window shows the folder, then the file on its own page", async ({ page }) => {
      test.skip(viewport.name === "phone");
      await page.setViewportSize({ width: 1280, height: 800 });
      await filesFixture(page);
      await page.goto("/files/projects/web-app");
      await expect(page.getByRole("link", { name: "plan.md" })).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-window-1280-folder");
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByTestId("file-details")).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "files-window-1280-file");
    });

    test("a video no player can decode says so and offers Download", async ({ page }) => {
      const broken = {
        ...TREE.find((entry) => entry.id === 41)!,
        id: 48,
        name: "broken.webm",
        path: "/projects/web-app/broken.webm",
      };
      await filesFixture(page, { tree: [...TREE, broken] });
      await page.goto(`/files/projects/web-app?file=${uuid(48)}`);
      const player = page.locator("video");
      await expect(player).toBeVisible();
      await player.evaluate(async (element) => {
        const video = element as HTMLVideoElement;
        video.muted = true;
        await video.play().catch(() => undefined);
      });
      const details = page.getByTestId("file-details");
      await expect(details.getByText("This video can't be played here."))
        .toBeVisible();
      // One Download, the main action, and no Open: there is nothing to open.
      await expect(details.getByRole("button", { name: "Download" }))
        .toHaveCount(1);
      await expect(details.getByRole("button", { name: "Download" }))
        .toHaveAttribute("data-variant", "default");
      await expect(details.getByRole("button", { name: "Open", exact: true }))
        .toHaveCount(0);
      await expect(details.getByRole("alert")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-video-unplayable");
    });

    test("a video shows a player that is not autoplayed and loads nothing until it is played", async ({ page }) => {
      const { seen } = await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(41)}`);
      const player = page.locator("video");
      await expect(player).toBeVisible();
      await expect(player).toHaveAttribute("controls", "");
      await expect(player).toHaveAttribute("preload", "none");
      await expect(player).not.toHaveAttribute("autoplay", /.*/);
      // The browser plays from the address, which names the organization in its
      // query because a media element cannot send the header.
      await expect(player).toHaveAttribute(
        "src",
        new RegExp(
          `/v1/storage/files/${uuid(41)}/content\\?organizationId=`,
        ),
      );
      // Nothing was read into the page: no bytes until someone presses play.
      expect(seen.contents).toHaveLength(0);
      // Pressing play (muted, which the browser allows) makes it ask for what it
      // plays, by Range, and decode a real frame.
      await player.evaluate(async (element) => {
        const video = element as HTMLVideoElement;
        video.muted = true;
        await video.play();
      });
      await expect.poll(() =>
        player.evaluate((element) => (element as HTMLVideoElement).readyState)
      ).toBeGreaterThanOrEqual(2);
      await player.evaluate((element) => (element as HTMLVideoElement).pause());
      await expect.poll(() =>
        player.evaluate((element) => (element as HTMLVideoElement).videoWidth)
      ).toBe(320);
      expect(seen.ranges.length).toBeGreaterThan(0);
      await page.mouse.move(700, 700);
      await still(page, "files-video-player");
    });

    test("an audio file shows a player that is not autoplayed and plays from its address", async ({ page }) => {
      // An audio-only WebM beside the others; the shared tree has none.
      const audio = {
        ...TREE.find((entry) => entry.id === 41)!,
        id: 47,
        name: "standup.webm",
        path: "/projects/web-app/standup.webm",
        mediaType: "audio/webm",
        sizeBytes: 5132,
      };
      const { seen } = await filesFixture(page, { tree: [...TREE, audio] });
      await page.goto(`/files/projects/web-app?file=${uuid(47)}`);
      const player = page.locator("audio");
      await expect(player).toBeVisible();
      await expect(player).toHaveAttribute("controls", "");
      await expect(player).toHaveAttribute("preload", "none");
      await expect(player).not.toHaveAttribute("autoplay", /.*/);
      await expect(player).toHaveAttribute(
        "src",
        new RegExp(
          `/v1/storage/files/${uuid(47)}/content\\?organizationId=`,
        ),
      );
      expect(seen.contents).toHaveLength(0);
      await player.evaluate(async (element) => {
        const sound = element as HTMLAudioElement;
        sound.muted = true;
        await sound.play();
      });
      await expect.poll(() =>
        player.evaluate((element) => (element as HTMLAudioElement).readyState)
      ).toBeGreaterThanOrEqual(2);
      await player.evaluate((element) => (element as HTMLAudioElement).pause());
      expect(seen.ranges.length).toBeGreaterThan(0);
      await page.mouse.move(700, 700);
      await still(page, "files-audio-player");
    });

    test("a file whose contents were removed says so and offers no Download", async ({ page }) => {
      await filesFixture(page, {
        versions: [{
          revision: 1,
          isCurrent: true,
          sizeBytes: 300,
          contentRemoved: true,
          makerKind: "person",
          makerName: "Ana Reyes",
        }],
      });
      await page.goto(`/files/projects/web-app/media?file=${uuid(44)}`);
      await expect(page.getByText(/The contents were removed on/))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Download" }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "Change this" }))
        .toHaveCount(0);
      // Nothing waits on a person, so the notice is not in the warning tone.
      await expect(
        page.getByTestId("file-details").locator('[data-variant="warning"]'),
      ).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-preview-removed");
    });

    test("a name is the strongest text in its row", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app/media");
      const link = page.getByTestId("files-page").getByRole("link", {
        name: "diagram.png",
      });
      await expect(link).toBeVisible();
      const style = await link.evaluate((element) => {
        const heading = document.querySelector("h1");
        return {
          color: getComputedStyle(element).color,
          weight: getComputedStyle(element).fontWeight,
          body: heading === null ? "" : getComputedStyle(heading).color,
        };
      });
      expect(style.color).toBe(style.body);
      expect(style.weight).toBe("500");
      await link.click();
      const panel = page.getByTestId("file-details");
      await expect(panel).toBeVisible();
      await page.getByRole("tab", { name: "Details" }).click();
      await expect(
        panel.locator("[data-slot=detail-item] dt").filter({
          hasText: /^Path$/,
        }),
      )
        .toHaveCount(0);
      // The tabs add no rule of their own under the last row.
      await expect(panel.locator('[data-slot="tabs"]')).toHaveCSS(
        "border-bottom-width",
        "0px",
      );
    });

    test("a document opens on its artifact page, and its maker links to the work item", async ({ page }) => {
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await expect(
        panel.getByRole("link", { name: "Open Fix the login redirect" }),
      )
        .toHaveAttribute("href", `/tasks/${uuid(602)}`);
      await panel.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("button", { name: "Open in task", exact: true })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks/${uuid(602)}/artifacts/${uuid(700)}`),
      );
    });

    test("a version an agent wrote names the agent and the person, with an Agent badge", async ({ page }) => {
      await filesFixture(page, {
        versions: [
          {
            revision: 2,
            isCurrent: true,
            sizeBytes: 4200,
            makerKind: "agent",
            makerName: "Ana Reyes",
            agentName: "Reviewer",
          },
          {
            revision: 1,
            isCurrent: false,
            sizeBytes: 3900,
            makerKind: "person",
            makerName: "Ana Reyes",
          },
        ],
      });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel).toContainText(
        "Reviewer, a model working for Ana Reyes",
      );
      await expect(panel).toContainText(
        "Written with Ana Reyes's access to this folder.",
      );
      await page.getByRole("tab", { name: "Versions" }).click();
      await expect(
        panel.getByRole("button", {
          name: "Show version 2, written by an agent",
        }),
      ).toBeVisible();
      await expect(panel.getByRole("button", { name: "Show version 1" }))
        .toBeVisible();
      await expect(panel.getByText("Agent", { exact: true })).toHaveCount(1);
      await expect(panel).toContainText(
        "Reviewer, a model working for Ana Reyes",
      );
    });

    test("an agent version with no person recorded never names one", async ({ page }) => {
      await filesFixture(page, { versions: AGENT_NO_PERSON_VERSIONS });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel).toContainText("Reviewer, a model");
      await expect(panel).toContainText(
        "Whose access it used was not recorded.",
      );
      await expect(panel).not.toContainText("Not recorded");
      await expect(panel).not.toContainText("working for");
      await page.getByRole("tab", { name: "Versions" }).click();
      await expect(panel).toContainText("An agent");
      await expect(panel.getByText("Agent", { exact: true })).toHaveCount(2);
    });

    test("a version a step wrote carries the Agent badge, a person's does not", async ({ page }) => {
      await filesFixture(page);
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=versions`,
      );
      const panel = page.getByTestId("file-details");
      await expect(
        panel.getByRole("button", {
          name: "Show version 2, written by an agent",
        }),
      ).toBeVisible();
      await expect(panel.getByRole("button", { name: "Show version 1" }))
        .toBeVisible();
      await expect(panel.getByText("Agent", { exact: true })).toHaveCount(1);
    });

    test("the agent help tip explains the line below without a session", async ({ page }) => {
      await filesFixture(page);
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=versions`,
      );
      const panel = page.getByTestId("file-details");
      await panel.getByRole("button", { name: "About agent versions" }).click();
      await expect(
        page.getByRole("dialog").getByText(
          "An agent wrote this version. The line below names the model and whose access it used.",
          { exact: true },
        ),
      ).toBeVisible();
    });

    test("the version being viewed is marked in the list", async ({ page }) => {
      await filesFixture(page);
      await page.goto(
        `/files/projects/web-app?file=${uuid(40)}&tab=versions&version=1`,
      );
      await expect(page.getByTestId("file-details").getByText("Viewing"))
        .toBeVisible();
    });

    test("a personal file says where it is in words and Copy path keeps the stored path (#446)", async ({ page }) => {
      await page.addInitScript(() => {
        navigator.clipboard.writeText = (text) => {
          document.documentElement.dataset.copied = text;
          return Promise.resolve();
        };
      });
      await filesFixture(page, {
        tree: [...TREE, {
          id: 95,
          parent: 12,
          path: "/users/me/notes.txt",
          name: "notes.txt",
          kind: "file",
          policy: "personal",
          mediaType: "text/plain",
          sizeBytes: 12,
        }],
      });
      await page.goto(`/files/users/me?file=${uuid(95)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel).toContainText("Your files / notes.txt");
      await expect(panel).not.toContainText("/users/me");
      await still(page, "files-location");
      await panel.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("button", { name: "Copy path", exact: true })
        .click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-copied",
        "/users/me/notes.txt",
      );
    });

    test("on a phone a file is a page of its own, with a More actions menu beside Download", async ({ page }) => {
      test.skip(viewport.name !== "phone");
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      await expect(page.getByTestId("file-details")).toBeVisible();
      await expect(page.getByRole("searchbox")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Files", level: 1 }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "Close" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Copy path", exact: true }))
        .toHaveCount(0);
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("button", { name: "Copy path", exact: true }))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Copy link", exact: true }))
        .toBeVisible();
      await still(page, "files-phone-actions-menu");
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: "web-app", exact: true }).click();
      await expect(page).not.toHaveURL(/file=/);
      await expect(page.getByRole("searchbox")).toBeVisible();
    });

    test("a plain file's search hit shows a dash for Kind, as the folder list does (#446)", async ({ page }) => {
      await filesFixture(page);
      await page.goto("/files/projects/web-app?q=demo");
      const results = page.getByTestId("files-results");
      await expect(results.getByRole("link", { name: "demo.webm" }))
        .toBeVisible();
      if (viewport.name === "phone") {
        await expect(
          page.locator(`[data-hit-path="/projects/web-app/demo.webm"]`),
        ).toContainText("Kind: \u2014");
      } else {
        await expect(results.getByRole("cell", { name: "\u2014", exact: true }))
          .toHaveCount(1);
      }
      await expect(results.getByText("file", { exact: true })).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "files-search-plain-file");
    });

    test("on a phone a search hit labels its values", async ({ page }) => {
      test.skip(viewport.name !== "phone");
      await filesFixture(page);
      await page.goto("/files/projects/web-app?q=plan");
      const hit = page.locator(`[data-hit-path="/projects/web-app/plan.md"]`);
      await expect(hit).toContainText("Where: Projects / web-app");
      await expect(hit).toContainText("Kind: Plan");
      await expect(hit).toContainText("Made by: Ana Reyes");
      await expect(hit).toContainText("Size: 4.1 KB");
      await page.mouse.move(700, 700);
      await still(page, "files-search-rows");
    });

    test("on a desktop the file page keeps Download and a new version beside a More actions menu", async ({ page }) => {
      test.skip(viewport.name !== "desktop");
      await filesFixture(page);
      await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
      const panel = page.getByTestId("file-details");
      await expect(panel.getByRole("heading", { name: "plan.md", level: 1 }))
        .toBeVisible();
      await expect(panel.getByRole("button", { name: "Download" }))
        .toBeVisible();
      await expect(panel.getByRole("button", { name: "Copy path" }))
        .toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Copy link" }))
        .toHaveCount(0);
      await panel.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("button", { name: "Copy path", exact: true }))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Copy link", exact: true }))
        .toBeVisible();
    });

    test("a use that came through a folder says which folder (#446)", async ({ page }) => {
      await filesFixture(page, {
        uses: [{
          id: 1,
          workItemTitle: "Fix the login redirect",
          inputName: "/projects/web-app/plan.md",
          revision: 2,
        }, {
          id: 2,
          workItemTitle: "Check the refund rules",
          inputName: "docs",
          folderPath: "/projects/web-app/workspaces/reference",
          revision: 1,
        }],
      });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}&tab=uses`);
      const panel = page.getByTestId("file-details");
      await expect(panel).toContainText(
        "Through the folder /projects/web-app/workspaces/reference",
      );
      await expect(panel.getByText(/^Through the folder/)).toHaveCount(1);
      await expect(panel).toContainText(
        "Runs that read this file, directly or through a folder.",
      );
      await page.mouse.move(700, 700);
      await still(page, "files-uses-through-folder");
    });

    test("a file nothing has used says so", async ({ page }) => {
      await filesFixture(page, { uses: [] });
      await page.goto(`/files/projects/web-app?file=${uuid(40)}&tab=uses`);
      await expect(page.getByText("Nothing has used this file yet"))
        .toBeVisible();
    });
  });
}

for (const width of [800, 1024, 1200, 1440]) {
  test.describe(`tablet ${width}: a file opens on its own page`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("the file is a page with a back link, there is no side panel, and the text is shown whole", async ({ page }) => {
      const long = {
        ...TREE.find((entry) => entry.id === 43)!,
        id: 49,
        name: "long.txt",
        path: "/projects/web-app/media/long.txt",
        mediaType: "text/plain",
        kindName: null,
        sizeBytes: 300,
      };
      await filesFixture(page, { tree: [...TREE, long] });
      await page.goto(`/files/projects/web-app/media?file=${uuid(49)}`);
      const details = page.getByTestId("file-details");
      await expect(details).toBeVisible();
      await expect(page.locator("[data-ui-component=inspectorPanel]"))
        .toHaveCount(0);
      await expect(page.getByRole("link", { name: "media", exact: true }))
        .toBeVisible();
      await expect(details.getByText("Line 1", { exact: true })).toBeVisible();
      await page.mouse.move(900, 600);
      await page.mouse.wheel(0, 4000);
      await expect(details.getByText("Line 40")).toBeVisible();
      await still(page, `files-file-page-${width}`);
      await details.getByRole("button", { name: "Next file" }).click();
      await expect(page).not.toHaveURL(new RegExp(`file=${uuid(49)}`));
      await expect(page).toHaveURL(/file=/);
      await details.getByRole("button", { name: "Previous file" }).click();
      await expect(page).toHaveURL(new RegExp(`file=${uuid(49)}`));
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test.describe("a video in Files", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("on a phone its line carries the length and step (#442)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await filesFixture(page);
    await page.goto("/files/projects/web-app");
    const row = page.locator(`[data-entry-id="${uuid(41)}"]`);
    await expect(row).toContainText("0:30");
    await expect(row).toContainText("Render cut");
    await page.mouse.move(5, 5);
    await still(page, "files-video-row-phone-width");
  });

  test("its row shows its kind with a leading poster, and its length and step (#442)", async ({ page }) => {
    await filesFixture(page, {
      tree: TREE.map((entry) =>
        entry.id === 41
          ? { ...entry, durationMs: 30_000, madeByStepKey: "render_cut" }
          : entry
      ),
    });
    await page.goto("/files/projects/web-app");
    const row = page.locator(`[data-entry-id="${uuid(41)}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText("Video");
    await expect(row.locator('[data-slot="media-poster"]'))
      .toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "Duration" }))
      .toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Step" }))
      .toBeVisible();
    await expect(row).toContainText("0:30");
    await page.mouse.move(5, 5);
    await still(page, "files-video-row");
  });

  test("every row has the same leading slot, so names line up", async ({ page }) => {
    await filesFixture(page);
    await page.goto("/files/projects/web-app");
    const rows = page.locator("[data-entry-id]");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(1);
    const starts = await rows.locator('[data-name="true"]').evaluateAll(
      (names) =>
        names.map((name) => Math.round(name.getBoundingClientRect().x)),
    );
    expect(new Set(starts).size).toBe(1);
    await page.mouse.move(5, 5);
    await still(page, "files-rows");
  });

  test("its details state how long it plays (#442)", async ({ page }) => {
    await filesFixture(page, {
      tree: TREE.map((entry) =>
        entry.id === 41
          ? { ...entry, kindName: null, durationMs: 30_000 }
          : entry
      ),
    });
    await page.goto(`/files/projects/web-app?file=${uuid(41)}`);
    const details = page.getByTestId("file-details");
    await expect(details.getByText("Duration", { exact: true }))
      .toBeVisible();
    await expect(details.getByText("0:30", { exact: true })).toBeVisible();
  });
});

const RUN_ID = "7f0c2a4e-1d2b-4c3a-9e8f-5a6b7c8d9e0f";
const WORK_PATH = "/projects/web-app/add-upload-retry-1a2b3c4d";
const RUNS_PATH = `${WORK_PATH}/runs`;
const RUN_PATH = `${RUNS_PATH}/${RUN_ID}`;
const LOOP_STEP = "files@2.fixes@3.repair";

const document = (id: number, name: string, kindName: string): Entry => ({
  id,
  parent: 80,
  path: `${WORK_PATH}/${name}`,
  name,
  kind: "file",
  kindName,
  mediaType: "text/markdown",
  sizeBytes: 2100,
  artifactId: 600 + id,
});

const RUN_OUTPUT: Entry[] = [
  ...TREE,
  {
    id: 80,
    parent: 20,
    path: WORK_PATH,
    name: "add-upload-retry-1a2b3c4d",
    displayName: "Add upload retry",
    kind: "folder",
  },
  document(81, "plan.md", "plan"),
  document(82, "draft (Draft).md", "draft"),
  {
    id: 90,
    parent: 80,
    path: RUNS_PATH,
    name: "runs",
    kind: "folder",
    runFolder: "runs",
  },
  {
    id: 91,
    parent: 90,
    path: RUN_PATH,
    name: RUN_ID,
    kind: "folder",
    runFolder: "run",
    runNumber: 3,
  },
  {
    id: 92,
    parent: 91,
    path: `${RUN_PATH}/check_the_work`,
    name: "check_the_work",
    kind: "folder",
    runFolder: "step",
    runStepKey: "check_the_work",
  },
  {
    id: 93,
    parent: 91,
    path: `${RUN_PATH}/${LOOP_STEP}`,
    name: LOOP_STEP,
    kind: "folder",
    runFolder: "step",
    runStepKey: LOOP_STEP,
    runStepPasses: [
      { loop: "forEach", pass: 2, max: 5 },
      { loop: "repeat", pass: 3, max: 5 },
    ],
  },
  {
    id: 94,
    parent: 93,
    path: `${RUN_PATH}/${LOOP_STEP}/repair-notes.md`,
    name: "repair-notes.md",
    kind: "file",
    mediaType: "text/markdown",
    sizeBytes: 900,
  },
];

test.describe("a work item's run output in Files", () => {
  test("documents sit above Runs, and run folders read as the run page names them (#446)", async ({ page }) => {
    await filesFixture(page, { tree: RUN_OUTPUT });
    await page.goto(`/files${WORK_PATH}`);
    const rows = page.locator("[data-entry-id]");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("draft (Draft).md");
    await expect(rows.nth(2)).toContainText("Runs");
    await still(page, "files-work-item");

    await page.goto(`/files${RUNS_PATH}`);
    const run = page.locator(`[data-entry-id="${uuid(91)}"]`);
    await expect(run).toContainText("Run 3");
    await expect(run).not.toContainText(RUN_ID);
    await still(page, "files-runs");

    await page.goto(`/files${RUN_PATH}`);
    await expect(page.locator(`[data-entry-id="${uuid(92)}"]`))
      .toContainText("Check the work");
    await expect(page.locator(`[data-entry-id="${uuid(93)}"]`))
      .toContainText("Repair · round 3 · item 2");
    await expect(page.getByRole("main")).not.toContainText(RUN_ID);
    await still(page, "files-run-steps");
  });

  test("a search hit in a run's output says where it is in the same words (#446)", async ({ page }) => {
    await filesFixture(page, { tree: RUN_OUTPUT });
    await page.goto(`/files${WORK_PATH}`);
    await page.getByRole("searchbox", { name: "Search files by name" })
      .fill("repair-notes");
    const results = page.getByTestId("files-results");
    await expect(results).toContainText(
      "Add upload retry / Runs / Run 3 / Repair · round 3 · item 2",
    );
    await expect(results).not.toContainText(RUN_ID);
    await page.mouse.move(700, 700);
    await still(page, "files-run-search");
  });
});
