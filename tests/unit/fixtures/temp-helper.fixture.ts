import { test } from "node:test";
import { chmodSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  makeTempDir,
  makeTempDirSync,
  makeTempFile,
  makeTempFileSync,
} from "../../helpers/temp.ts";

test("every helper call makes something the process can use", async () => {
  const locked = await makeTempDir({ prefix: "helper-locked-" });
  writeFileSync(join(locked, "kept"), "");
  chmodSync(locked, 0o000);
  const nested = makeTempDirSync({ prefix: "helper-dir-" });
  const files = [
    await makeTempFile({ dir: nested, suffix: ".zip" }),
    makeTempFileSync({ prefix: "helper-file-" }),
  ];
  writeFileSync(
    process.env.BAKERY_FIXTURE_OUT!,
    JSON.stringify({
      paths: [locked, nested, ...files],
      fileModes: files.map((path) => statSync(path).mode & 0o777),
    }),
  );
});
