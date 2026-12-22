import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import { type Entry, filesFixture, TREE } from "./helpers/files-fixture.ts";
import { uuid } from "./helpers/issues-fixture.ts";
import { goOffline } from "./helpers/go-offline.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

test.use({
  timezoneId: "UTC",
  locale: "en-US",
  viewport: { width: 1440, height: 900 },
});

const PART = 8;
const STAMP = "2026-01-06T10:00:00.000Z";
const FOLDER = "/files/projects/web-app";

const writable = (extra: Entry[] = []): Entry[] => [
  ...TREE.map((entry) => ({ ...entry, canAddFiles: entry.id === 20 })),
  ...extra,
];

const answer = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    contentType: status < 400 ? "application/json" : "application/problem+json",
    body: JSON.stringify(body),
  });

const refusal = (
  route: Route,
  status: number,
  code: string,
  reason?: string,
) =>
  answer(route, status, {
    ...(reason === undefined ? {} : { reason }),
    type: "about:blank",
    title: code,
    status,
    code,
    retryable: false,
    detail: code,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  });

type Save = { path: string; ifMatch: string | undefined };

async function uploadServer(
  page: Page,
  tree: Entry[],
  options: { maxFileBytes?: number; holdPart?: number; full?: string } = {},
) {
  await filesFixture(page, { tree });
  const seen = { parts: [] as number[], saves: [] as Save[] };
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let size = 0;
  const session = (receivedBytes: number) => ({
    id: uuid(9000),
    state: "pending",
    sha256: "0".repeat(64),
    sizeBytes: size,
    mediaType: "text/plain",
    receivedBytes,
    partCount: Math.ceil(size / PART),
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  await page.route(
    (url) => url.pathname === "/v1/blobs/upload-limits",
    (route) =>
      answer(route, 200, {
        maxFileBytes: options.maxFileBytes ?? 1024,
        partBytes: PART,
        maxAttachmentBytes: options.maxFileBytes ?? 1024,
        maxAttachmentsTotalBytes: 32 * 1024,
      }),
  );
  await page.route(
    (url) => url.pathname === "/v1/blobs/uploads",
    (route) => {
      size = route.request().postDataJSON().sizeBytes;
      return answer(route, 200, session(0));
    },
  );
  await page.route(
    (url) => /^\/v1\/blobs\/uploads\/[^/]+\/parts\/\d+$/.test(url.pathname),
    async (route) => {
      const number = Number(
        new URL(route.request().url()).pathname.split("/").at(-1),
      );
      seen.parts.push(number);
      if (number === options.holdPart && seen.parts.length === number) {
        await held;
      }
      await answer(route, 200, session(Math.min(number * PART, size))).catch(
        () => undefined,
      );
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/complete"),
    (route) =>
      answer(route, 200, {
        id: uuid(9001),
        sha256: "0".repeat(64),
        sizeBytes: size,
        mediaType: "text/plain",
        createdAt: STAMP,
      }),
  );
  await page.route(
    (url) => url.pathname === "/v1/storage/files",
    (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      const { path } = route.request().postDataJSON() as { path: string };
      const ifMatch = route.request().headers()["if-match"];
      seen.saves.push({ path, ifMatch });
      if (options.full !== undefined) {
        return refusal(route, 409, "STORAGE_QUOTA_EXCEEDED", options.full);
      }
      const existing = tree.find((entry) => entry.path === path);
      if (existing !== undefined && ifMatch === undefined) {
        return refusal(route, 428, "PRECONDITION_REQUIRED");
      }
      const name = path.slice(path.lastIndexOf("/") + 1);
      const saved: Entry = existing ?? {
        id: 9100 + seen.saves.length,
        parent: 20,
        path,
        name,
        kind: "file",
        policy: "record",
        mediaType: "text/plain",
        sizeBytes: size,
        updatedAt: STAMP,
      };
      if (existing === undefined) tree.push(saved);
      else existing.version = (existing.version ?? 1) + 1;
      return answer(route, 200, {
        id: uuid(saved.id),
        parentId: uuid(20),
        path,
        name,
        kind: "file",
        policy: "record",
        artifactId: null,
        currentVersionId: uuid(9002),
        revision: 1,
        sha256: "0".repeat(64),
        sizeBytes: size,
        mediaType: "text/plain",
        trashedAt: null,
        restoreParentId: null,
        originalName: null,
        originalFolderPath: null,
        trashedById: null,
        trashedByName: null,
        deletionRequestedAt: null,
        version: saved.version ?? 1,
        updatedAt: STAMP,
      });
    },
  );
  return { seen, release: () => release() };
}

const text = (name: string, content = "twenty bytes of text") => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(content),
});

async function pick(
  page: Page,
  open: () => Promise<void>,
  file: ReturnType<typeof text>,
) {
  const chooser = page.waitForEvent("filechooser");
  await open();
  await (await chooser).setFiles(file);
}

const upload = (page: Page, file: ReturnType<typeof text>) =>
  pick(
    page,
    () => page.getByRole("button", { name: "Upload", exact: true }).click(),
    file,
  );

test("a picked file shows its progress, then takes its row marked Uploaded (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable(), { holdPart: 2 });
  await page.goto(FOLDER);
  await upload(page, text("notes.txt"));
  const list = page.getByRole("list", { name: "Uploads" });
  await expect(list.getByRole("progressbar", { name: "Uploading notes.txt" }))
    .toBeVisible();
  await expect(list.getByText("40%")).toBeVisible();
  await still(page, "files-upload-progress");
  server.release();
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  await still(page, "files-upload-saved");
  expect(server.seen.parts).toEqual([1, 2, 3]);
  expect(server.seen.saves).toEqual([
    { path: "/projects/web-app/notes.txt", ifMatch: undefined },
  ]);
  await expect(page.getByText("Uploaded", { exact: true })).toHaveCount(0, {
    timeout: 8_000,
  });
  await expect(page.getByRole("link", { name: "notes.txt" })).toBeVisible();
});

