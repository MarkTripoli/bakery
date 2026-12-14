import { makeTempFile } from "../helpers/temp.ts";
import { rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import {
  ExecutionEnvironmentError,
  type ExecutionEnvironmentPort,
} from "../../apps/server/src/platform/execution-environments/port.ts";
import {
  createLocalFakeExecutionEnvironmentPort,
  type LocalFakeProviderHealth,
} from "../../apps/server/src/platform/execution-environments/local-fake.ts";
import {
  finishSandboxEnvironment,
  listTaskSandboxEnvironments,
  readSandboxEnvironment,
  reapSandboxEnvironments,
  recordSandboxSpend,
  type SandboxDependencies,
  startSandboxEnvironment,
} from "../../apps/server/src/modules/execution/sandbox-ledger.ts";
import {
  createSandboxProviderSettings,
  listSandboxProviderSettings,
  probeSandboxProvider,
  readSandboxConnectionTest,
  recordSandboxConnectionTest,
  updateSandboxProviderSettings,
} from "../../apps/server/src/modules/execution/sandbox-providers.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  seedEligibleJob,
  type WorkerFixture,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Harness = {
  fixture: WorkerFixture;
  dependencies: SandboxDependencies;
  port: ReturnType<typeof createLocalFakeExecutionEnvironmentPort>;
  setHealth(health: LocalFakeProviderHealth): void;
  failDestroys(count: number): void;
  providerId: string;
  taskId: string;
  runId: string;
};

async function withSandboxHarness(
  work: (harness: Harness) => Promise<void>,
): Promise<void> {
  const keyFile = await makeTempFile({ prefix: "bakery-sandbox-key-" });
  await writeFile(keyFile, crypto.getRandomValues(new Uint8Array(32)));
  let health: LocalFakeProviderHealth = "ok";
  let destroyFailures = 0;
  const port = createLocalFakeExecutionEnvironmentPort({
    health: () => health,
  });
  const flaky: ExecutionEnvironmentPort = {
    provider: port.provider,
    capabilities: port.capabilities,
    create: (request) => port.create(request),
    describe: (id) => port.describe(id),
    run: (id, command) => port.run(id, command),
    readFile: (id, path) => port.readFile(id, path),
    writeFile: (id, path, contents) => port.writeFile(id, path, contents),
    exposePort: (id, number) => port.exposePort(id, number),
    pause: (id) => port.pause(id),
    resume: (id) => port.resume(id),
    snapshot: (id) => port.snapshot(id),
    destroy(id) {
      if (destroyFailures > 0) {
        destroyFailures -= 1;
        return Promise.reject(new Error("provider hung up"));
      }
      return port.destroy(id);
    },
  };
  const dependencies: SandboxDependencies = {
    audience: "local_development",
    ports: (request) => request.provider === "local-fake" ? flaky : undefined,
    secretsKey: { file: keyFile, keyId: "sandbox-ledger-v1" },
  };
  try {
    await withWorkerFixture(async (fixture) => {
      const job = await seedEligibleJob(
        fixture.pgDatabase,
        fixture.organizationId,
        fixture.principalId,
      );
      const created = await withPgTransaction(
        fixture.runtimePgDatabase,
        (transaction) =>
          createSandboxProviderSettings(
            transaction,
            dependencies,
            fixture.principalId,
            {
              organizationId: fixture.organizationId,
              provider: "local-fake",
              timeLimitHours: 2,
              spendCapUsdCents: 500,
              apiKey: "sk-sandbox-original",
            },
          ),
      );
      try {
        await work({
          fixture,
          dependencies,
          port,
          setHealth: (next) => health = next,
          failDestroys: (count) => destroyFailures = count,
          providerId: created.id,
          taskId: job.taskId,
          runId: job.runId,
        });
      } finally {
        await fixture.pgDatabase.query(
          "delete from bakery.sandbox_environments where organization_id = $1",
          [fixture.organizationId],
        );
        const removed = await fixture.pgDatabase.query<{ secret_id: string }>(
          `delete from bakery.sandbox_providers where organization_id = $1
           returning secret_id`,
          [fixture.organizationId],
        );
        const secretIds = removed.rows.map((row) => row.secret_id).filter((
          id,
        ) => id !== null);
        await fixture.pgDatabase.query(
          "update bakery.secrets set active_version_id = null where id = any($1::uuid[])",
          [secretIds],
        );
        await fixture.pgDatabase.query(
          "delete from bakery.secret_versions where secret_id = any($1::uuid[])",
          [secretIds],
        );
        await fixture.pgDatabase.query(
          "delete from bakery.secrets where id = any($1::uuid[])",
          [secretIds],
        );
      }
    });
  } finally {
    await port.close();
    await rm(keyFile);
  }
}

function start(harness: Harness) {
  return startSandboxEnvironment(
    harness.fixture.runtimePgDatabase,
    harness.dependencies,
    {
      organizationId: harness.fixture.organizationId,
      principalId: harness.fixture.principalId,
      taskId: harness.taskId,
      runId: harness.runId,
      sandboxProviderId: harness.providerId,
      source: { kind: "image", image: "node:24" },
    },
  );
}

async function pastDeadline(harness: Harness, id: string): Promise<void> {
  await harness.fixture.pgDatabase.query(
    `update bakery.sandbox_environments
        set deadline_at = now() - interval '1 minute'
      where organization_id = $1 and id = $2`,
    [harness.fixture.organizationId, id],
  );
}

async function providerState(harness: Harness, environmentId: string) {
  try {
    return (await harness.port.describe(environmentId)).state;
  } catch (error) {
    if (error instanceof ExecutionEnvironmentError) return error.code;
    throw error;
  }
}

test("provider settings keep the key encrypted and write-only, and a new key resets the status", async () => {
  await withSandboxHarness(async (harness) => {
    const { fixture } = harness;
    const stored = await fixture.pgDatabase.query<{
      status: string;
      secret_id: string;
    }>(
      "select status, secret_id from bakery.sandbox_providers where id = $1",
      [harness.providerId],
    );
    assertEquals(stored.rows[0].status, "not_tested");
    const versions = await fixture.pgDatabase.query<{ ciphertext: Uint8Array }>(
      "select ciphertext from bakery.secret_versions where secret_id = $1",
      [stored.rows[0].secret_id],
    );
    assertEquals(versions.rows.length, 1);
    assert(
      !new TextDecoder().decode(versions.rows[0].ciphertext).includes(
        "sk-sandbox-original",
      ),
    );

    const tested = await testWith(harness, harness.dependencies);
    assertEquals(tested.ok, true);
    assertEquals(tested.status, "ready");
    assertEquals(tested.reason, null);

    const updated = await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) =>
        updateSandboxProviderSettings(
          transaction,
          harness.dependencies.secretsKey,
          fixture.principalId,
          {
            id: harness.providerId,
            expectedVersion: 1,
            apiKey: "sk-sandbox-replaced",
            region: "eu-west",
            timeLimitHours: 3,
          },
        ),
    );
    assertEquals(updated.status, "not_tested");
    assertEquals(updated.version, 2);
    assertEquals(updated.region, "eu-west");
    assertEquals(updated.timeLimitHours, 3);
    assertEquals(updated.spendCapUsdCents, 500);
    assertEquals(updated.apiKeySet, true);
    assert(!JSON.stringify(updated).includes("sk-sandbox"));

    const page = await listSandboxProviderSettings(fixture.runtimePgDatabase, {
      organizationId: fixture.organizationId,
      after: null,
      limit: 1,
    });
    assertEquals(page.rows.map((row) => row.id), [harness.providerId]);
    assertEquals(page.more, false);
    const after = await listSandboxProviderSettings(
      fixture.runtimePgDatabase,
      {
        organizationId: fixture.organizationId,
        after: { createdAt: page.rows[0].created_at, id: page.rows[0].id },
        limit: 1,
      },
    );
    assertEquals(after.rows, []);
  });
});

