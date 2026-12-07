import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { pageSkeletonVariantFor } from "../../apps/web/src/shell/page-skeleton-variant.ts";

const cases: ReadonlyArray<readonly [string, string]> = [
  ["/tasks", "table"],
  ["/issues", "table"],
  ["/machines", "table"],
  ["/library", "table"],
  ["/library/skills/add", "table"],
  ["/machines/new", "table"],
  ["/issues/batches", "table"],
  ["/", "table"],
  ["/machines/m-1", "detail"],
  ["/machines/m-1/accounts", "detail"],
  ["/issues/i-1", "detail"],
  ["/library/skills/s-1", "detail"],
  ["/library/workflows/w-1/edit", "detail"],
  ["/files/versions/v-1", "detail"],
  ["/tasks/t-1", "task"],
  ["/tasks/t-1/coordination", "task"],
  ["/tasks/new", "table"],
  ["/settings", "settings"],
  ["/settings/security/passkeys", "settings"],
  ["/organization/settings", "settings"],
  ["/installation/backups", "settings"],
];

for (const [path, variant] of cases) {
  test(`${path} waits as a ${variant} skeleton`, () => {
    assertEquals(pageSkeletonVariantFor(path), variant);
  });
}