test.describe("at a phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("an empty folder offers one Upload and no filters (#446)", async ({ page }) => {
    await uploadServer(page, writable().filter((entry) => entry.parent !== 20));
    await page.goto(FOLDER);
    await expect(page.getByText("This folder is empty")).toBeVisible();
    await expect(page.getByText(/Upload files/)).toHaveCount(0);
    await expect(page.getByText("This folder is empty"))
      .toHaveCSS("text-align", "center");
    await expect(page.getByRole("button", { name: "Upload", exact: true }))
      .toHaveCount(1);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    await still(page, "files-upload-empty-folder-phone-width");
  });

  test("a picked file shows its progress above the list (#446)", async ({ page }) => {
    const server = await uploadServer(page, writable(), { holdPart: 2 });
    await page.goto(FOLDER);
    await upload(page, text("notes.txt"));
    const list = page.getByRole("list", { name: "Uploads" });
    await expect(list.getByRole("progressbar", { name: "Uploading notes.txt" }))
      .toBeVisible();
    await still(page, "files-upload-progress-phone-width");
    server.release();
    await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  });
});

test("Cancel takes a file off before it is saved (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable(), { holdPart: 2 });
  await page.goto(FOLDER);
  await upload(page, text("notes.txt"));
  await page.getByRole("button", { name: "Cancel notes.txt" }).click();
  await expect(page.getByRole("list", { name: "Uploads" })).toHaveCount(0);
  server.release();
  expect(server.seen.saves).toEqual([]);
});

test("a name already in the folder asks before it becomes the next version (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await upload(page, text("demo.webm"));
  await expect(page.getByText("A file with this name is already here."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Keep both" })).toBeVisible();
  await still(page, "files-upload-name-taken");
  await page.getByRole("button", { name: "Save as version 3" }).click();
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  expect(server.seen.saves.at(-1)).toEqual({
    path: "/projects/web-app/demo.webm",
    ifMatch: '"v1"',
  });
});

test("Keep both saves under the next free name (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await upload(page, text("demo.webm"));
  await page.getByRole("button", { name: "Keep both" }).click();
  await expect(page.getByRole("link", { name: "demo (2).webm" }))
    .toBeVisible();
  expect(server.seen.saves.at(-1)).toEqual({
    path: "/projects/web-app/demo (2).webm",
    ifMatch: undefined,
  });
});