test("a rejected key fails the connection test and marks the provider key_rejected", async () => {
  await withSandboxHarness(async (harness) => {
    harness.setHealth("credentials_rejected");
    const tested = await testWith(harness, harness.dependencies);
    assertEquals(tested.ok, false);
    assertEquals(tested.status, "key_rejected");
    assertStringIncludes(tested.reason ?? "", "Local sandbox");
  });
});

test("the reaper destroys a sandbox past its time limit and the task can read why", async () => {
  await withSandboxHarness(async (harness) => {
    const started = await start(harness);
    assert(started.ok);
    const live = await start(harness);
    assert(live.ok);
    await pastDeadline(harness, started.record.id);

    const result = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );

    assertEquals(result, { stopped: 1, destroyed: 1, failed: 0 });
    const record = await readSandboxEnvironment(
      harness.fixture.runtimePgDatabase,
      harness.fixture.organizationId,
      started.record.id,
    );
    assertEquals(record?.state, "destroyed");
    assertEquals(record?.stopReason, "time_limit");
    assertEquals(
      record?.stopMessage,
      "Bakery stopped the Local sandbox sandbox: it reached its time limit.",
    );
    assertEquals(
      await providerState(harness, started.descriptor.environmentId),
      "environment_destroyed",
    );
    assertEquals(
      await providerState(harness, live.descriptor.environmentId),
      "running",
    );
    const forTask = await listTaskSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      {
        organizationId: harness.fixture.organizationId,
        taskId: harness.taskId,
        limit: 1,
      },
    );
    assertEquals(forTask.items.length, 1);
    assert(forTask.next !== null);
    const rest = await listTaskSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      {
        organizationId: harness.fixture.organizationId,
        taskId: harness.taskId,
        after: forTask.next,
        limit: 1,
      },
    );
    assertEquals(rest.items.length, 1);
    assertEquals(rest.next, null);
    assertEquals(
      new Set([forTask.items[0].id, rest.items[0].id]),
      new Set([started.record.id, live.record.id]),
    );

    const again = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );
    assertEquals(again, { stopped: 0, destroyed: 0, failed: 0 });
  });
});

