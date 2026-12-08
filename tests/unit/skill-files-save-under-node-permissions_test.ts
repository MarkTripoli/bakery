import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertEquals } from "../helpers/assert.ts";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const fixture = fileURLToPath(
  new URL("../fixtures/skill-store-under-node-permissions.ts", import.meta.url),
);

test("a server running with Node permissions saves and recovers skill files", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bakery-skills-")));
  try {
    const child = spawnSync(process.execPath, [
      "--permission",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      `--allow-fs-read=${repository}`,
      `--allow-fs-read=${root}`,
      `--allow-fs-write=${root}`,
      fixture,
      root,
    ], { encoding: "utf8" });
    assertEquals(child.status, 0, child.stderr);
    assertEquals(child.stdout, "saved under node permissions\n".repeat(2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