test("a file over the limit is refused on its row before anything is sent (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable(), { maxFileBytes: 10 });
  await page.goto(FOLDER);
  await upload(page, text("notes.txt"));
  await expect(page.getByText(/This file is larger than 10/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again with notes.txt" }))
    .toHaveCount(0);
  await still(page, "files-upload-too-large");
  await page.getByRole("button", { name: "Remove notes.txt" }).click();
  await expect(page.getByRole("list", { name: "Uploads" })).toHaveCount(0);
  expect(server.seen.parts).toEqual([]);
});

test("an upload pauses offline and finishes by itself (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable(), { holdPart: 2 });
  await page.goto(FOLDER);
  await upload(page, text("notes.txt"));
  await expect(page.getByText("40%")).toBeVisible();
  await goOffline(page);
  await expect(
    page.getByText(
      "Paused: you're offline. It continues when the connection is back.",
    ),
  ).toBeVisible();
  await still(page, "files-upload-paused");
  server.release();
  await page.context().setOffline(false);
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  expect(server.seen.parts).toEqual([1, 2, 2, 3]);
});

const topOf = async (target: Locator): Promise<number> => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no box");
  return box.y;
};

test("dragging files over the list says where they will go", async ({ page }) => {
  await uploadServer(page, writable());
  await page.goto(FOLDER);
  await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["dropped"], "dropped.txt"));
    return transfer;
  });
  const area = page.getByTestId("file-drop-area");
  const table = page.getByRole("table");
  const tableTop = await topOf(table);
  await area.dispatchEvent("dragover", { dataTransfer });
  await expect(
    page.getByRole("status").filter({
      hasText: "Drop to upload to web-app",
    }),
  ).toBeVisible();
  expect(await topOf(table)).toBe(tableTop);
  await page.mouse.move(5, 5);
  await still(page, "files-upload-drag-over");
  await area.dispatchEvent("dragleave");
  await expect(page.getByText("Drop to upload to web-app")).toHaveCount(0);
});

test("a file pasted on the page uploads into the folder", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["pasted"], "pasted.txt"));
    document.body.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }),
    );
  });
  await expect(page.getByRole("link", { name: "pasted.txt" })).toBeVisible();
  expect(server.seen.saves).toEqual([
    { path: "/projects/web-app/pasted.txt", ifMatch: undefined },
  ]);
});

test("files dropped on the list upload into the folder (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["dropped"], "dropped.txt"));
    return transfer;
  });
  const area = page.getByTestId("file-drop-area");
  await area.dispatchEvent("dragover", { dataTransfer });
  await expect(area).toHaveAttribute("data-drop-active", "true");
  await still(page, "files-upload-drop");
  await area.dispatchEvent("drop", { dataTransfer });
  await expect(page.getByRole("link", { name: "dropped.txt" })).toBeVisible();
  expect(server.seen.saves).toEqual([
    { path: "/projects/web-app/dropped.txt", ifMatch: undefined },
  ]);
});

test("a file's toolbar uploads its next version without asking (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(`${FOLDER}?file=${uuid(41)}`);
  const details = page.getByTestId("file-details");
  await still(page, "files-upload-new-version");
  const onPhone = page.viewportSize()!.width < 600;
  await pick(
    page,
    async () => {
      if (onPhone) {
        await details.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("button", { name: "Upload a new version" })
          .click();
      } else {
        await details.getByRole("button", { name: "Upload a new version" })
          .click();
      }
    },
    text("anything.webm"),
  );
  await expect.poll(() => server.seen.saves).toEqual([
    { path: "/projects/web-app/demo.webm", ifMatch: '"v1"' },
  ]);
});

for (
  const [full, line] of [
    [
      "organization",
      "your organization's storage is full. Ask an administrator for more space.",
    ],
    [
      "project",
      "this project's storage is full. Ask an administrator for more space.",
    ],
    [
      "personal",
      "your personal storage is full. Delete files you no longer need to make room.",
    ],
  ] as const
) {
  test(`a refused save says that ${full} storage is full and what to do (#446)`, async ({ page }) => {
    await uploadServer(page, writable(), { full });
    await page.goto(FOLDER);
    await upload(page, text("notes.txt"));
    await expect(page.getByText(`Saving new files is paused: ${line}`))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Try again with notes.txt" }))
      .toBeVisible();
    if (full === "personal") await still(page, "files-upload-personal-full");
  });
}

