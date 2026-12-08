import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  createLocalFakeExecutionEnvironmentPort,
  type LocalFakeProviderOptions,
} from "../../apps/server/src/platform/execution-environments/local-fake.ts";
import {
  deployedExecutionProviderSlugs,
  executionProviderDefects,
  executionProviderForSlug,
  LOCAL_FAKE_EXECUTION_PROVIDER,
} from "../../apps/server/src/platform/execution-environments/registry.ts";
import {
  type ExecutionEnvironmentContractFactory,
  registerExecutionEnvironmentContract,
} from "../helpers/execution-environment-contract.ts";
import process from "node:process";

const commandEnvironment = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

async function countEntries(directory: string): Promise<number> {
  try {
    return (await readdir(directory)).length;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return 0;
    throw error;
  }
}

function localFakeFactory(
  options: LocalFakeProviderOptions,
): ExecutionEnvironmentContractFactory {
  return (scenario) => {
    const port = createLocalFakeExecutionEnvironmentPort({
      ...options,
      commandEnvironment,
      health: () => scenario === "healthy" ? "ok" : scenario,
    });
    return Promise.resolve({
      port,
      liveEnvironmentCount: async () =>
        countEntries(join(await port.rootDirectory, "environments")),
      cleanup: () => port.close(),
    });
  };
}

registerExecutionEnvironmentContract(
  "local fake provider",
  localFakeFactory({}),
);

registerExecutionEnvironmentContract(
  "local fake provider without pause, snapshot or ports",
  localFakeFactory({
    provider: { slug: "local-fake-minimal", name: "Minimal local sandbox" },
    capabilities: [],
  }),
);

test("the deployed execution provider list leaves out the test-only fake provider", () => {
  assert(!deployedExecutionProviderSlugs().includes("local-fake"));
  assertEquals(executionProviderForSlug("local-fake"), undefined);
  assertEquals(executionProviderForSlug("local-fake", "deployed"), undefined);
});

test("local development finds the test-only fake provider and the registry has no defects", () => {
  assertEquals(executionProviderDefects(), []);
  assertEquals(
    executionProviderForSlug("local-fake", "local_development"),
    LOCAL_FAKE_EXECUTION_PROVIDER,
  );
  assertEquals(
    executionProviderForSlug("toString", "local_development"),
    undefined,
  );
  assertEquals(LOCAL_FAKE_EXECUTION_PROVIDER.needsHostedAccount, false);
});

test("registry defects name a duplicated slug, a bad slug and a missing name", () => {
  assertEquals(
    executionProviderDefects([
      { slug: "e2b", name: "E2B" },
      { slug: "e2b", name: "E2B again" },
      { slug: "Bad Slug", name: "Bad" },
      { slug: "nameless", name: " " },
    ]),
    [
      "Two execution providers share the slug e2b; the second would shadow the first.",
      "Execution provider slug Bad Slug is not a lowercase identifier.",
      "Execution provider nameless has no name to show in errors.",
    ],
  );
});

test("the registry entry builds a working local fake port", async () => {
  const port = LOCAL_FAKE_EXECUTION_PROVIDER.createPort({ commandEnvironment });
  try {
    assertEquals(port.provider.slug, "local-fake");
  } finally {
    if ("close" in port && typeof port.close === "function") await port.close();
  }
});

test("the local fake forgets a finished command's process group once it is empty", async () => {
  const port = createLocalFakeExecutionEnvironmentPort({ commandEnvironment });
  try {
    const { environmentId } = await port.create({
      ownership: {
        organizationId: "4b1f0c52-7a0e-4f4e-9a55-0d6f3c1b2e10",
        ownerId: "user",
        taskId: "task",
      },
      source: { kind: "image", image: "base" },
      limits: { timeLimitSeconds: 60, spendCapUsdCents: 1 },
    });
    for await (
      const _event of port.run(environmentId, {
        argv: ["node", "-e", "process.exit(0)"],
      })
    ) {
      assert(port.trackedProcessGroupCount(environmentId) <= 1);
    }
    assertEquals(port.trackedProcessGroupCount(environmentId), 0);
    for await (
      const _event of port.run(environmentId, {
        argv: [
          "node",
          "-e",
          "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' }).unref();",
        ],
      })
    ) {
      continue;
    }
    assertEquals(port.trackedProcessGroupCount(environmentId), 1);
    await port.destroy(environmentId);
  } finally {
    await port.close();
  }
});

test("closing the local fake removes its whole temp root", async () => {
  const port = createLocalFakeExecutionEnvironmentPort({ commandEnvironment });
  const root = await port.rootDirectory;
  await port.create({
    ownership: {
      organizationId: "4b1f0c52-7a0e-4f4e-9a55-0d6f3c1b2e10",
      ownerId: "user",
      taskId: "task",
    },
    source: { kind: "image", image: "base" },
    limits: { timeLimitSeconds: 60, spendCapUsdCents: 1 },
  });
  await port.close();
  assertEquals(await countEntries(root), 0);
});
