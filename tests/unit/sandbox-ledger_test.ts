import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  createSandboxProviderSettings,
  sandboxProviderChoices,
} from "../../apps/server/src/modules/execution/sandbox-providers.ts";
import {
  createRegistrySandboxPortResolver,
  executionFailureOf,
  registrySandboxDependencies,
  type SandboxPortResolver,
  sandboxStopMessage,
  sandboxStopReason,
  startSandboxEnvironment,
} from "../../apps/server/src/modules/execution/sandbox-ledger.ts";
import {
  createLocalFakeExecutionEnvironmentPort,
  type LocalFakeProviderHealth,
} from "../../apps/server/src/platform/execution-environments/local-fake.ts";

const NOW = new Date("2026-12-03T12:00:00.000Z");

function candidate(
  overrides: Partial<Parameters<typeof sandboxStopReason>[0]>,
) {
  return {
    state: "running" as const,
    deadlineAt: new Date("2026-12-03T13:00:00.000Z"),
    spendUsdCents: 10,
    spendCapUsdCents: 100,
    stopReason: null,
    ...overrides,
  };
}

Deno.test("a sandbox inside its limits keeps running", () => {
  assertEquals(sandboxStopReason(candidate({}), NOW), null);
});

Deno.test("a sandbox past its deadline stops for its time limit", () => {
  assertEquals(
    sandboxStopReason(candidate({ deadlineAt: NOW }), NOW),
    "time_limit",
  );
  assertEquals(
    sandboxStopReason(
      candidate({ deadlineAt: new Date(NOW.getTime() - 1) }),
      NOW,
    ),
    "time_limit",
  );
});

Deno.test("a sandbox at its spend cap stops for its spend cap, even past its deadline", () => {
  assertEquals(
    sandboxStopReason(candidate({ spendUsdCents: 100 }), NOW),
    "spend_cap",
  );
  assertEquals(
    sandboxStopReason(
      candidate({ spendUsdCents: 101, deadlineAt: new Date(0) }),
      NOW,
    ),
    "spend_cap",
  );
});

Deno.test("a decided stop keeps its first reason while the destroy is retried", () => {
  assertEquals(
    sandboxStopReason(
      candidate({ stopReason: "finished", spendUsdCents: 500 }),
      NOW,
    ),
    "finished",
  );
});

Deno.test("a destroyed sandbox is never chosen again", () => {
  assertEquals(
    sandboxStopReason(
      candidate({ state: "destroyed", deadlineAt: new Date(0) }),
      NOW,
    ),
    null,
  );
});

Deno.test("the stop message names the provider and the limit it reached", () => {
  assertEquals(
    sandboxStopMessage("Local sandbox", "time_limit"),
    "Bakery stopped the Local sandbox sandbox: it reached its time limit.",
  );
  assertEquals(
    sandboxStopMessage("E2B", "spend_cap"),
    "Bakery stopped the E2B sandbox: it reached its spend cap.",
  );
});

Deno.test("an unknown failure still names the provider and a fix", () => {
  const failure = executionFailureOf(new Error("boom"), {
    slug: "acme",
    name: "Acme",
  });
  assertEquals(failure.code, "provider_unavailable");
  assertStringIncludes(failure.message, "Acme");
  assert(failure.fix.length > 0);
});

function portRequest(
  overrides: Partial<Parameters<SandboxPortResolver>[0]> = {},
): Parameters<SandboxPortResolver>[0] {
  return {
    sandboxProviderId: "00000000-0000-4000-8000-0000000000d1",
    credentialStamp: null,
    provider: "local-fake",
    region: null,
    apiKey: null,
    ...overrides,
  };
}

async function closePorts(ports: readonly unknown[]): Promise<void> {
  for (const port of new Set(ports)) {
    if (
      port !== null && typeof port === "object" && "close" in port &&
      typeof port.close === "function"
    ) await port.close();
  }
}

Deno.test("the registry resolver reuses one port per provider and knows no strangers", async () => {
  const resolve = createRegistrySandboxPortResolver("local_development");
  const first = resolve(portRequest());
  const again = resolve(portRequest());
  assert(first !== undefined);
  assert(first === again);
  await closePorts([first]);
  assertEquals(resolve(portRequest({ provider: "nowhere" })), undefined);
});

Deno.test("a saved provider has one port, for its latest saved key", async () => {
  const resolve = createRegistrySandboxPortResolver("local_development");
  const earlier = portRequest({ credentialStamp: "1", apiKey: "sk-first" });
  const latest = portRequest({ credentialStamp: "2", apiKey: "sk-second" });
  const other = portRequest({
    ...latest,
    sandboxProviderId: "00000000-0000-4000-8000-0000000000d2",
  });

  const before = resolve(earlier);
  const after = resolve(latest);
  const neighbour = resolve(other);
  const rebuilt = resolve(earlier);

  assert(after !== before);
  assert(neighbour !== after);
  assert(rebuilt !== before);
  await closePorts([before, after, neighbour, rebuilt]);
});