test("the reaper destroys a sandbox at its spend cap", async () => {
  await withSandboxHarness(async (harness) => {
    const started = await start(harness);
    assert(started.ok);
    await recordSandboxSpend(harness.fixture.runtimePgDatabase, {
      organizationId: harness.fixture.organizationId,
      id: started.record.id,
      spendUsdCents: 500,
    });

    await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );

    const record = await readSandboxEnvironment(
      harness.fixture.runtimePgDatabase,
      harness.fixture.organizationId,
      started.record.id,
    );
    assertEquals(record?.state, "destroyed");
    assertEquals(record?.stopReason, "spend_cap");
    assertStringIncludes(record?.stopMessage ?? "", "spend cap");
  });
});

test("a failing destroy never claims destroyed and is retried on the next run", async () => {
  await withSandboxHarness(async (harness) => {
    const started = await start(harness);
    assert(started.ok);
    await pastDeadline(harness, started.record.id);
    harness.failDestroys(1);

    const first = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );

    assertEquals(first, { stopped: 1, destroyed: 0, failed: 1 });
    const pending = await harness.fixture.pgDatabase.query<{
      state: string;
      stop_reason: string;
      destroy_attempts: number;
      last_destroy_error: string;
    }>(
      `select state, stop_reason, destroy_attempts, last_destroy_error
         from bakery.sandbox_environments where id = $1`,
      [started.record.id],
    );
    assertEquals(pending.rows[0].state, "running");
    assertEquals(pending.rows[0].stop_reason, "time_limit");
    assertEquals(pending.rows[0].destroy_attempts, 1);
    assertStringIncludes(pending.rows[0].last_destroy_error, "Local sandbox");
    assertEquals(
      await providerState(harness, started.descriptor.environmentId),
      "running",
    );

    const second = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );

    assertEquals(second, { stopped: 0, destroyed: 1, failed: 0 });
    const record = await readSandboxEnvironment(
      harness.fixture.runtimePgDatabase,
      harness.fixture.organizationId,
      started.record.id,
    );
    assertEquals(record?.state, "destroyed");
    assertEquals(record?.stopReason, "time_limit");
    assertEquals(
      await providerState(harness, started.descriptor.environmentId),
      "environment_destroyed",
    );
  });
});

