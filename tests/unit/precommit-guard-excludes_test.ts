import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { isExcluded } from "../../scripts/ci/precommit-guard.ts";
import { readFile } from "node:fs/promises";

test("directory entry excludes nested files", () => {
  const excludes = ["docs/x/"];
  assertEquals(isExcluded("docs/x/file.ts", excludes), true);
  assertEquals(isExcluded("docs/x/deep/er/file.jsx", excludes), true);
  assertEquals(isExcluded("./docs/x/file.ts", excludes), true);
});

test("exact entry excludes that file only", () => {
  const excludes = ["apps/web/public/theme-bootstrap.js"];
  assertEquals(
    isExcluded("apps/web/public/theme-bootstrap.js", excludes),
    true,
  );
  assertEquals(isExcluded("apps/web/public/other.js", excludes), false);
  assertEquals(
    isExcluded("apps/web/public/theme-bootstrap.js.bak", excludes),
    false,
  );
});

test("entry without slash also matches as a directory prefix", () => {
  assertEquals(isExcluded("docs/x/file.ts", ["docs/x"]), true);
  assertEquals(isExcluded("docs/xy/file.ts", ["docs/x"]), false);
});

test("directory entry does not match a sibling sharing the prefix", () => {
  assertEquals(isExcluded("docs/xy/file.ts", ["docs/x/"]), false);
});

test("non-excluded paths are kept", () => {
  assertEquals(isExcluded("scripts/a.ts", ["docs/x/", "b.js"]), false);
  assertEquals(isExcluded("scripts/a.ts", []), false);
});

test("dprint.json excludes paper-source files and keeps the guard", async () => {
  const config = JSON.parse(
    await readFile(new URL("../../dprint.json", import.meta.url), "utf8"),
  ) as { excludes: string[] };
  const excludes = config.excludes;
  assertEquals(
    isExcluded(
      "docs/technical-design/enterprise-mocks/paper-source/a.jsx",
      excludes,
    ),
    true,
  );
  assertEquals(isExcluded("scripts/ci/precommit-guard.ts", excludes), false);
});