Deno.test("a deployed server offers, accepts and starts no test-only provider", async () => {
  const dependencies = registrySandboxDependencies(undefined);
  assertEquals(dependencies.audience, "deployed");
  assertEquals(sandboxProviderChoices(dependencies.audience), []);
  assertEquals(
    dependencies.ports(portRequest()),
    undefined,
  );
  const scripted = scriptedDatabase();
  const refused = await assertRejects(
    () =>
      createSandboxProviderSettings(
        scripted.database as never,
        dependencies,
        "00000000-0000-4000-8000-0000000000c1",
        {
          organizationId: "00000000-0000-4000-8000-0000000000b1",
          provider: "local-fake",
          timeLimitHours: 2,
          spendCapUsdCents: 500,
        },
      ),
    StandardError,
  );
  assertEquals(refused.code, "UNPROCESSABLE");
  assertEquals(scripted.calls, []);
});

type Call = { sql: string; params: unknown[] };

function scriptedDatabase() {
  const calls: Call[] = [];
  const environment: Record<string, unknown> = {};
  const database = {
    query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("from bakery.sandbox_providers")) {
        return Promise.resolve({
          rows: [{
            id: "00000000-0000-4000-8000-0000000000a1",
            organization_id: "00000000-0000-4000-8000-0000000000b1",
            provider: "local-fake",
            region: null,
            time_limit_hours: 2,
            spend_cap_usd_cents: 500,
            status: "ready",
            secret_id: null,
          }],
          rowCount: 1,
        });
      }
      if (sql.includes("insert into bakery.sandbox_environments")) {
        Object.assign(environment, {
          id: params[0],
          organization_id: params[1],
          sandbox_provider_id: params[2],
          owner_principal_id: params[3],
          task_id: params[4],
          run_id: params[5],
          provider: params[6],
          provider_environment_id: null,
          started_at: (params[7] as Date).toISOString(),
          deadline_at: (params[8] as Date).toISOString(),
          spend_cap_usd_cents: params[9],
          spend_usd_cents: 0,
          state: "running",
          stop_reason: null,
          stop_message: null,
        });
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql.includes("update bakery.sandbox_environments")) {
        if (sql.includes("'start_failed'")) {
          Object.assign(environment, {
            state: "destroyed",
            stop_reason: "start_failed",
            stop_message: params[2],
          });
        } else {
          environment.provider_environment_id = params[2];
        }
        return Promise.resolve({ rows: [{ ...environment }], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  };
  return { database, calls, environment };
}

async function startWith(health: LocalFakeProviderHealth) {
  const port = createLocalFakeExecutionEnvironmentPort({
    health: () => health,
  });
  const created: string[] = [];
  const destroyed: string[] = [];
  const watched = {
    ...port,
    provider: port.provider,
    capabilities: port.capabilities,
    async create(request: Parameters<typeof port.create>[0]) {
      const descriptor = await port.create(request);
      created.push(descriptor.environmentId);
      return descriptor;
    },
    async destroy(environmentId: string) {
      destroyed.push(environmentId);
      await port.destroy(environmentId);
    },
  };
  const scripted = scriptedDatabase();
  const result = await startSandboxEnvironment(
    scripted.database as never,
    {
      audience: "local_development",
      ports: () => watched,
      secretsKey: undefined,
      now: () => NOW,
    },
    {
      organizationId: "00000000-0000-4000-8000-0000000000b1",
      principalId: "00000000-0000-4000-8000-0000000000c1",
      taskId: "00000000-0000-4000-8000-0000000000d1",
      sandboxProviderId: "00000000-0000-4000-8000-0000000000a1",
      source: { kind: "image", image: "node:24" },
    },
  );
  await port.close();
  return { result, created, destroyed, calls: scripted.calls };
}

Deno.test("a started sandbox is recorded with its provider id and a deadline from the time limit", async () => {
  const { result, created } = await startWith("ok");
  assert(result.ok);
  assertEquals(result.record.state, "running");
  assertEquals(result.record.providerEnvironmentId, created[0]);
  assertEquals(result.record.deadlineAt, "2026-12-03T14:00:00.000Z");
  assertEquals(result.record.spendCapUsdCents, 500);
});

Deno.test("a provider that is down records start_failed with the provider and the fix, and nothing runs", async () => {
  const { result, created, calls } = await startWith("down");
  assert(!result.ok);
  assertEquals(result.failure.code, "provider_unavailable");
  assertEquals(result.record.state, "destroyed");
  assertEquals(result.record.stopReason, "start_failed");
  assertStringIncludes(result.record.stopMessage ?? "", "Local sandbox");
  assertStringIncludes(
    result.record.stopMessage ?? "",
    "Check that the provider is up",
  );
  assertEquals(created, []);
  assert(!calls.some((call) => call.sql.includes("'key_rejected'")));
});

Deno.test("a rejected key records start_failed and marks the provider key_rejected", async () => {
  const { result, created, calls } = await startWith("credentials_rejected");
  assert(!result.ok);
  assertEquals(result.failure.code, "credentials_rejected");
  assertStringIncludes(
    result.record.stopMessage ?? "",
    "Enter a new API key for the provider in Settings",
  );
  assertEquals(created, []);
  assert(calls.some((call) => call.sql.includes("'key_rejected'")));
});
