import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { ActionAuthorityRunner } from "../../packages/contracts/src/action-registry.ts";
import { createApiRouter } from "../../packages/contracts/src/http.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  createProjectsActionRegistry,
  createProjectsHandlers,
} from "../../apps/server/src/modules/projects/index.ts";
import type { ConnectedRepositoryDependencies } from "../../apps/server/src/modules/projects/connected-source.ts";
import { profileDigest } from "../../apps/server/src/modules/projects/postgres.ts";

const ORGANIZATION_ID = "00000000-0000-4000-8000-000000000101";
const APPLICATION_ID = "00000000-0000-4000-8000-000000000102";
const REPOSITORY_ID = "00000000-0000-4000-8000-000000000103";
const PROFILE_ID = "00000000-0000-4000-8000-000000000104";
const PRINCIPAL_ID = "00000000-0000-4000-8000-000000000105";
const profileConfig = {
  schemaVersion: 1,
  workflow: { kind: "fixed" },
  branches: { base: "main", allowedPatterns: ["feature/*"] },
  worktree: { root: ".bakery/worktrees" },
};
const PROFILE_DIGEST = await profileDigest(profileConfig);

function answer(sql: string): readonly unknown[] {
  if (sql.includes("bakery.integration_connections")) {
    return [{
      owner: "acme",
      name: "app",
      defaultBranch: "main",
      providerRepoId: "1",
      connectionId: "c",
      connectionStatus: "enabled",
      installationStatus: "enabled",
      installationExternalId: "9",
      registrationId: "r",
    }];
  }
  if (sql.includes("from bakery.applications a")) {
    return [{ id: APPLICATION_ID, archived_at: null }];
  }
  if (sql.includes('as "defaultBranch" from bakery.repositories')) {
    return [{ defaultBranch: "main" }];
  }
  if (sql.includes("from bakery.repositories") && sql.includes("for update")) {
    return [{
      id: REPOSITORY_ID,
      application_id: APPLICATION_ID,
      default_branch: "main",
      active_profile_id: PROFILE_ID,
      archived_at: null,
      version: 1,
    }];
  }
  if (sql.includes("from bakery.repository_profiles")) {
    return [{
      id: PROFILE_ID,
      revision: 1,
      digest: PROFILE_DIGEST,
      config: profileConfig,
    }];
  }
  if (sql.includes("from bakery.worker_hosts")) {
    return [{ linked: 1, ready: 1 }];
  }
  return [];
}

function trackedAuthority() {
  const state = { open: false, transactions: 0 };
  const transaction = {
    query: (sql: string) => {
      assert(state.open, `query outside a transaction: ${sql}`);
      return Promise.resolve({ rows: answer(sql) });
    },
  } as unknown as PgTransactionClient;
  const authorityRunner: ActionAuthorityRunner = {
    async run(_action, context, _input, next) {
      state.open = true;
      state.transactions += 1;
      try {
        return await next(Object.assign({}, context, {
          authority: {
            organizationId: ORGANIZATION_ID,
            subject: { principalId: PRINCIPAL_ID },
          },
          transaction,
        }));
      } finally {
        state.open = false;
      }
    },
  };
  return { state, authorityRunner };
}

function router(
  connected: ConnectedRepositoryDependencies,
  authorityRunner: ActionAuthorityRunner,
) {
  return createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry: createProjectsActionRegistry(
      createProjectsHandlers("network-stage-secret", connected),
      { authorityRunner },
    ),
  });
}

test("the branch list mints its token and asks GitHub only after the lookup transaction ends", async () => {
  const { state, authorityRunner } = trackedAuthority();
  const github: { call: string; open: boolean }[] = [];
  const connected: ConnectedRepositoryDependencies = {
    prepareToken: () =>
      Promise.resolve(() => {
        github.push({ call: "token", open: state.open });
        return Promise.resolve("read-token");
      }),
    gitOrigin: "https://github.com",
    listBranches: (repository) => {
      github.push({ call: `branches:${repository.token}`, open: state.open });
      return Promise.resolve([
        {
          name: "main",
          headSha: "a".repeat(40),
          committedAt: "2026-12-01T00:00:00Z",
        },
        {
          name: "feature/a",
          headSha: "b".repeat(40),
          committedAt: "2026-12-02T00:00:00Z",
        },
      ]);
    },
  };
  const response = await router(connected, authorityRunner).fetch(
    new Request(
      `http://projects.test/v1/repositories/${REPOSITORY_ID}/branches`,
    ),
  );
  assertEquals(response.status, 200);
  const page = await response.json() as { items: { name: string }[] };
  assertEquals(page.items.map((item) => item.name), ["main", "feature/a"]);
  assertEquals(github, [
    { call: "token", open: false },
    { call: "branches:read-token", open: false },
  ]);
  assertEquals(state.transactions, 2);
});

test("onboarding mints the source token after its plan transaction commits, and a mint failure records nothing", async () => {
  const { state, authorityRunner } = trackedAuthority();
  const minted: boolean[] = [];
  const connected: ConnectedRepositoryDependencies = {
    prepareToken: () =>
      Promise.resolve(() => {
        minted.push(state.open);
        return Promise.reject(new Error("installation token refused"));
      }),
    gitOrigin: "https://github.com",
  };
  const response = await router(connected, authorityRunner).fetch(
    new Request(
      `http://projects.test/v1/repositories/${REPOSITORY_ID}/onboarding-runs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    ),
  );
  assert(response.status >= 500, `status ${response.status}`);
  assertEquals(minted, [false]);
  assertEquals(state.transactions, 1);
});
