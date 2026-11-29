import { assert, assertEquals } from "@std/assert";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import { WorkerSupervisor } from "../../apps/worker/src/supervisor.ts";
import {
  closeWorkerFixture,
  openWorkerFixture,
  readExecutionState,
  registeredWorker,
  seedFundedModelJob,
} from "../helpers/worker-execution.ts";
import {
  fastSleep,
  supervisorConfig,
} from "../helpers/worker-execution/recovery-support.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";

async function claudeThatMustNotRun(dir: string): Promise<string> {
  await Deno.mkdir(`${dir}/auth-source`, { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(
    `${dir}/auth-source/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const executable = `${dir}/fake-claude`;
  await Deno.writeTextFile(
    executable,
    `#!/bin/sh
set -eu
${FAKE_CLAUDE_VERSION_PRELUDE}
exit 97
`,
  );
  await Deno.chmod(executable, 0o755);
  return executable;
}

Deno.test("an api-billed attempt whose model key cannot be read fails without stopping the worker", async () => {
  const fixture = await openWorkerFixture();
  const directory = await Deno.makeTempDir({
    prefix: "bakery-unreadable-model-key-",
  });
  let scratchDir: string | undefined;
  try {
    const worker = await registeredWorker(fixture, {
      name: "unreadable-model-key",
    });
    const scratch = await prepareScratchRepository(
      "bakery-unreadable-model-key-scratch-",
    );
    scratchDir = scratch.dir;
    const stateDir = `${directory}/worker-state`;
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        input: {
          repositoryId: crypto.randomUUID(),
          planArtifact: crypto.randomUUID(),
        },
      },
    );
    const registrationStore = new RegistrationStore(
      `${stateDir}/registration.json`,
    );
    await registrationStore.saveRegistered(
      worker.credential,
      worker.registration,
    );
    const spool = await EventSpool.open({
      path: `${stateDir}/spool.json`,
      maxRecords: 100,
      maxBytes: 1_000_000,
    });
    const supervisorRef: { current?: WorkerSupervisor } = {};
    let resultPosts = 0;
    const client = new WorkerApiClient({
      baseUrl: fixture.config.publicBaseUrl,
      credential: worker.credential,
      requestTimeoutMs: 2_000,
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const response = await fixture.app.fetch(
          new Request(new URL(String(input), fixture.config.publicBaseUrl), {
            method: init?.method,
            headers: init?.headers,
            body: init?.body ?? undefined,
          }),
        );
        if (path.endsWith("/result") && response.ok) {
          resultPosts++;
          setTimeout(() => {
            supervisorRef.current?.requestStop("TEST_COMPLETE");
          }, 0);
        }
        return response;
      },
    });
    const executor = createClaudeHarnessExecutor({
      publishFor: () => () => {
        throw new Error("ARTIFACT_PUBLISH_UNEXPECTED");
      },
      repositoryFor: () => scratch.dir,
      claudeExecutable: await claudeThatMustNotRun(scratch.dir),
      stateDir: `${directory}/claude-state`,
      authSourceDir: `${scratch.dir}/auth-source`,
      timeLimitMs: 10_000,
    });
    const supervisor = new WorkerSupervisor({
      config: {
        ...supervisorConfig(stateDir),
        serverUrl: fixture.config.publicBaseUrl,
      },
      client,
      registrationStore,
      spool,
      executor,
      sleep: fastSleep,
    });
    supervisorRef.current = supervisor;

    await supervisor.run();

    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(supervisor.fatalReason, null);
    assertEquals(supervisor.stopReason, "TEST_COMPLETE");
    assertEquals(resultPosts, 1);
    assertEquals(state.attempts.length, 1);
    assertEquals(state.attempts[0]!.status, "failed");
    assert(state.job.status !== "completed");
    assertEquals(spool.records().length, 0);
  } finally {
    if (scratchDir) {
      await Deno.remove(scratchDir, { recursive: true }).catch(() => undefined);
    }
    await closeWorkerFixture(fixture);
    await Deno.remove(directory, { recursive: true }).catch(() => undefined);
  }
});
