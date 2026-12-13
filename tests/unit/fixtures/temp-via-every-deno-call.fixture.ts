import { test } from "node:test";
import { join } from "node:path";
import { mkdir, writeFile, chmod } from "node:fs/promises";
import {
  makeTempDir,
  makeTempDirSync,
  makeTempFile,
  makeTempFileSync,
} from "../../helpers/temp.ts";

test("makes temp paths through every temp helper call and keeps none of them tidy", async () => {
  const a = await makeTempDir({ prefix: "bakery-fixture-async-dir-" });
  const b = makeTempDirSync({ prefix: "bakery-fixture-sync-dir-" });
  await makeTempFile({ prefix: "bakery-fixture-async-file-" });
  makeTempFileSync({ prefix: "bakery-fixture-sync-file-" });
  await mkdir(join(a, "locked"));
  await writeFile(join(a, "locked", "inside"), "x");
  await chmod(join(a, "locked"), 0o000);
  await writeFile(join(b, "plain"), "x");
});
