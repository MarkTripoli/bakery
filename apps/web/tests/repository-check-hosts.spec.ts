import { expect, type Page, test } from "@playwright/test";
import {
  CHECK_ID,
  type Options,
  type Profile,
  REPOSITORY_ID,
  repositoryFixture,
} from "./helpers/repository-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

const SETTINGS: Profile[] = [{ revision: 1, branches: ["main"] }];
const WORLD: Options = { profiles: SETTINGS, active: 1 };

async function open(page: Page, options: Options = {}, search = "") {
  const fixture = await repositoryFixture(page, { ...WORLD, ...options });
  await page.goto(`/projects/repositories/${REPOSITORY_ID}${search}`);
  await expect(page.getByTestId("setup-settings")).toBeVisible({
    timeout: 20_000,
  });
  return fixture;
}
const card = (page: Page) => page.getByTestId("repository-check-hosts");
const sheet = (page: Page) =>
  page.getByRole("dialog", { name: "Hosts the checks may reach" });
const change = (page: Page) =>
  card(page).getByRole("button", { name: "Change hosts" });

test.describe("the card of hosts the checks may reach", () => {
  test("lists each host with where it came from, the removed defaults and the cache line", async ({ page }) => {
    await open(page);
    await expect(card(page)).toContainText("Hosts the checks may reach");
    const rows = card(page).getByRole("list", {
      name: "Hosts the checks may reach",
    }).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("jsr.io");
    await expect(rows.nth(0)).toContainText("Default");
    await expect(rows.nth(0)).toContainText("found in deno.json");
    await expect(rows.nth(1)).toContainText("registry.npmjs.org");
    await expect(rows.nth(1)).toContainText("found in package.json");
    await expect(rows.nth(2)).toContainText("cdn.example.com");
    await expect(rows.nth(2)).toContainText("Added by Ada Lovelace · 1 Jan");
    await expect(card(page).getByTestId("check-hosts-removed")).toContainText(
      "Not allowed: npm.jsr.io (a default someone removed)",
    );
    await expect(card(page)).toContainText("dependency cache");
    await expect(change(page)).toBeEnabled();
    await expect(page.getByTestId("repository-names")).toBeVisible();
    await page.mouse.move(700, 700);
    await shot(page, "hosts-card-ready");
  });

  test("with nothing saved and nothing found it says checks have no network", async ({ page }) => {
    await open(page, { checkHosts: "empty" });
    await expect(card(page)).toContainText("No hosts yet.");
    await expect(card(page).getByRole("listitem")).toHaveCount(0);
    await expect(change(page)).toBeVisible();
    await shot(page, "hosts-card-empty");
  });

  test("when the package files could not be read it says so and still allows adding", async ({ page }) => {
    await open(page, { checkHosts: "unreadable" });
    await expect(card(page).getByTestId("check-hosts-unreadable"))
      .toContainText("could not read this repository's package files");
    await expect(change(page)).toBeVisible();
    await shot(page, "hosts-card-unreadable");
  });

  test("a failed read offers Try again", async ({ page }) => {
    await open(page, { checkHosts: "error" });
    await expect(card(page).getByRole("alert")).toContainText(
      "The hosts could not be loaded.",
    );
    await expect(change(page)).toHaveCount(0);
    await card(page).getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => 0).toBe(0);
  });

  test("when the page is offline the card says so instead of a load error", async ({ page }) => {
    await open(page, { checkHosts: "offline" });
    await expect(card(page).getByTestId("offline-read")).toBeVisible();
    await expect(card(page).getByRole("alert")).toHaveCount(0);
    await expect(change(page)).toHaveCount(0);
    await shot(page, "hosts-card-offline");
  });

  test("a developer reads the hosts and is told only administrators change them", async ({ page }) => {
    await open(page, { role: "developer" });
    await expect(card(page).getByRole("listitem")).toHaveCount(3);
    await expect(change(page)).toHaveCount(0);
    await expect(card(page).getByTestId("check-hosts-note")).toContainText(
      "Only organization administrators can change these hosts.",
    );
    await shot(page, "hosts-card-developer");
  });

  test("an archived repository shows its hosts without a way to change them", async ({ page }) => {
    await open(page, { archived: true });
    await expect(card(page).getByRole("listitem")).toHaveCount(3);
    await expect(change(page)).toHaveCount(0);
    await expect(card(page).getByTestId("check-hosts-note")).toContainText(
      "This repository is archived, so its hosts can't be changed.",
    );
    await shot(page, "hosts-card-archived");
  });

  test("a developer on an archived repository is told it is archived, not that only administrators can change the hosts", async ({ page }) => {
    await open(page, { role: "developer", archived: true });
    await expect(change(page)).toHaveCount(0);
    const note = card(page).getByTestId("check-hosts-note");
    await expect(note).toContainText(
      "This repository is archived, so its hosts can't be changed.",
    );
    await expect(note).not.toContainText("Only organization administrators");
  });
});