test("a provider that cannot start a sandbox leaves a start_failed record and nothing running", async () => {
  await withSandboxHarness(async (harness) => {
    harness.setHealth("down");
    const down = await start(harness);
    assert(!down.ok);
    assertEquals(down.record.state, "destroyed");
    assertEquals(down.record.stopReason, "start_failed");
    assertEquals(down.record.providerEnvironmentId, null);
    assertStringIncludes(down.record.stopMessage ?? "", "Local sandbox");
    assertStringIncludes(
      down.record.stopMessage ?? "",
      "Check that the provider is up",
    );

    harness.setHealth("credentials_rejected");
    const rejected = await start(harness);
    assert(!rejected.ok);
    assertEquals(rejected.failure.code, "credentials_rejected");
    const status = await harness.fixture.pgDatabase.query<{ status: string }>(
      "select status from bakery.sandbox_providers where id = $1",
      [harness.providerId],
    );
    assertEquals(status.rows[0].status, "key_rejected");

    const reaped = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );
    assertEquals(reaped, { stopped: 0, destroyed: 0, failed: 0 });
  });
});

function withPort(
  harness: Harness,
  overrides: Partial<ExecutionEnvironmentPort>,
  providerTimeoutMs?: number,
): SandboxDependencies {
  const port: ExecutionEnvironmentPort = { ...harness.port, ...overrides };
  return { ...harness.dependencies, ports: () => port, providerTimeoutMs };
}

function heldCreate(harness: Harness, providerTimeoutMs?: number) {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let environmentId = "";
  const dependencies = withPort(harness, {
    async create(request) {
      const descriptor = await harness.port.create(request);
      environmentId = descriptor.environmentId;
      entered.resolve();
      await released.promise;
      return descriptor;
    },
  }, providerTimeoutMs);
  return {
    dependencies,
    entered: entered.promise,
    release: () => released.resolve(),
    environmentId: () => environmentId,
  };
}

function startWith(harness: Harness, dependencies: SandboxDependencies) {
  return start({ ...harness, dependencies });
}

async function testWith(harness: Harness, dependencies: SandboxDependencies) {
  const database = harness.fixture.runtimePgDatabase;
  const target = await withPgTransaction(
    database,
    (transaction) =>
      readSandboxConnectionTest(
        transaction,
        harness.fixture.principalId,
        harness.providerId,
      ),
  );
  const probe = await probeSandboxProvider(database, dependencies, target);
  return withPgTransaction(
    database,
    (transaction) => recordSandboxConnectionTest(transaction, probe),
  );
}

async function ledgerRows(harness: Harness) {
  return (await harness.fixture.pgDatabase.query<{
    id: string;
    taskId: string | null;
    environmentId: string | null;
    state: string;
    reason: string | null;
    error: string | null;
  }>(
    `select id, task_id as "taskId", provider_environment_id as "environmentId",
            state, stop_reason as reason, last_destroy_error as error
       from bakery.sandbox_environments
      where organization_id = $1 order by started_at, id`,
    [harness.fixture.organizationId],
  )).rows;
}

async function untilDestroyed(harness: Harness) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row] = await ledgerRows(harness);
    if (row?.state === "destroyed") return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the sandbox was never destroyed");
}

async function storedStatus(harness: Harness) {
  return (await harness.fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.sandbox_providers where id = $1",
    [harness.providerId],
  )).rows[0].status;
}

function replaceKeyNow(harness: Harness) {
  return withPgTransaction(
    harness.fixture.runtimePgDatabase,
    (transaction) =>
      updateSandboxProviderSettings(
        transaction,
        harness.dependencies.secretsKey,
        harness.fixture.principalId,
        {
          id: harness.providerId,
          expectedVersion: 1,
          apiKey: "sk-sandbox-replaced",
        },
      ),
  );
}

