import { assert, assertEquals } from "../helpers/assert.ts";
import { stat, readdir, rm } from "node:fs/promises";
import { rmSync } from "node:fs";
import {
  makeTempDir,
  makeTempFile,
  makeTempFileSync,
} from "../helpers/temp.ts";
import { test } from "node:test";

test("a temp file is one file in the named directory and removing it leaves the directory empty", async () => {
  const dir = await makeTempDir();
  try {
    const path = await makeTempFile({ dir, suffix: ".zip" });
    assert(path.startsWith(`${dir}/`));
    assert(path.endsWith(".zip"));
    assertEquals(path.slice(dir.length + 1).includes("/"), false);
    assert((await stat(path)).isFile());
    await rm(path);
    const left: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      left.push(entry.name);
    }
    assertEquals(left, []);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a synchronous temp file honours its prefix and directory the same way", async () => {
  const dir = await makeTempDir();
  try {
    const path = makeTempFileSync({ dir, prefix: "probe-" });
    assert(path.startsWith(`${dir}/probe-`));
    assert((await stat(path)).isFile());
    rmSync(path);
    const left: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      left.push(entry.name);
    }
    assertEquals(left, []);
  } finally {
    await rm(dir, { recursive: true });
  }
});
