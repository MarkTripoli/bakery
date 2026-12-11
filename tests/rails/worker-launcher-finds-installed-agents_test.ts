import { tmpdir } from "node:os";
import { mkdir, rm, mkdtemp } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import { nodeDirectory } from "../helpers/node-directory.ts";
import { launchPlan, mounts, program } from "../helpers/worker-launch-plan.ts";
import { commandOutput } from "../helpers/command-output.ts";
import { test } from "node:test";

test("run-worker.sh starts the worker able to see each installed agent", async () => {
  const base = await mkdtemp(join(tmpdir(), "bakery-worker-launch-"));
  try {
    const agents = join(base, "agents");
    const versions = join(base, "versions");
    for (const directory of [agents, versions]) {
      await mkdir(directory);
    }
    await program(join(versions, "claude-2.1.50"), "#!/bin/sh\nexit 0\n");
    const link = await commandOutput("/usr/bin/ln", {
      args: ["-s", join(versions, "claude-2.1.50"), join(agents, "claude")],
    });
    assertEquals(link.code, 0);
    await program(join(agents, "codex"), "#!/bin/sh\nexit 0\n");
    const plan = launchPlan({
      PATH: `${nodeDirectory}:${join(base, "absent")}:${agents}:/usr/bin:/bin`,
      HOME: base,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(base, "state"),
      BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
      BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
    });
    const visible = mounts(plan, "--ro");
    for (const path of [join(agents, "claude"), join(agents, "codex")]) {
      assert(visible.includes(path), `${path} is not bound into the boundary`);
    }
    assert(!visible.includes(join(base, "absent")));
  } finally {
    await rm(base, { recursive: true });
  }
});

test("only a worker that offers the Android emulator is given the host's /dev/kvm", async () => {
  const base = await mkdtemp(join(tmpdir(), "bakery-worker-kvm-"));
  try {
    const launch = (capabilities: string) =>
      launchPlan({
        PATH: `${nodeDirectory}:/usr/bin:/bin`,
        HOME: base,
        BAKERY_SERVER_URL: "http://127.0.0.1:8000",
        BAKERY_WORKER_STATE_DIR: join(base, "state"),
        BAKERY_WORKER_CAPABILITIES: capabilities,
        BAKERY_WORKER_AGENT_WORKSPACE: join(base, "workspace"),
      });
    assert(launch("git,shell,android-emulator").argv.includes("--kvm"));
    assert(!launch("git,shell,web,model").argv.includes("--kvm"));
  } finally {
    await rm(base, { recursive: true });
  }
});
