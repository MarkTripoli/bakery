import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { githubConnectedRepositories } from "../../apps/server/src/modules/integrations/callbacks.ts";
import { GitHubReadFailure } from "../../apps/server/src/modules/integrations/github-transport.ts";
import type {
  InstallationTokenBroker,
  TokenTarget,
} from "../../apps/server/src/modules/integrations/token-broker.ts";
import type { ConnectedRepositoryRow } from "../../apps/server/src/modules/projects/connected-source.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const REGISTRATION_ID = "11111111-1111-4111-8111-111111111111";

const row: ConnectedRepositoryRow = {
  owner: "acme",
  name: "shop",
  defaultBranch: "main",
  providerRepoId: "4242",
  connectionId: "22222222-2222-4222-8222-222222222222",
  connectionStatus: "enabled",
  installationStatus: "enabled",
  installationExternalId: "777",
  registrationId: REGISTRATION_ID,
};

function credentialsTransaction(registrationId: string | null) {
  return {
    query: () =>
      Promise.resolve({
        rows: registrationId === null ? [] : [{
          registrationId,
          appId: "99",
          clientId: "client",
          clientSecretId: "client-secret",
          clientRevision: 1,
          clientKeyId: "key",
          clientCiphertext: new Uint8Array([1]),
          clientNonce: new Uint8Array([2]),
          keySecretId: "private-key",
          keyRevision: 3,
          keyKeyId: "key",
          keyCiphertext: new Uint8Array([4]),
          keyNonce: new Uint8Array([5]),
        }],
      }),
  } as unknown as PgTransactionClient;
}

function broker(
  answer: (target: TokenTarget) => ReturnType<InstallationTokenBroker["token"]>,
) {
  const targets: TokenTarget[] = [];
  const value = {
    generation: () => 5,
    token: (target: TokenTarget) => {
      targets.push(target);
      return answer(target);
    },
  } as unknown as InstallationTokenBroker;
  return { value, targets };
}

const signal = new AbortController().signal;

async function refusal(
  registrationId: string | null,
  answer: (target: TokenTarget) => ReturnType<InstallationTokenBroker["token"]>,
) {
  const prepareToken = githubConnectedRepositories(broker(answer).value)
    .prepareToken!;
  return await assertRejects(
    async () =>
      await (await prepareToken(credentialsTransaction(registrationId), row))(
        signal,
      ),
    StandardError,
  );
}

test("a connected repository's read token is minted for that one repository with read-only contents and metadata", async () => {
  const fake = broker((target) =>
    Promise.resolve({
      kind: "minted",
      token: "read-token",
      expiresAt: Date.now() + 3_600_000,
      permissions: target.permissions,
      repositoryIds: [...target.repositoryIds],
    })
  );
  const dependencies = githubConnectedRepositories(fake.value);
  assertEquals(dependencies.gitOrigin, "https://github.com");
  const mint = await dependencies.prepareToken!(
    credentialsTransaction(REGISTRATION_ID),
    row,
  );
  assertEquals(fake.targets.length, 0);
  const token = await mint(signal);
  assertEquals(token, "read-token");
  assertEquals(fake.targets.length, 1);
  const [target] = fake.targets;
  assertEquals(
    {
      connectionId: target.connectionId,
      generation: target.generation,
      status: target.status,
      installationStatus: target.installationStatus,
      appId: target.appId,
      installationId: target.installationId,
      repositoryIds: target.repositoryIds,
      permissions: target.permissions,
      privateKeySecretId: target.privateKey.secretId,
    },
    {
      connectionId: row.connectionId,
      generation: 5,
      status: "enabled",
      installationStatus: "enabled",
      appId: 99,
      installationId: 777,
      repositoryIds: [4242],
      permissions: { metadata: "read", contents: "read" },
      privateKeySecretId: "private-key",
    },
  );
});

test("a connected repository Bakery cannot get a token for is source_unreadable, and a GitHub rate limit or timeout is a dependency outage", async () => {
  const minted = () =>
    Promise.reject(new Error("the broker must not be asked"));
  const unreadable = [
    await refusal(null, minted),
    await refusal("33333333-3333-4333-8333-333333333333", minted),
    await refusal(REGISTRATION_ID, () => Promise.resolve({ kind: "refused" })),
    await refusal(
      REGISTRATION_ID,
      () => Promise.reject(new GitHubReadFailure("forbidden", null)),
    ),
    await refusal(
      REGISTRATION_ID,
      () =>
        Promise.reject(
          new StandardError({
            code: "STATE_CONFLICT",
            params: { reason: "x" },
          }),
        ),
    ),
  ];
  assertEquals(
    unreadable.map((error) => [error.code, error.params?.reason]),
    Array.from({ length: 5 }, () => ["STATE_CONFLICT", "source_unreadable"]),
  );
  for (const kind of ["rate_limited", "timeout"] as const) {
    const outage = await refusal(
      REGISTRATION_ID,
      () => Promise.reject(new GitHubReadFailure(kind, 30)),
    );
    assertEquals(outage.code, "DEPENDENCY_UNAVAILABLE");
  }
});

async function warningsDuring(run: () => Promise<unknown>): Promise<unknown[]> {
  const warnings: unknown[] = [];
  const original = console.warn;
  console.warn = (line: unknown) => {
    warnings.push(JSON.parse(String(line)));
  };
  try {
    await run().catch(() => undefined);
  } finally {
    console.warn = original;
  }
  return warnings;
}

test("a read token Bakery cannot get logs the token stage and why, with no token", async () => {
  const forbidden = await warningsDuring(() =>
    refusal(
      REGISTRATION_ID,
      () => Promise.reject(new GitHubReadFailure("forbidden", null)),
    )
  );
  const unregistered = await warningsDuring(() =>
    refusal(null, () => Promise.reject(new Error("not reached")))
  );
  const expected = (reason: string) => [{
    component: "projects",
    event: "connected_source_stage_failed",
    stage: "token",
    reason,
    connectionId: row.connectionId,
  }];
  assertEquals(forbidden, expected("forbidden"));
  assertEquals(unregistered, expected("app_unregistered"));
});