test("a name over 255 characters saves under a shortened name (#1778)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await upload(page, text(`${"n".repeat(252)}.txt`));
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  const saved = server.seen.saves[0]?.path ?? "";
  const name = saved.slice("/projects/web-app/".length);
  expect(name).toHaveLength(255);
  expect(name.endsWith(".txt")).toBe(true);
  await expect(page.getByRole("button", { name: /^Try again/ })).toHaveCount(0);
});

test("an empty file sends no parts and saves (#446)", async ({ page }) => {
  const server = await uploadServer(page, writable());
  await page.goto(FOLDER);
  await upload(page, text("empty.txt", ""));
  await expect(page.getByText("Uploaded", { exact: true })).toBeVisible();
  expect(server.seen.parts).toEqual([]);
  expect(server.seen.saves).toEqual([
    { path: "/projects/web-app/empty.txt", ifMatch: undefined },
  ]);
});

test("an empty folder says how to add files (#446)", async ({ page }) => {
  await uploadServer(page, writable().filter((entry) => entry.parent !== 20));
  await page.goto(FOLDER);
  await expect(page.getByText("This folder is empty")).toBeVisible();
  await expect(page.getByText(/Upload files/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload", exact: true }))
    .toHaveCount(1);
  await expect(page.getByTestId("files-upload-empty")).toBeVisible();
  await expect(page.getByTestId("files-upload")).toHaveCount(0);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await still(page, "files-upload-empty-folder");
});

const entriesPath = (url: URL) =>
  /^\/v1\/storage\/folders\/[^/]+\/entries$/.test(url.pathname);

const listState = (page: Page, kind: string) =>
  page.locator(`[data-slot="list-state"][data-state-kind="${kind}"]`);

test("a folder list shows the shared loading state while it loads", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(entriesPath, () => undefined);
  await page.goto(FOLDER);
  await expect(page.locator('[data-slot="loading-rows"]')).toBeVisible();
});

test("a folder list shows the shared empty state with Upload as its action", async ({ page }) => {
  await uploadServer(page, writable().filter((entry) => entry.parent !== 20));
  await page.goto(FOLDER);
  await expect(listState(page, "empty")).toBeVisible();
  await expect(
    listState(page, "empty").getByRole("button", {
      name: "Upload",
      exact: true,
    }),
  ).toBeVisible();
});

test("a folder list shows the shared failed state with a retry", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(entriesPath, (route) => refusal(route, 500, "INTERNAL"));
  await page.goto(FOLDER);
  await expect(listState(page, "error")).toBeVisible();
  await expect(
    listState(page, "error").getByRole("button", { name: "Try again" }),
  ).toBeVisible();
});

test("a folder list shows the shared no-access state when forbidden", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(entriesPath, (route) => refusal(route, 403, "FORBIDDEN"));
  await page.goto(FOLDER);
  await expect(listState(page, "no-access")).toBeVisible();
});

const searchPath = (url: URL) => url.pathname === "/v1/files/search";
const versionsPath = (url: URL) =>
  /^\/v1\/storage\/files\/[^/]+\/versions$/.test(url.pathname);
const usesPath = (url: URL) =>
  /^\/v1\/storage\/files\/[^/]+\/uses$/.test(url.pathname);
const SEARCHED = `${FOLDER}?q=plan`;
const PLAN_FILE = `${FOLDER}?file=${uuid(40)}`;

test("search results show the shared loading state while they load", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(searchPath, () => undefined);
  await page.goto(SEARCHED);
  await expect(page.locator('[data-slot="loading-rows"]')).toBeVisible();
});

test("search results show the shared empty state when nothing matches", async ({ page }) => {
  await uploadServer(page, writable());
  await page.goto(`${FOLDER}?q=zzzz`);
  await expect(listState(page, "empty")).toContainText("Nothing matches");
});

test("search results show the shared failed state with a retry", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(searchPath, (route) => refusal(route, 500, "INTERNAL"));
  await page.goto(SEARCHED);
  await expect(listState(page, "error")).toContainText(
    "The search did not run.",
  );
  await expect(
    listState(page, "error").getByRole("button", { name: "Try again" }),
  ).toBeVisible();
});

test("search results show the shared no-access state when forbidden", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(searchPath, (route) => refusal(route, 403, "FORBIDDEN"));
  await page.goto(SEARCHED);
  await expect(listState(page, "no-access")).toBeVisible();
});

test("a file's versions show the shared loading state while they load", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(versionsPath, () => undefined);
  await page.goto(`${PLAN_FILE}&tab=versions`);
  await expect(page.locator('[data-slot="loading-rows"]')).toBeVisible();
});

