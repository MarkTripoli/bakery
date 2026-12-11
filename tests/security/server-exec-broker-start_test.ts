import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeBinary } from "../helpers/exec-broker.ts";

test("run-main.sh exits 70 when the broker cannot start", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-broker-fail-"));
  try {
    const fake = join(scratch, "node");
    spawnSync("/bin/sh", [
      "-c",
      `printf '#!/bin/sh\\nexit 1\\n' > '${fake}' && chmod 700 '${fake}'`,
    ]);
    const run = spawnSync("/usr/bin/bash", [
      new URL("../../apps/server/scripts/run-main.sh", import.meta.url)
        .pathname,
    ], {
      cwd: new URL("../../apps/server/", import.meta.url).pathname,
      env: { PATH: `${scratch}:/usr/bin:/bin`, TMPDIR: scratch },
      encoding: "utf8",
    });
    assertEquals(run.status, 70, run.stderr);
    assert(nodeBinary().length > 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
