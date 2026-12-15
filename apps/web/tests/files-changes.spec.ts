import { expect, type Page, test } from "@playwright/test";
import { type Entry, filesFixture, TREE } from "./helpers/files-fixture.ts";
import { uuid } from "./helpers/issues-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

test.use({ timezoneId: "UTC", locale: "en-US" });

const TRASH_ID = 14;

function startingTree(): Entry[] {
  return [
    ...TREE.map((entry) =>
      entry.id === 12 ? { ...entry, canAddFiles: true } : entry
    ),
    {
      id: TRASH_ID,
      parent: null,
      path: "/trash",
      name: "trash",
      kind: "folder",
      policy: "system",
    },
    {
      id: 60,
      parent: 12,
      path: "/users/me/draft.md",
      name: "draft.md",
      kind: "file",
      policy: "personal",
      mediaType: "text/markdown",
      sizeBytes: 1200,
      version: 3,
    },
    {
      id: 61,
      parent: 12,
      path: "/users/me/notes",
      name: "notes",
      kind: "folder",
      policy: "personal",
      canAddFiles: true,
      totalBytes: 0,
      fileCount: 0,
    },
    {
      id: 62,
      parent: TRASH_ID,
      path: "/trash/old-brief.md",
      name: "old-brief.md",
      kind: "file",
      policy: "personal",
      mediaType: "text/markdown",
      sizeBytes: 800,
      version: 2,
    },
    {
      id: 63,
      parent: TRASH_ID,
      path: "/trash/old-drafts",
      name: "old-drafts",
      kind: "folder",
      policy: "personal",
      version: 4,
      totalBytes: 300,
      fileCount: 1,
    },
    {
      id: 64,
      parent: 63,
      path: "/trash/old-drafts/inner.md",
      name: "inner.md",
      kind: "file",
      policy: "personal",
      mediaType: "text/markdown",
      sizeBytes: 300,
      version: 1,
    },
  ];
}

type Calls = {
  method: string;
  path: string;
  ifMatch?: string;
  body: unknown;
}[];

const storageEntry = (entry: Entry) => ({
  id: uuid(entry.id),
  parentId: entry.parent === null ? null : uuid(entry.parent),
  path: entry.path,
  name: entry.name,
  kind: entry.kind,
  policy: entry.policy ?? "record",
  artifactId: null,
  currentVersionId: null,
  revision: null,
  sha256: null,
  sizeBytes: entry.kind === "file" ? entry.sizeBytes ?? 0 : null,
  mediaType: entry.mediaType ?? null,
  trashedAt: null,
  restoreParentId: null,
  originalName: null,
  originalFolderPath: null,
  trashedById: null,
  trashedByName: null,
  deletionRequestedAt: null,
  version: entry.version ?? 1,
  updatedAt: "2026-01-05T10:00:00.000Z",
});