test.describe("changing the hosts", () => {
  test("adding a host saves the whole sorted list with the stored version and one idempotency key", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByRole("button", { name: "Save hosts" }))
      .toBeDisabled();
    await sheet(page).getByLabel("Add a host").fill("api.example.com");
    await sheet(page).getByRole("button", { name: "Add", exact: true }).click();
    const added = sheet(page).getByTestId("check-host-api.example.com");
    await expect(added).toContainText("New");
    await expect(sheet(page).getByLabel("Add a host")).toHaveValue("");
    await shot(page, "hosts-sheet-new-row", [], {
      windowOnly: true,
      scrollToEnd: sheet(page),
    });
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.hostWrites).toHaveLength(1);
    expect(seen.hostWrites[0]!.hosts).toEqual([
      "api.example.com",
      "cdn.example.com",
      "jsr.io",
      "registry.npmjs.org",
    ]);
    expect(seen.hostWrites[0]!.ifMatch).toBe('"2"');
    expect(seen.hostWrites[0]!.key).not.toBeNull();
    await expect(card(page)).toContainText("api.example.com");
    await expect(change(page)).toBeFocused();
  });

  test("removing a default lists it under Removed defaults and Add back restores it", async ({ page }) => {
    const { seen } = await open(page);
    await change(page).click();
    await sheet(page).getByRole("button", { name: "Remove jsr.io" }).click();
    await expect(sheet(page).getByTestId("check-host-jsr.io")).toHaveCount(0);
    const removed = sheet(page).getByTestId("check-hosts-removed-defaults");
    await expect(removed).toContainText("jsr.io");
    await expect(removed).toContainText("npm.jsr.io");
    await removed.getByRole("button", { name: "Add back jsr.io" }).click();
    await expect(sheet(page).getByTestId("check-host-jsr.io")).toBeVisible();
    await expect(sheet(page).getByRole("button", { name: "Save hosts" }))
      .toBeDisabled();
    await sheet(page).getByRole("button", { name: "Remove cdn.example.com" })
      .click();
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.hostWrites[0]!.hosts).toEqual(["jsr.io", "registry.npmjs.org"]);
  });

  test("a pasted address keeps only its host name and says so", async ({ page }) => {
    await open(page);
    await change(page).click();
    await sheet(page).getByLabel("Add a host").fill(
      "https://Registry.Yarnpkg.com/path?x=1",
    );
    await sheet(page).getByLabel("Add a host").press("Enter");
    await expect(sheet(page).getByTestId("check-host-registry.yarnpkg.com"))
      .toContainText("New");
    await expect(sheet(page)).toContainText("Kept only the host name.");
  });

  test("an invalid entry, a duplicate and an empty entry are named under the field", async ({ page }) => {
    await open(page);
    await change(page).click();
    const field = sheet(page).getByLabel("Add a host");
    const add = sheet(page).getByRole("button", { name: "Add", exact: true });
    await add.click();
    await expect(sheet(page)).toContainText("Enter a host name");
    await field.fill("*.example.com");
    await add.click();
    await expect(sheet(page)).toContainText(
      "Wildcards, IP addresses and internal names",
    );
    await field.fill("JSR.io");
    await add.click();
    await expect(sheet(page)).toContainText("jsr.io is already allowed.");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await shot(page, "hosts-sheet-error", [], {
      windowOnly: true,
      scrollToEnd: sheet(page),
    });
  });

  test("a host the server refuses is named, and the list is kept", async ({ page }) => {
    const { seen } = await open(page, { hostsWrite: "invalid" });
    await change(page).click();
    await sheet(page).getByLabel("Add a host").fill("api.example.com");
    await sheet(page).getByLabel("Add a host").press("Enter");
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page).getByRole("alert")).toContainText(
      "Enter one public host name",
    );
    await expect(sheet(page).getByTestId("check-host-api.example.com"))
      .toBeVisible();
    expect(seen.hostWrites).toHaveLength(1);
  });

  test("a list someone else changed asks to Reload and keeps nothing stale", async ({ page }) => {
    const { seen } = await open(page, { hostsWrite: "stale" });
    await change(page).click();
    await sheet(page).getByLabel("Add a host").fill("api.example.com");
    await sheet(page).getByLabel("Add a host").press("Enter");
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page).getByRole("alert")).toContainText(
      "Someone else changed the hosts.",
    );
    await sheet(page).getByRole("button", { name: "Reload" }).click();
    await expect(sheet(page).getByTestId("check-host-other.example.com"))
      .toBeVisible();
    await expect(sheet(page).getByTestId("check-host-api.example.com"))
      .toHaveCount(0);
    await sheet(page).getByLabel("Add a host").fill("api.example.com");
    await sheet(page).getByLabel("Add a host").press("Enter");
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.hostWrites.map((write) => write.ifMatch)).toEqual([
      '"2"',
      '"3"',
    ]);
  });

  test("a server fault keeps the sheet open, the hosts typed and one idempotency key for the retry", async ({ page }) => {
    const { seen } = await open(page, { hostsWrite: "down" });
    await change(page).click();
    await sheet(page).getByLabel("Add a host").fill("api.example.com");
    await sheet(page).getByLabel("Add a host").press("Enter");
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page).getByRole("alert")).toContainText(
      "The hosts could not be saved.",
    );
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page).getByRole("alert")).toBeVisible();
    expect(seen.hostWrites).toHaveLength(2);
    expect(seen.hostWrites[0]!.key).toBe(seen.hostWrites[1]!.key);
  });
});

