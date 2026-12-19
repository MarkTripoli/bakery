import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { createPullRequestRegistrationAuthorityRunner } from "../../apps/server/src/modules/delivery/pull-request-registration.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const TASK = "00000000-0000-4000-8000-000000000002";
const REPOSITORY = "00000000-0000-4000-8000-000000000003";
const CONNECTION = "00000000-0000-4000-8000-000000000004";
const REGISTRATION = "00000000-0000-4000-8000-000000000005";
const PRINCIPAL = "00000000-0000-4000-8000-000000000006";

const pushedHead = "249d1c62037407f34a09dd67b9b59df2caf76be2";
const oldBase = "21bf3694cf0c05b81ae36f4934b360f6e5b32eca";
const syncedBase = "c42a1677ee730f66bdcf02add0cb7dec7545fc1f";

const beforeSync = {
  number: 2061,
  state: "open",
  merged: false,
  headSha: pushedHead,
  baseSha: oldBase,
  baseRef: "main",
  mergedSha: null,
  updatedAt: "2026-12-19T19:18:17Z",
  url: "https://github.com/MarkTripoli/bakery/pull/2061",
  openedAt: "2026-12-19T09:22:00Z",
  closedAt: null,
  mergedAt: null,
  additions: 81,
  deletions: 1,
  changedFiles: 2,
};

const afterSync = {
  ...beforeSync,
  baseSha: syncedBase,
  updatedAt: "2026-12-19T19:18:18Z",
};

function rowsFor(sql: string): unknown[] {
  if (sql.includes("pg_try_advisory_xact_lock")) return [{ locked: true }];
  if (sql.includes("bakery.idempotency_records")) return [];
  if (sql.includes("installation_external_id")) {
    return [{
      connection_id: CONNECTION,
      installation_id: "installation",
      installation_external_id: "42",
      registration_id: REGISTRATION,
      resource_id: "resource",
      resource_external_id: "1296269",
      display_name: "MarkTripoli/bakery",
      connection_status: "enabled",
      installation_status: "enabled",
    }];
  }
  if (sql.includes("integration_connection_id as connection_id")) {
    return [{ connection_id: CONNECTION }];
  }
  if (sql.includes("select id from bakery.repositories")) {
    return [{ id: REPOSITORY }];
  }
  if (sql.includes("bakery.integration_app_registrations")) {
    return [{ registrationId: REGISTRATION, appId: "7" }];
  }
  if (sql.includes(" as branch")) return [{ branch: "main" }];
  throw new Error(`unexpected query: ${sql}`);
}

const transaction = {
  query: (sql: string) => Promise.resolve({ rows: rowsFor(sql) }),
};

const authorized = {
  transaction,
  authority: {
    organizationId: ORGANIZATION,
    subject: { principalId: PRINCIPAL },
  },
};

const action = {
  name: "pullRequests.register",
  method: "POST",
  path: "/v1/tasks/:id/pull-requests",
  input: contractSchemas.PullRequestRegistrationCreate,
  explicitIdempotency: "key",
};

async function register(reads: readonly object[]) {
  let read = 0;
  const dependencies = {
    broker: {
      generation: () => 1,
      token: () => Promise.resolve({ token: "token", expiresAt: new Date() }),
    },
    github: {
      readPullRequest: () =>
        Promise.resolve(reads[Math.min(read++, reads.length - 1)]),
      listCheckRuns: () => Promise.resolve({ checkRuns: [], hasNext: false }),
    },
  };
  const runner = createPullRequestRegistrationAuthorityRunner(
    {
      run: (_action, context, _input, next) =>
        next(Object.assign({}, context, authorized)),
    } as Parameters<typeof createPullRequestRegistrationAuthorityRunner>[0],
    dependencies as unknown as Parameters<
      typeof createPullRequestRegistrationAuthorityRunner
    >[1],
  );
  const context = {
    request: new Request("https://bakery.test/v1/tasks/x/pull-requests", {
      method: "POST",
      headers: { "idempotency-key": "register-2061" },
    }),
    params: { id: TASK },
    signal: new AbortController().signal,
  };
  try {
    const registered = await runner.run(
      action as unknown as Parameters<typeof runner.run>[0],
      context as unknown as Parameters<typeof runner.run>[1],
      { repositoryId: REPOSITORY, providerNumber: 2061 },
      (prepared) =>
        Promise.resolve(
          (prepared as unknown as {
            registration: { pullRequest: { baseSha: string } };
          }).registration.pullRequest.baseSha,
        ),
    );
    return { registered, reads: read };
  } catch (error) {
    return {
      refused: error instanceof StandardError
        ? (error.params as { reason?: string } | undefined)?.reason ??
          error.code
        : String(error),
      reads: read,
    };
  }
}

test("registering #2061 after GitHub moved its base commit stores the synced base", async () => {
  assertEquals(await register([beforeSync, afterSync, afterSync]), {
    registered: syncedBase,
    reads: 2,
  });
});

test("a pull request retargeted to another base branch between reads is refused", async () => {
  const retargeted = { ...beforeSync, baseRef: "release" };
  assertEquals(await register([beforeSync, retargeted]), {
    refused: "provider_pull_request_changed_during_registration",
    reads: 2,
  });
});

test("a pull request gone between reads is refused with its own reason", async () => {
  assertEquals(await register([beforeSync, { kind: "gone" }]), {
    refused: "provider_pull_request_gone_during_registration",
    reads: 2,
  });
});