test("a file's versions show the shared empty state when it has none", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(
    versionsPath,
    (route) => answer(route, 200, { items: [], nextCursor: null }),
  );
  await page.goto(`${PLAN_FILE}&tab=versions`);
  await expect(listState(page, "empty")).toContainText(
    "This file has no saved versions.",
  );
});

test("a file's versions show the shared failed state with a retry", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(versionsPath, (route) => refusal(route, 500, "INTERNAL"));
  await page.goto(`${PLAN_FILE}&tab=versions`);
  await expect(listState(page, "error")).toContainText(
    "The details did not load.",
  );
  await expect(
    listState(page, "error").getByRole("button", { name: "Try again" }),
  ).toBeVisible();
});

test("a file's versions show the shared no-access state when forbidden", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(versionsPath, (route) => refusal(route, 403, "FORBIDDEN"));
  await page.goto(`${PLAN_FILE}&tab=versions`);
  await expect(listState(page, "no-access")).toBeVisible();
});

test("a file's uses show the shared failed state with a retry", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(usesPath, (route) => refusal(route, 500, "INTERNAL"));
  await page.goto(`${PLAN_FILE}&tab=uses`);
  await expect(listState(page, "error")).toContainText(
    "The details did not load.",
  );
});

test("a file's uses show the shared loading state while they load", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(usesPath, () => undefined);
  await page.goto(`${PLAN_FILE}&tab=uses`);
  await expect(page.locator('[data-slot="loading-rows"]')).toBeVisible();
});

test("a file's uses show the shared no-access state when forbidden", async ({ page }) => {
  await uploadServer(page, writable());
  await page.route(usesPath, (route) => refusal(route, 403, "FORBIDDEN"));
  await page.goto(`${PLAN_FILE}&tab=uses`);
  await expect(listState(page, "no-access")).toBeVisible();
});

test("search hits and Library rows are wrapped, not cut, at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await uploadServer(page, writable());
  const cutNames = (selector: string) =>
    page.locator(selector).evaluateAll((names) =>
      names.filter((name) => name.scrollWidth > name.clientWidth).length
    );
  await page.goto(SEARCHED);
  await expect(page.getByTestId("files-results")).toBeVisible();
  expect(await cutNames('[data-hit-path] [data-name="true"]')).toBe(0);
  await page.goto("/files/library/workflows");
  await expect(page.getByRole("link", { name: "Ship a change" })).toBeVisible();
  expect(await cutNames('[data-slot="data-table"] [data-name="true"]')).toBe(0);
});

for (const width of [1440, 390]) {
  test(`no file row text is cut at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await uploadServer(page, writable());
    await page.goto(FOLDER);
    await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
    const cut = await page.getByTestId("files-page").locator(
      '[data-entry-id] [data-name="true"]',
    ).evaluateAll((names) =>
      names.filter((name) => name.scrollWidth > name.clientWidth).length
    );
    expect(cut).toBe(0);
  });
}

test("a folder the person cannot add to offers no Upload (#446)", async ({ page }) => {
  await uploadServer(page, [...TREE]);
  await page.goto(FOLDER);
  await expect(page.getByRole("link", { name: "demo.webm" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload", exact: true }))
    .toHaveCount(0);
});

test("on a phone a folder page names the folder Upload saves into (#446)", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 600);
  await uploadServer(page, writable());
  await page.goto(FOLDER);
  const back = page.getByRole("link", { name: "Projects", exact: true });
  const title = page.getByRole("heading", { name: "web-app", level: 1 });
  const button = page.getByRole("button", { name: "Upload", exact: true });
  await expect(button).toBeVisible();
  const top = async (target: typeof title) => (await target.boundingBox())!.y;
  expect(await top(back)).toBeLessThan(await top(title));
  expect(await top(title)).toBeLessThan(await top(button));
  const buttonWidth = (await button.boundingBox())!.width;
  const titleBox = (await title.boundingBox())!;
  expect(buttonWidth).toBeGreaterThan(page.viewportSize()!.width * 0.8);
  expect(titleBox.x).toBeLessThan((await button.boundingBox())!.x + 1);
  await expect(page.getByText("Everything tasks produced")).toHaveCount(0);
  await still(page, "files-upload-folder-title");
});