test("a connection test that cannot destroy its sandbox keeps it tracked until it is gone", async () => {
  await withSandboxHarness(async (harness) => {
    harness.failDestroys(1);

    const tested = await testWith(harness, harness.dependencies);

    assertEquals(tested.ok, false);
    assertEquals(tested.status, "not_tested");
    assertStringIncludes(tested.reason ?? "", "Bakery will keep trying");
    const [row] = await ledgerRows(harness);
    assertEquals([row.taskId, row.state, row.reason], [
      null,
      "running",
      "finished",
    ]);
    assert(row.environmentId !== null);
    assertEquals(await providerState(harness, row.environmentId), "running");
    const reaped = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      harness.dependencies,
    );
    assertEquals(reaped, { stopped: 0, destroyed: 1, failed: 0 });
    assertEquals(
      await providerState(harness, row.environmentId),
      "environment_destroyed",
    );
  });
});

test("a sandbox finished while it is still starting is destroyed when it arrives", async () => {
  await withSandboxHarness(async (harness) => {
    const held = heldCreate(harness);
    const pending = startWith(harness, held.dependencies);
    await held.entered;
    const [starting] = await ledgerRows(harness);
    await finishSandboxEnvironment(harness.fixture.runtimePgDatabase, {
      organizationId: harness.fixture.organizationId,
      id: starting.id,
    });
    const early = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      held.dependencies,
    );
    assertEquals(early, { stopped: 0, destroyed: 0, failed: 1 });

    held.release();
    const result = await pending;

    assert(!result.ok);
    assertEquals(result.failure.code, "environment_destroyed");
    assertEquals(result.record.state, "destroyed");
    assertEquals(result.record.stopReason, "finished");
    assertEquals(
      await providerState(harness, held.environmentId()),
      "environment_destroyed",
    );
  });
});

test("a sandbox stopped while starting is not reported destroyed when the destroy fails", async () => {
  await withSandboxHarness(async (harness) => {
    const held = heldCreate(harness);
    const stuck: SandboxDependencies = {
      ...held.dependencies,
      ports: (request) => ({
        ...held.dependencies.ports(request)!,
        destroy: () => Promise.reject(new Error("provider hung up")),
      }),
    };
    const pending = startWith(harness, stuck);
    await held.entered;
    const [starting] = await ledgerRows(harness);
    await finishSandboxEnvironment(harness.fixture.runtimePgDatabase, {
      organizationId: harness.fixture.organizationId,
      id: starting.id,
    });

    held.release();
    const result = await pending;

    assert(!result.ok);
    assertEquals(result.failure.code, "provider_unavailable");
    assertStringIncludes(result.failure.message, "could not destroy it yet");
    assertStringIncludes(result.failure.fix, "Bakery will keep trying.");
    assertEquals(result.record.state, "running");
    assertEquals(
      await providerState(harness, held.environmentId()),
      "running",
    );
    const reaped = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      held.dependencies,
    );
    assertEquals(reaped.destroyed, 1);
  });
});

test("the reaper never claims it destroyed a sandbox whose ID it never received", async () => {
  await withSandboxHarness(async (harness) => {
    const held = heldCreate(harness);
    const pending = startWith(harness, held.dependencies);
    await held.entered;
    const [starting] = await ledgerRows(harness);
    await pastDeadline(harness, starting.id);

    const reaped = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      held.dependencies,
    );

    assertEquals(reaped, { stopped: 1, destroyed: 0, failed: 1 });
    const [waiting] = await ledgerRows(harness);
    assertEquals([waiting.state, waiting.reason], ["running", "time_limit"]);
    assertStringIncludes(
      waiting.error ?? "",
      "never received this sandbox's ID",
    );
    assertStringIncludes(
      waiting.error ?? "",
      "Check the provider for a sandbox",
    );
    held.release();
    await pending;
    assertEquals((await ledgerRows(harness))[0].state, "destroyed");
    assertEquals(
      await providerState(harness, held.environmentId()),
      "environment_destroyed",
    );
  });
});

