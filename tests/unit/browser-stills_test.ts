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
  stillsReport,
} from "../../apps/worker/src/browser-stills.ts";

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
