import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  changesVisibleUi,
  collectStills,
  STILL_VIEWPORTS,
  stillsCoverAllFour,
  stillsEnvironment,
  stillViewportsOf,
  stillsReport,
} from "../../apps/worker/src/browser-stills.ts";
import { RepositoryStillsSettingsSchema } from "../../packages/contracts/src/repository-profile-config.ts";

test("only visible web source counts as a UI change", () => {
  assert(
    changesVisibleUi(["apps/web/src/pages/task-delivery/DeliverySection.tsx"]),
  );
  assert(changesVisibleUi(["README.md", "apps/web/src/styles/app.css"]));
  assert(!changesVisibleUi(["apps/server/src/main.ts", "docs/a.md"]));
  assert(!changesVisibleUi(["apps/web/tests/shell.spec.ts"]));
  assert(!changesVisibleUi(["apps/web/src/a/b.test.tsx"]));
  assert(!changesVisibleUi(["apps/web/src/a/b.stories.tsx"]));
  assert(!changesVisibleUi(["apps/web/src/env.d.ts"]));
  assert(!changesVisibleUi([]));
});

test("the viewports are the ones the task names", () => {
  assertEquals(STILL_VIEWPORTS.desktop, { width: 1440, height: 900 });
  assertEquals(STILL_VIEWPORTS.phone, { width: 390, height: 844 });
});

test("a repository can turn stills off or change their viewports", () => {
  assertEquals(stillViewportsOf(undefined), STILL_VIEWPORTS);
  assertEquals(stillViewportsOf({ enabled: false }), null);
  const viewports = stillViewportsOf({
    enabled: true,
    phone: { width: 412, height: 915 },
  })!;
  assertEquals(viewports.phone, { width: 412, height: 915 });
  assertEquals(viewports.desktop, STILL_VIEWPORTS.desktop);
  assertEquals(stillsEnvironment("/s", viewports), {
    BAKERY_STILLS_DIR: "/s",
    BAKERY_STILLS_DESKTOP_VIEWPORT: "1440x900",
    BAKERY_STILLS_PHONE_VIEWPORT: "412x915",
  });
});

test("the profile accepts stills settings and keeps phone and desktop apart", () => {
  assert(RepositoryStillsSettingsSchema.safeParse({ enabled: false }).success);
  assert(
    RepositoryStillsSettingsSchema.safeParse({
      enabled: true,
      desktop: { width: 1280, height: 800 },
      phone: { width: 360, height: 780 },
    }).success,
  );
  assert(
    !RepositoryStillsSettingsSchema.safeParse({
      enabled: true,
      phone: { width: 1024, height: 768 },
    }).success,
  );
  assert(
    !RepositoryStillsSettingsSchema.safeParse({
      enabled: true,
      desktop: { width: 600, height: 800 },
    }).success,
  );
  assert(!RepositoryStillsSettingsSchema.safeParse({}).success);
});

test("collectStills lists still PNGs with digests and ignores the rest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stills-"));
  try {
    for (
      const file of [
        "x-desktop-light.png",
        "x-desktop-dark.png",
        "x-phone-light.png",
        "x-phone-dark.png",
        "notes.txt",
        "x-tablet-light.png",
      ]
    ) await writeFile(join(directory, file), "png");
    await writeFile(join(directory, "empty-phone-dark.png"), "");
    const stills = await collectStills(directory);
    assertEquals(stills.length, 4);
    assert(stillsCoverAllFour(stills));
    assertEquals(stills[0]!.sha256.length, 64);
    assert(!stillsCoverAllFour(stills.slice(1)));
    const head = "a".repeat(40);
    assert(stillsReport(head, stills).includes(`captured 4 stills at ${head}`));
    assert(stillsReport(head, []).includes("no still was captured"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a missing directory has no stills", async () => {
  assertEquals((await collectStills("/nonexistent/stills-dir")).length, 0);
});