async function storageWrites(page: Page, tree: Entry[]): Promise<Calls> {
  const calls: Calls = [];
  const remembered = new Map<number, number>();
  const byId = (raw: string) => tree.find((entry) => uuid(entry.id) === raw);
  const reply = (
    route: import("@playwright/test").Route,
    entry: Entry,
  ) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(storageEntry(entry)),
    });
  const relocate = (entry: Entry, parent: Entry, name: string) => {
    const oldPath = entry.path;
    entry.parent = parent.id;
    entry.name = name;
    entry.path = `${parent.path}/${name}`;
    entry.version = (entry.version ?? 1) + 1;
    for (const below of tree) {
      if (below.path.startsWith(oldPath + "/")) {
        below.path = entry.path + below.path.slice(oldPath.length);
      }
    }
  };
  await page.route(
    (url) =>
      url.pathname.startsWith("/v1/storage/entries/") ||
      url.pathname === "/v1/storage/folders",
    (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const body = request.postDataJSON() as Record<string, string> | null;
      calls.push({
        method: request.method(),
        path: url.pathname,
        ifMatch: request.headers()["if-match"],
        body,
      });
      if (url.pathname === "/v1/storage/folders") {
        const path = body?.path ?? "";
        const parent = tree.find((entry) =>
          entry.path === path.slice(0, path.lastIndexOf("/"))
        )!;
        const created: Entry = {
          id: 900 + tree.length,
          parent: parent.id,
          path,
          name: path.slice(path.lastIndexOf("/") + 1),
          kind: "folder",
          policy: parent.policy,
          totalBytes: 0,
          fileCount: 0,
        };
        tree.push(created);
        return reply(route, created);
      }
      const [, , , , id, verb] = url.pathname.split("/");
      const entry = byId(id!)!;
      if (verb === "move") {
        const destination = body?.destinationPath ?? "";
        const parentPath = destination.slice(0, destination.lastIndexOf("/"));
        const name = destination.slice(destination.lastIndexOf("/") + 1);
        const taken = tree.some((other) =>
          other !== entry && other.path === destination
        );
        const parent = tree.find((other) =>
          other.kind === "folder" && other.path === parentPath
        );
        if (taken || parent === undefined) {
          return route.fulfill({
            status: taken ? 409 : 404,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: taken ? "Conflict" : "Not Found",
              status: taken ? 409 : 404,
              code: taken ? "STATE_CONFLICT" : "NOT_FOUND",
              retryable: false,
              detail: "refused",
              requestId: crypto.randomUUID(),
              traceId: crypto.randomUUID(),
              ...(taken ? { reason: "name_taken" } : {}),
            }),
          });
        }
        relocate(entry, parent, name);
        return reply(route, entry);
      }
      if (verb === "restore") {
        if (entry.parent !== TRASH_ID) {
          return route.fulfill({
            status: 409,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Conflict",
              status: 409,
              code: "STATE_CONFLICT",
              retryable: false,
              detail: "refused",
              requestId: crypto.randomUUID(),
              traceId: crypto.randomUUID(),
              reason: "entry_not_trashed",
            }),
          });
        }
        const home = tree.find((other) =>
          other.id === (remembered.get(entry.id) ?? 12)
        )!;
        relocate(entry, home, entry.name);
        return reply(route, entry);
      }
      if (verb === "purge") {
        tree.splice(tree.indexOf(entry), 1);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: uuid(entry.id),
            status: "removed",
            alreadyRequested: false,
            entriesRemoved: 1,
            bytesRemoved: entry.sizeBytes ?? 0,
          }),
        });
      }
      remembered.set(entry.id, entry.parent ?? 12);
      relocate(entry, tree.find((other) => other.id === TRASH_ID)!, entry.name);
      return reply(route, entry);
    },
  );
  return calls;
}

const rowOf = (page: Page, name: string) =>
  page.getByRole("row").filter({ hasText: name });

async function openRowMenu(page: Page, name: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
}

