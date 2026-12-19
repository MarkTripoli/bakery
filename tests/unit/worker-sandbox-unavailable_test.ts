import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  workerSandboxCommand,
  WORKER_NODE_MAJOR,
  WORKER_NODE_PATH,
} from "../../apps/web/src/pages/machine-wizard.ts";

const runWorker = new URL(
  "../../apps/worker/scripts/run-worker.sh",
  import.meta.url,
).pathname;

function runWith(restriction: string, bwrap: string) {
  return spawnSync("/bin/bash", [runWorker, "--print-plan"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: tmpdir(),
      BAKERY_WORKER_USERNS_RESTRICTION: restriction,
      BAKERY_WORKER_BWRAP_COPY: bwrap,
    },
  });
}

test(
  "a restricted system without the worker's bwrap fails with one named line",
  {
    skip: process.platform !== "linux",
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "sandbox-unavailable-"));
    try {
      const restriction = join(
        directory,
        "apparmor_restrict_unprivileged_userns",
      );
      await writeFile(restriction, "1\n");
      const bwrap = join(directory, "missing", "bwrap");
      const result = runWith(restriction, bwrap);
      assert(result.status !== 0, "the worker must exit nonzero");
      const lines = result.stderr.split("\n").filter((line) =>
        line.includes("WORKER_SANDBOX_UNAVAILABLE")
      );
      assertEquals(lines.length, 1);
      assert(lines[0].includes(bwrap), "the line names the missing bwrap");
      assert(
        lines[0].includes("Set it up by hand"),
        "the line names the step that fixes it",
      );
      assertEquals(result.stderr.trim().split("\n").length, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("an unrestricted system does not report the sandbox as unavailable", {
  skip: process.platform !== "linux",
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "sandbox-available-"));
  try {
    const restriction = join(
      directory,
      "apparmor_restrict_unprivileged_userns",
    );
    await writeFile(restriction, "0\n");
    const result = runWith(restriction, join(directory, "missing", "bwrap"));
    assert(
      !result.stderr.includes("WORKER_SANDBOX_UNAVAILABLE"),
      "no sandbox line when the restriction is off",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the by-hand sandbox step installs the copy and its profile", () => {
  const command = workerSandboxCommand();
  assert(command.includes("/usr/lib/bakery-worker/bwrap"), "copies bwrap");
  assert(
    command.includes(
      "profile bakery-worker-bwrap /usr/lib/bakery-worker/bwrap",
    ),
    "writes the profile",
  );
  assert(command.includes("apparmor_parser -r -W"), "loads the profile");
  assertEquals(WORKER_NODE_PATH, "/usr/bin/node");
  assertEquals(WORKER_NODE_MAJOR, 24);
});
