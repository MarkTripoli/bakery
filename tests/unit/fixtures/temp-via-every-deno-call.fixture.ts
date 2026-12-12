// Run only by the temp hygiene rail (it is not a *_test.ts file, so no lane
// collects it): makes temp paths with all four Deno calls, one of them locked,
// and removes none. The rail then expects the lane to leave nothing behind.
import { test } from "node:test";
import { join } from "node:path";
import { mkdir, writeFile, chmod } from "node:fs/promises";

test("makes temp paths through every Deno call and keeps none of them tidy", async () => {
  const a = await Deno.makeTempDir({ prefix: "bakery-fixture-async-dir-" });
  const b = Deno.makeTempDirSync({ prefix: "bakery-fixture-sync-dir-" });
  await Deno.makeTempFile({ prefix: "bakery-fixture-async-file-" });
  Deno.makeTempFileSync({ prefix: "bakery-fixture-sync-file-" });
  await mkdir(join(a, "locked"));
  await writeFile(join(a, "locked", "inside"), "x");
  await chmod(join(a, "locked"), 0o000);
  await writeFile(join(b, "plain"), "x");
});
