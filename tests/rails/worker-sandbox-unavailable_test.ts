import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  WORKER_BWRAP_PATH,
  WORKER_BWRAP_PROFILE_PATH,
  workerSandboxCommand,
} from "../../apps/web/src/pages/machine-wizard.ts";

const scripts = new URL("../../apps/worker/scripts/", import.meta.url).pathname;
const sandboxCheck = join(scripts, "worker-sandbox.sh");

type Host = {
  restriction: "0" | "1";
  bwrap: boolean;
  profile: boolean;
  loaded: string | null;
};

async function check(host: Host) {
  const directory = await mkdtemp(join(tmpdir(), "worker-sandbox-"));
  try {
    const restriction = join(directory, "restriction");
    const bwrap = join(directory, "bwrap");
    const profile = join(directory, "profile");
    const loaded = join(directory, "profiles");
    await writeFile(restriction, `${host.restriction}\n`);
    if (host.bwrap) {
      await writeFile(bwrap, "#!/bin/sh\n");
      await chmod(bwrap, 0o755);
    }
    if (host.profile) await writeFile(profile, "profile\n");
    if (host.loaded !== null) await writeFile(loaded, host.loaded);
    const result = spawnSync("/usr/bin/bash", [
      "-c",
      'source "$1" && worker_sandbox_problem "$2" "$3" "$4" "$5"',
      "check",
      sandboxCheck,
      restriction,
      bwrap,
      profile,
      loaded,
    ], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    return { status: result.status, stderr: result.stderr, bwrap, profile };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const ready = "bakery-worker-bwrap (unconfined)\n";

test("a restricted system without the worker's bwrap copy fails with one line naming it", async () => {
  const result = await check({
    restriction: "1",
    bwrap: false,
    profile: true,
    loaded: ready,
  });
  assertEquals(result.status, 71);
  const lines = result.stderr.trim().split("\n");
  assertEquals(lines.length, 1);
  assert(lines[0]!.startsWith("WORKER_SANDBOX_UNAVAILABLE: "));
  assert(lines[0]!.includes(`the Bubblewrap copy ${result.bwrap}`));
  assert(!lines[0]!.includes("AppArmor"));
  assert(lines[0]!.includes("Set it up by hand"));
});

test("a restricted system without the AppArmor profile names the profile", async () => {
  const result = await check({
    restriction: "1",
    bwrap: true,
    profile: false,
    loaded: ready,
  });
  assertEquals(result.status, 71);
  assert(result.stderr.includes(`the AppArmor profile ${result.profile}`));
  assert(!result.stderr.includes("Bubblewrap copy"));
});

test("a written profile the kernel has not loaded is named as not loaded", async () => {
  const result = await check({
    restriction: "1",
    bwrap: true,
    profile: true,
    loaded: "other-profile (enforce)\n",
  });
  assertEquals(result.status, 71);
  assert(
    result.stderr.includes("a loaded bakery-worker-bwrap AppArmor profile"),
  );
});

test("a restricted system with the copy and a loaded profile starts", async () => {
  const result = await check({
    restriction: "1",
    bwrap: true,
    profile: true,
    loaded: ready,
  });
  assertEquals(result.status, 0);
  assertEquals(result.stderr, "");
});

test("an unrestricted system needs no copy", async () => {
  const result = await check({
    restriction: "0",
    bwrap: false,
    profile: false,
    loaded: null,
  });
  assertEquals(result.status, 0);
  assertEquals(result.stderr, "");
});

test("the by-hand step installs the copy and profile the worker checks for", async () => {
  const runWorker = await readFile(join(scripts, "run-worker.sh"), "utf8");
  assert(runWorker.includes(`worker_bwrap=${WORKER_BWRAP_PATH}\n`));
  assert(
    runWorker.includes(`worker_bwrap_profile=${WORKER_BWRAP_PROFILE_PATH}\n`),
  );
  const lines = workerSandboxCommand().split("\n");
  assertEquals(
    lines[0],
    `sudo install -D -m 0755 /usr/bin/bwrap ${WORKER_BWRAP_PATH}`,
  );
  const body = lines.slice(
    lines.indexOf(`sudo tee ${WORKER_BWRAP_PROFILE_PATH} > /dev/null <<'EOF'`) +
      1,
    lines.indexOf("EOF"),
  );
  const header = body.find((line) => line.startsWith("profile "));
  assertEquals(header?.split(" ").slice(1, 3), [
    "bakery-worker-bwrap",
    WORKER_BWRAP_PATH,
  ]);
  assert(body.includes("  userns,"), "the profile grants user namespaces");
  assertEquals(
    lines.at(-1),
    `sudo apparmor_parser -r -W ${WORKER_BWRAP_PROFILE_PATH}`,
  );
});
