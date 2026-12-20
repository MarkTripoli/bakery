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
  bwrap: "missing" | "works" | "denied";
  profile: boolean;
};

async function check(host: Host) {
  const directory = await mkdtemp(join(tmpdir(), "worker-sandbox-"));
  try {
    const restriction = join(directory, "restriction");
    const bwrap = join(directory, "bwrap");
    const profile = join(directory, "profile");
    await writeFile(restriction, `${host.restriction}\n`);
    if (host.bwrap !== "missing") {
      const script = host.bwrap === "works"
        ? '#!/bin/sh\n[ "$1" = "--unshare-user" ] || exit 2\nexit 0\n'
        : "#!/bin/sh\necho 'bwrap: No permissions to create new namespace' >&2\nexit 1\n";
      await writeFile(bwrap, script);
      await chmod(bwrap, 0o755);
    }
    if (host.profile) await writeFile(profile, "profile\n");
    const result = spawnSync("/usr/bin/bash", [
      "-c",
      'source "$1" && worker_sandbox_problem "$2" "$3" "$4"',
      "check",
      sandboxCheck,
      restriction,
      bwrap,
      profile,
    ], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    return { status: result.status, stderr: result.stderr, bwrap, profile };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a restricted system without the worker's bwrap copy fails with one line naming it", async () => {
  const result = await check({
    restriction: "1",
    bwrap: "missing",
    profile: true,
  });
  assertEquals(result.status, 71);
  const lines = result.stderr.trim().split("\n");
  assertEquals(lines.length, 1);
  assert(lines[0]!.startsWith("WORKER_SANDBOX_UNAVAILABLE: "));
  assert(lines[0]!.includes(`the Bubblewrap copy ${result.bwrap}`));
  assert(!lines[0]!.includes("loaded bakery-worker-bwrap"));
  assert(lines[0]!.includes("Set it up by hand"));
});

test("a restricted system without the AppArmor profile names the profile", async () => {
  const result = await check({
    restriction: "1",
    bwrap: "works",
    profile: false,
  });
  assertEquals(result.status, 71);
  assert(result.stderr.includes(`the AppArmor profile ${result.profile}`));
  assert(!result.stderr.includes("Bubblewrap copy"));
});

test("a profile that is not loaded exits 71 and names the command and the restart", async () => {
  const result = await check({
    restriction: "1",
    bwrap: "denied",
    profile: true,
  });
  assertEquals(result.status, 71);
  const lines = result.stderr.trim().split("\n");
  assertEquals(lines.length, 1);
  assert(
    lines[0]!.includes("a loaded bakery-worker-bwrap AppArmor profile"),
  );
  assert(
    lines[0]!.includes(
      `sudo apparmor_parser -r -W ${result.profile} then restart the worker`,
    ),
  );
});

test("a loaded profile starts when bwrap runs with a user namespace, without reading any root-only file", async () => {
  const result = await check({
    restriction: "1",
    bwrap: "works",
    profile: true,
  });
  assertEquals(result.status, 0);
  assertEquals(result.stderr, "");
});

test("an unrestricted system needs no copy", async () => {
  const result = await check({
    restriction: "0",
    bwrap: "missing",
    profile: false,
  });
  assertEquals(result.status, 0);
  assertEquals(result.stderr, "");
});

test("the check no longer reads the kernel's list of loaded profiles", async () => {
  const runWorker = await readFile(join(scripts, "run-worker.sh"), "utf8");
  const sandbox = await readFile(sandboxCheck, "utf8");
  assert(!runWorker.includes("/sys/kernel/security/apparmor"));
  assert(!sandbox.includes("/sys/kernel/security/apparmor"));
  assert(
    sandbox.includes('"${bwrap}" --unshare-user --ro-bind / / true'),
  );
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
