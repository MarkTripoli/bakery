import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../../scripts/ci/ensure-postgres-client.sh", import.meta.url),
  "utf8",
);

function lines(pattern: RegExp): string[] {
  return script.split("\n").filter((line) => pattern.test(line));
}

test("the psql client install retries the signing key download", () => {
  const downloads = lines(/\bcurl\b.*https:/);
  assertEquals(downloads.length, 1);
  for (const download of downloads) {
    assert(/--retry \d+/.test(download), download);
    assert(download.includes("--retry-all-errors"), download);
  }
});

test("every apt-get call in the psql client install retries its fetches", () => {
  const calls = lines(/^\s*apt-get /);
  assert(calls.length >= 3);
  for (const call of calls) {
    assert(call.includes('"${apt_retry[@]}"'), call);
  }
  assert(script.includes("apt_retry=(-o Acquire::Retries=5)"));
});