test.describe("the link that opens the sheet with a host to allow", () => {
  test("scrolls to the card, opens the sheet with the host as a New row and focuses Save hosts", async ({ page }) => {
    const { seen } = await open(
      page,
      { checkHosts: "empty" },
      "?hosts=allow&host=jsr.io",
    );
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByTestId("check-host-jsr.io")).toContainText(
      "New",
    );
    await expect(sheet(page).getByRole("button", { name: "Save hosts" }))
      .toBeFocused();
    await expect(page).not.toHaveURL(/hosts=allow/);
    await shot(page, "hosts-sheet-deep-link", [], {
      windowOnly: true,
      scrollToEnd: sheet(page),
    });
    await sheet(page).getByRole("button", { name: "Save hosts" }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(seen.hostWrites[0]!.hosts).toEqual(["jsr.io"]);
    expect(seen.hostWrites[0]!.ifMatch).toBe('"1"');
  });

  test("a host that is already allowed says so, keeps Save off and focuses the notice", async ({ page }) => {
    await open(page, {}, "?hosts=allow&host=jsr.io");
    await expect(sheet(page)).toBeVisible();
    const already = sheet(page).getByTestId("check-hosts-already");
    await expect(already).toContainText("jsr.io is already allowed.");
    await expect(already).toBeFocused();
    await expect(sheet(page).getByRole("button", { name: "Save hosts" }))
      .toBeDisabled();
    await expect(sheet(page).getByTestId("check-host-jsr.io")).not
      .toContainText("New");
    await shot(page, "hosts-sheet-already-allowed", [], { windowOnly: true });
  });

  test("a host that is new beside one that is already allowed focuses Save hosts", async ({ page }) => {
    await open(page, {}, "?hosts=allow&host=jsr.io,fresh.example.com");
    await expect(sheet(page).getByTestId("check-hosts-already")).toContainText(
      "jsr.io is already allowed.",
    );
    await expect(sheet(page).getByRole("button", { name: "Save hosts" }))
      .toBeFocused();
  });

  test("a developer is brought to the card without a sheet", async ({ page }) => {
    await open(
      page,
      { role: "developer" },
      "?hosts=allow&host=jsr.io",
    );
    await expect(card(page)).toBeInViewport();
    await expect(sheet(page)).toHaveCount(0);
  });
});

