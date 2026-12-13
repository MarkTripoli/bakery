import { rm } from "node:fs/promises";
import { makeTempDir } from "./temp.ts";
import { readRuntimeConfig } from "@bakery/config";
import { forgetSandboxPreflight } from "../../apps/server/src/modules/knowledge/probe.ts";
import { runProbeTick } from "../../apps/server/src/modules/knowledge/probe-runner.ts";
import { probeRunnerDeps } from "../../apps/server/src/platform/probe-runner-task.ts";
import { READ_ONLY, SEALED, writeStub } from "./probe-stub-launcher.ts";
import type { WorkerFixture } from "./worker-execution.ts";

export async function tickWithProbeStub(fixture: WorkerFixture, probe: string) {
  const dir = await makeTempDir();
  const spoolDir = await makeTempDir();
  try {
    const launcher = await writeStub(dir, "sealed", {
      selfTest: SEALED,
      filesystem: READ_ONLY,
      probe,
    });
    const config = readRuntimeConfig(
      {
        BAKERY_ENV: "test",
        BAKERY_PROBE_SPOOL_DIR: spoolDir,
        BAKERY_PUBLIC_BASE_URL: fixture.config.publicBaseUrl,
      },
      "server",
    );
    const built = probeRunnerDeps(config, fixture.pgDatabase);
    forgetSandboxPreflight();
    return await runProbeTick(
      fixture.pgDatabase,
      {
        ...built,
        probeOptions: { ...built.probeOptions, launcherPath: launcher },
      },
      { limit: 25 },
    );
  } finally {
    forgetSandboxPreflight();
    await rm(dir, { recursive: true });
    await rm(spoolDir, { recursive: true });
  }
}
