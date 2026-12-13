import { readRuntimeConfig } from "@bakery/config";
import { forgetSandboxPreflight } from "../../apps/server/src/modules/knowledge/probe.ts";
import { runProbeTick } from "../../apps/server/src/modules/knowledge/probe-runner.ts";
import { probeRunnerDeps } from "../../apps/server/src/platform/probe-runner-task.ts";
import { apiCall, expectJson } from "./fixed-coding-preset.ts";
import { READ_ONLY, SEALED, writeStub } from "./probe-stub-launcher.ts";
import type { WorkerFixture } from "./worker-execution.ts";

export const publishProbedDraftKind = async (fixture: WorkerFixture) =>
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/organizations/${fixture.organizationId}/artifact-kinds/draft/versions`,
      {
        body: {
          expectedRevision: 0,
          definition: {
            key: "draft",
            name: "Draft",
            description: "A draft whose bytes are probed before it counts.",
            text: true,
            facts: [],
            rules: [{
              type: "probedMediaType",
              severity: "require",
              options: { mediaTypes: ["text/markdown"] },
            }],
          },
        },
      },
    ),
    201,
  );

export const probeAnswer = (mediaType: string) =>
  `printf '%s' '${
    JSON.stringify({
      result: {
        status: "described",
        kind: "text",
        mediaType,
        byteLength: 8,
        lineCount: 1,
        utf8: true,
      },
    })
  }'`;

export async function tickWithProbeStub(fixture: WorkerFixture, probe: string) {
  const dir = await Deno.makeTempDir();
  const spoolDir = await Deno.makeTempDir();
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
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(spoolDir, { recursive: true });
  }
}
