import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a test can remove its own temp dir in its own unload handler", () => {
  const dir = mkdtempSync(join(tmpdir(), "bakery-fixture-own-unload-"));
  globalThis.addEventListener("unload", () => {
    rmSync(dir, { recursive: true });
  });
});
