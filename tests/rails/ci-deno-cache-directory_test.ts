import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installedDenoCacheDirectory } from "../../scripts/ci/deno-cache-directory.ts";
import { assertEquals } from "../helpers/assert.ts";

async function pathWithDeno(script: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-deno-cache-"));
  const executable = join(directory, "deno");
  await writeFile(executable, `#!/bin/sh\n${script}\n`);
  await chmod(executable, 0o755);
  return directory;
}

test("a PATH with no deno gives no cache directory", () => {
  assertEquals(installedDenoCacheDirectory(""), undefined);
});

test("the cache directory is the one deno info reports", async () => {
  const directory = await pathWithDeno(
    `echo '{"denoDir":"/var/cache/deno-here"}'`,
  );
  try {
    assertEquals(
      installedDenoCacheDirectory(directory),
      "/var/cache/deno-here",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a deno that fails gives no cache directory", async () => {
  const directory = await pathWithDeno("exit 3");
  try {
    assertEquals(installedDenoCacheDirectory(directory), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