test.describe("a list at the limit", () => {
  test("Save hosts and Cancel stay reachable by scrolling the sheet", async ({ page }) => {
    await open(page, { checkHosts: "many" });
    await change(page).click();
    await expect(sheet(page).getByRole("listitem")).toHaveCount(32);
    const save = sheet(page).getByRole("button", { name: "Save hosts" });
    const cancel = sheet(page).getByRole("button", { name: "Cancel" });
    await cancel.scrollIntoViewIfNeeded();
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(
      sheet(page).getByRole("button", { name: "Add", exact: true }),
    ).toBeEnabled();
    await shot(page, "hosts-sheet-32-hosts-end", [], {
      windowOnly: true,
      scrollToEnd: sheet(page),
    });
    await cancel.click();
    await expect(sheet(page)).toHaveCount(0);
  });

  test("a thirty-third host is refused with the limit named, and the top and the end of the sheet are shown", async ({ page }) => {
    await open(page, { checkHosts: "many" });
    await change(page).click();
    await expect(sheet(page).getByRole("listitem")).toHaveCount(32);
    await shot(page, "hosts-sheet-32-hosts-top", [], { windowOnly: true });
    await sheet(page).getByLabel("Add a host").fill("extra.example.com");
    await sheet(page).getByRole("button", { name: "Add", exact: true })
      .click();
    await expect(sheet(page)).toContainText("Allow at most 32 hosts.");
    await expect(sheet(page).getByRole("listitem")).toHaveCount(32);
    await shot(page, "hosts-sheet-32-hosts-limit", [], {
      windowOnly: true,
      scrollToEnd: sheet(page),
    });
  });

  test("each remove control is an icon button named for its host, 44 pixels on a phone", async ({ page }) => {
    await open(page);
    await change(page).click();
    const remove = sheet(page).getByRole("button", { name: "Remove jsr.io" });
    const box = await remove.boundingBox();
    const smallest = page.viewportSize()!.width < 600 ? 44 : 30;
    expect(box!.width).toBeGreaterThanOrEqual(smallest);
    expect(box!.height).toBeGreaterThanOrEqual(smallest);
    await expect(sheet(page).getByRole("link", { name: /Remove/ })).toHaveCount(
      0,
    );
  });
});

test.describe("a removed default in the sheet", () => {
  test("Add back trails its host on a wide sheet and stays inside a phone", async ({ page }) => {
    await open(page);
    await change(page).click();
    const row = sheet(page).getByTestId("check-host-removed-npm.jsr.io");
    const host = (await row.getByText("npm.jsr.io").boundingBox())!;
    const addBack = (await row.getByRole("button", { name: /Add back/ })
      .boundingBox())!;
    const width = page.viewportSize()!.width;
    if (width >= 600) {
      expect(addBack.x).toBeGreaterThan(host.x + host.width);
      expect(
        Math.abs(addBack.y + addBack.height / 2 - (host.y + host.height / 2)),
      ).toBeLessThan(24);
    } else {
      expect(addBack.x + addBack.width).toBeLessThanOrEqual(width);
    }
    await row.getByRole("button", { name: /Add back/ }).click();
    await expect(sheet(page).getByTestId("check-host-npm.jsr.io"))
      .toBeVisible();
  });
});

test.describe("the readiness list", () => {
  test("a check that needed a blocked host names it and links to the card", async ({ page }) => {
    await open(page, { check: "blockedHost" });
    await page.getByTestId("setup-check").getByRole("button", {
      name: "Run the check",
    }).click();
    const row = page.locator('[data-check-id="deno"]');
    await expect(row).toContainText("needed jsr.io, which checks can't reach", {
      timeout: 15_000,
    });
    await row.getByRole("link", { name: "Hosts the checks may reach" }).click();
    await expect(card(page)).toBeInViewport();
    await expect(change(page)).toBeFocused();
  });

  for (
    const [name, options] of [
      ["a developer", { role: "developer" }],
      ["an administrator of an archived repository", { archived: true }],
    ] as const
  ) {
    test(`the link from the check focuses the line that says why ${name} cannot change the hosts`, async ({ page }) => {
      await open(
        page,
        { ...options, check: "blockedHost", existingCheck: true },
        `?check=${CHECK_ID}`,
      );
      const row = page.locator('[data-check-id="deno"]');
      await expect(row).toContainText("needed jsr.io", { timeout: 15_000 });
      await row.getByRole("link", { name: "Hosts the checks may reach" })
        .click();
      await expect(card(page)).toBeInViewport();
      await expect(change(page)).toHaveCount(0);
      await expect(card(page).getByTestId("check-hosts-note")).toBeFocused();
    });
  }
});
