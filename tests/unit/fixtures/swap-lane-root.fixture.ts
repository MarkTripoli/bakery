// Run only by the temp hygiene rail (it is not a *_test.ts file, so no lane
// collects it): replaces the lane's own temp root with a symlink to a directory
// beside it, as a hostile or broken test could. The rail then expects the
// runner's sweep to report the swap, never follow the link, and fail a strict run.
import { test } from "node:test";
import { dirname } from "node:path";
import process from "node:process";
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";

test("swaps the lane root for a symlink to a directory beside it", () => {
  const root = process.env.TMPDIR!;
  const target = `${dirname(root)}/swap-target`;
  mkdirSync(target);
  writeFileSync(`${target}/keep`, "keep");
  rmSync(root, { recursive: true });
  symlinkSync(target, root);
});