test.describe("desktop: changing files", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a file in Your files can be renamed from its row menu", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    const calls = await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await openRowMenu(page, "draft.md");
    await page.getByRole("button", { name: "Rename" }).click();
    const dialog = page.getByTestId("files-change-dialog");
    await expect(dialog.getByRole("heading", { name: "Rename draft.md" }))
      .toBeVisible();
    await dialog.getByLabel("Name").fill("notes");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Something in that folder already has this name. Pick another name.",
    );
    await still(page, "files-rename-name-taken");
    await dialog.getByLabel("Name").fill("final.md");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rowOf(page, "final.md")).toBeVisible();
    await expect(page.getByTestId("files-change-toast"))
      .toContainText("Renamed to final.md.");
    const move = calls.filter((call) => call.path.endsWith("/move")).at(-1)!;
    expect(move.body).toEqual({ destinationPath: "/users/me/final.md" });
    expect(move.ifMatch).toBe('"v3"');
  });

  test("Delete moves a file to Trash, and Undo puts it back", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await openRowMenu(page, "draft.md");
    await page.getByRole("button", { name: "Delete" }).click();
    const toast = page.getByTestId("files-change-toast");
    await expect(toast).toContainText("draft.md moved to Trash.");
    await expect(rowOf(page, "draft.md")).toHaveCount(0);
    await still(page, "files-deleted-with-undo");
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(rowOf(page, "draft.md")).toBeVisible();
    await expect(
      page.getByTestId("files-change-toast").filter({
        hasText: "draft.md is back in its folder.",
      }),
    ).toBeVisible();
  });

  test("Move picks the destination from a list of folders", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    const calls = await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await openRowMenu(page, "draft.md");
    await page.getByRole("button", { name: "Move" }).click();
    const dialog = page.getByTestId("files-change-dialog");
    const picker = dialog.getByTestId("files-move-picker");
    await expect(picker.getByTestId("files-move-here")).toHaveText(
      "Your files",
    );
    await expect(dialog.getByRole("button", { name: "Move", exact: true }))
      .toBeDisabled();
    await expect(picker.getByTestId("files-move-to")).toHaveText(
      "It is already in this folder. Open the folder to move it to.",
    );
    await still(page, "files-move-picker");
    await picker.getByRole("button", { name: "notes" }).click();
    await expect(picker.getByTestId("files-move-here")).toHaveText("notes");
    await expect(picker.getByTestId("files-move-to")).toHaveText(
      "Moves to /users/me/notes",
    );
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(rowOf(page, "draft.md")).toHaveCount(0);
    expect(calls.at(-1)!.body).toEqual({
      destinationPath: "/users/me/notes/draft.md",
    });
  });

  test("New folder makes a folder in the folder you are in", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    const calls = await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await page.getByTestId("files-new-folder").click();
    const dialog = page.getByTestId("files-change-dialog");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Enter a name.");
    await dialog.getByLabel("Name").fill("briefs");
    await still(page, "files-new-folder-dialog");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(rowOf(page, "briefs")).toBeVisible();
    expect(calls.at(-1)!.body).toEqual({ path: "/users/me/briefs" });
  });

  test("Trash offers Restore and Delete forever, which asks first", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    await storageWrites(page, tree);
    await page.goto("/files/trash");
    await openRowMenu(page, "old-brief.md");
    await expect(page.getByRole("button", { name: "Restore" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Rename" }))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete forever" }))
      .toHaveAttribute("data-tone", "danger");
    await expect(page.getByRole("button", { name: "Restore" }))
      .not.toHaveAttribute("data-tone", "danger");
    await still(page, "files-trash-row-menu");
    await page.getByRole("button", { name: "Delete forever" }).click();
    const dialog = page.getByTestId("files-change-dialog");
    await expect(dialog.getByText("It is removed now and cannot be restored."))
      .toBeVisible();
    await still(page, "files-delete-forever-confirm");
    await dialog.getByRole("button", { name: "Delete forever" }).click();
    await expect(rowOf(page, "old-brief.md")).toHaveCount(0);
    await expect(page.getByTestId("files-change-toast"))
      .toContainText("old-brief.md was deleted forever.");
    await expect(rowOf(page, "old-drafts")).toBeVisible();
  });

  test("a file inside a deleted folder offers no Restore, only Delete forever", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    const calls = await storageWrites(page, tree);
    await page.goto("/files/trash/old-drafts");
    await openRowMenu(page, "inner.md");
    await expect(page.getByRole("button", { name: "Delete forever" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Restore" }))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy link" }))
      .toHaveCount(0);
    expect(calls.filter((call) => call.path.endsWith("/restore")))
      .toHaveLength(0);
  });

  test("Delete in a row menu reads as destructive", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await openRowMenu(page, "draft.md");
    await expect(page.getByRole("button", { name: "Delete" }))
      .toHaveAttribute("data-tone", "danger");
    await expect(page.getByRole("button", { name: "Rename" }))
      .not.toHaveAttribute("data-tone", "danger");
    await still(page, "files-row-menu-delete");
  });

  test("a record folder offers no rename, move or delete", async ({ page }) => {
    await filesFixture(page, { tree: startingTree() });
    await page.goto("/files/projects/web-app");
    await openRowMenu(page, "plan.md");
    await expect(page.getByRole("button", { name: "Copy link" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(page.getByTestId("files-new-folder")).toHaveCount(0);
  });
});

test.describe("phone: changing files", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a phone row has the same menu", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    await storageWrites(page, tree);
    await page.goto("/files/users/me");
    await openRowMenu(page, "draft.md");
    await expect(page.getByRole("button", { name: "Rename" })).toBeVisible();
    await still(page, "files-phone-row-menu");
  });

  test("the phone back link names the parent, and New folder sits beside Upload", async ({ page }) => {
    const tree = startingTree();
    await filesFixture(page, { tree });
    await storageWrites(page, tree);
    await page.goto("/files/users/me");
    const back = page.getByRole("link", { name: "Files" }).first();
    await expect(back).toBeVisible();
    await expect(page.getByRole("link", { name: "users" })).toHaveCount(0);
    const newFolder = page.getByTestId("files-new-folder");
    const upload = page.getByTestId("files-upload");
    await expect(newFolder).toBeVisible();
    await expect(upload).toBeVisible();
    const [a, b] = await Promise.all([
      newFolder.boundingBox(),
      upload.boundingBox(),
    ]);
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    await still(page, "files-phone-back-and-actions");
  });
});