test("a destroy that never answers counts as a failure and the next sandbox is still destroyed", async () => {
  await withSandboxHarness(async (harness) => {
    const released = Promise.withResolvers<void>();
    let hung = "";
    const dependencies = withPort(harness, {
      async destroy(id) {
        if (id === hung) await released.promise;
        await harness.port.destroy(id);
      },
    }, 200);
    const first = await startWith(harness, dependencies);
    const second = await startWith(harness, dependencies);
    assert(first.ok && second.ok);
    hung = first.descriptor.environmentId;
    await pastDeadline(harness, first.record.id);
    await pastDeadline(harness, second.record.id);

    const reaped = await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      dependencies,
    );

    assertEquals(reaped, { stopped: 2, destroyed: 1, failed: 1 });
    assertStringIncludes(
      (await ledgerRows(harness)).find((row) => row.id === first.record.id)
        ?.error ?? "",
      "did not destroy the sandbox",
    );
    assertEquals(
      await providerState(harness, second.descriptor.environmentId),
      "environment_destroyed",
    );
    released.resolve();
  });
});

test("a start that never answers fails in time and destroys what arrives later", async () => {
  await withSandboxHarness(async (harness) => {
    const held = heldCreate(harness, 200);

    const result = await startWith(harness, held.dependencies);

    assert(!result.ok);
    assertStringIncludes(result.failure.message, "did not start the sandbox");
    assertEquals(result.record.state, "running");
    assertEquals(result.record.stopReason, "start_failed");
    held.release();
    await untilDestroyed(harness);
    assertEquals(
      await providerState(harness, held.environmentId()),
      "environment_destroyed",
    );
  });
});

test("a connection test says nothing about a key that replaced the tested one", async () => {
  await withSandboxHarness(async (harness) => {
    const dependencies = withPort(harness, {
      async create(request) {
        await replaceKeyNow(harness);
        return await harness.port.create(request);
      },
    });

    const tested = await testWith(harness, dependencies);

    assertEquals(tested.ok, true);
    assertEquals(tested.status, "not_tested");
    assertEquals(await storedStatus(harness), "not_tested");
  });
});

test("a start refused for an old key leaves the replacement key unjudged", async () => {
  await withSandboxHarness(async (harness) => {
    const dependencies = withPort(harness, {
      async create(request) {
        await replaceKeyNow(harness);
        harness.setHealth("credentials_rejected");
        return await harness.port.create(request);
      },
    });

    const result = await startWith(harness, dependencies);

    assert(!result.ok);
    assertEquals(result.failure.code, "credentials_rejected");
    assertEquals(await storedStatus(harness), "not_tested");
  });
});

test("sandboxes that keep failing to destroy do not crowd later ones out of the batch", async () => {
  await withSandboxHarness(async (harness) => {
    const stuck = new Set<string>();
    const dependencies = withPort(harness, {
      destroy: (id) =>
        stuck.has(id)
          ? Promise.reject(new Error("provider hung up"))
          : harness.port.destroy(id),
    });
    const started = [];
    for (const minutes of [30, 29, 28]) {
      const one = await startWith(harness, dependencies);
      assert(one.ok);
      started.push(one);
      await harness.fixture.pgDatabase.query(
        `update bakery.sandbox_environments
            set deadline_at = now() - make_interval(mins => $2)
          where id = $1`,
        [one.record.id, minutes],
      );
    }
    stuck.add(started[0].descriptor.environmentId);
    stuck.add(started[1].descriptor.environmentId);

    await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      dependencies,
      2,
    );
    await reapSandboxEnvironments(
      harness.fixture.runtimePgDatabase,
      dependencies,
      2,
    );

    assertEquals(
      await providerState(harness, started[2].descriptor.environmentId),
      "environment_destroyed",
    );
  });
});
