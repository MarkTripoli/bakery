import { test } from "node:test";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  type BaseRefreshSteps,
  createBaseRefresh,
  refreshStaleBase,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  refreshRepositoryBase,
  refreshStartedTaskBase,
  setRepositoryBaseRefresh,
} from "../../apps/server/src/modules/work/base-refresh-hook.ts";
import { createTaskCommand } from "../../apps/server/src/modules/work/postgres.ts";
import { BAKERY_PRINCIPAL_ID } from "../../apps/server/src/modules/catalog/bakery-principal.ts";
import { permissionForAction } from "../../apps/server/src/modules/auth/application/authorize.ts";
import { roleHasPermission } from "../../apps/server/src/modules/auth/application/permissions.ts";
import { readFile } from "node:fs/promises";
import { repinTaskToCurrentBase } from "../../apps/server/src/modules/work/run-command.ts";

const observed = "1".repeat(40);
const moved = "2".repeat(40);

function steps(
  overrides: Partial<BaseRefreshSteps> = {},
): BaseRefreshSteps & { started: number } {
  const record = {
    started: 0,
    observedBase: () => Promise.resolve<string | null>(observed),
    checkRunning: () => Promise.resolve(false),
    readHead: () => Promise.resolve<string | null>(moved),
    startCheck: () => {
      record.started += 1;
      return Promise.resolve();
    },
    ...overrides,
  };
  return record;
}

test("a default branch that moved past the observed base starts a fresh readiness check", async () => {
  const fake = steps();
  assertEquals(await refreshStaleBase(fake), "check_started");
  assertEquals(fake.started, 1);
});

test("a base that is still the branch head starts nothing", async () => {
  const fake = steps({ readHead: () => Promise.resolve(observed) });
  assertEquals(await refreshStaleBase(fake), "current");
  assertEquals(fake.started, 0);
});

test("a check already running is left to land instead of starting another", async () => {
  const fake = steps({ checkRunning: () => Promise.resolve(true) });
  assertEquals(await refreshStaleBase(fake), "check_running");
  assertEquals(fake.started, 0);
});

test("a repository never checked on its default branch is not checked behind the person's back", async () => {
  const fake = steps({ observedBase: () => Promise.resolve(null) });
  assertEquals(await refreshStaleBase(fake), "not_observed");
  assertEquals(fake.started, 0);
});

test("an unreadable branch head or a refused check leaves the request to go on", async () => {
  const unreadable = steps({
    readHead: () =>
      Promise.reject(new StandardError({ code: "DEPENDENCY_UNAVAILABLE" })),
  });
  assertEquals(await refreshStaleBase(unreadable), "head_unknown");
  assertEquals(unreadable.started, 0);
  const missing = steps({ readHead: () => Promise.resolve(null) });
  assertEquals(await refreshStaleBase(missing), "head_unknown");
  const refused = steps({
    startCheck: () =>
      Promise.reject(
        new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "no_machine_ready" },
        }),
      ),
  });
  assertEquals(await refreshStaleBase(refused), "check_refused");
});

test("a fault that is not a refusal still fails the request", async () => {
  await assertRejects(
    () =>
      refreshStaleBase(steps({
        startCheck: () => Promise.reject(new Error("connection reset")),
      })),
    Error,
  );
});

function authorizedContext(
  answer: (sql: string, values: unknown[]) => unknown[] = () => [],
  params: Record<string, string> = {},
): ActionContext {
  return {
    params,
    transaction: {
      query: (sql: string, values: unknown[]) =>
        Promise.resolve({ rows: answer(sql, values) }),
    },
    authority: {
      organizationId: "org-1",
      subject: { principalId: "developer-1" },
    },
  } as unknown as ActionContext;
}

class Refreshed extends Error {
  constructor(readonly repositoryId: string) {
    super("refreshed");
  }
}

function recordRefreshes(): string[] {
  const seen: string[] = [];
  setRepositoryBaseRefresh((_context, repositoryId) => {
    seen.push(repositoryId);
    return Promise.reject(new Refreshed(repositoryId));
  });
  return seen;
}

test("every task creation path refreshes the base of the repository it names first", async () => {
  const seen = recordRefreshes();
  try {
    const error = await assertRejects(
      () =>
        createTaskCommand(authorizedContext(), {
          title: "x",
          taskType: "feature",
          applicationId: "app-1",
          repositoryId: "repo-1",
        }),
      Refreshed,
    );
    assertEquals(error.repositoryId, "repo-1");
    await refreshRepositoryBase(authorizedContext(), null);
    assertEquals(seen, ["repo-1"]);
  } finally {
    setRepositoryBaseRefresh(undefined);
  }
});

test("automations, ticket admission and child tasks create their tasks through the refreshing command", async () => {
  const callers = [
    "apps/server/src/modules/workflows/automations/start.ts",
    "apps/server/src/modules/workflows/start-firing.ts",
    "apps/server/src/modules/work/ticket-admission.ts",
    "apps/server/src/modules/work/child-run-admission.ts",
    "apps/server/src/modules/work/coordination-command.ts",
  ];
  for (const path of callers) {
    const source = await readFile(
      new URL(`../../${path}`, import.meta.url),
      "utf8",
    );
    assertEquals(source.includes("createTaskCommand("), true, path);
    assertEquals(
      source.includes("INSERT INTO bakery.tasks".toLowerCase()),
      false,
      path,
    );
  }
});

test("starting a draft task refreshes the base of its repository first", async () => {
  const seen = recordRefreshes();
  try {
    await assertRejects(
      () =>
        refreshStartedTaskBase(
          authorizedContext((sql) =>
            sql.includes("from bakery.tasks")
              ? [{ repository_id: "repo-2" }]
              : []
          ),
          "task-1",
        ),
      Refreshed,
    );
    assertEquals(seen, ["repo-2"]);
  } finally {
    setRepositoryBaseRefresh(undefined);
  }
});

test("without a connected source nothing is refreshed and no query runs", async () => {
  setRepositoryBaseRefresh(undefined);
  await refreshStartedTaskBase(
    authorizedContext(() => {
      throw new Error("no query expected");
    }),
    "task-1",
  );
});

test("the refresh records the check as Bakery and takes nothing from the caller but the repository", async () => {
  const writes: { sql: string; values: unknown[] }[] = [];
  const refresh = createBaseRefresh({
    readToken: () => Promise.resolve("token"),
    gitOrigin: "http://127.0.0.1:1",
    listBranches: () =>
      Promise.resolve([{ name: "main", committedAt: null, headSha: moved }]),
  });
  const context = authorizedContext((sql, values) => {
    writes.push({ sql, values: values ?? [] });
    if (sql.includes("integration_connections")) {
      return [{
        owner: "acme",
        name: "shop",
        defaultBranch: "main",
        providerRepoId: "1",
        connectionId: "c",
        connectionStatus: "enabled",
        installationStatus: "enabled",
        installationExternalId: "2",
        registrationId: "r",
      }];
    }
    if (sql.includes("o.base_sha")) return [{ base_sha: observed }];
    if (sql.includes("from bakery.applications a")) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "repository_unavailable" },
      });
    }
    return [];
  }, { id: "task-9" });
  assertEquals(await refresh(context, "repo-1"), "check_refused");
  const principal = writes.find((write) =>
    write.sql.includes("insert into bakery.principals")
  );
  assertEquals(principal?.values, [BAKERY_PRINCIPAL_ID]);
  assertEquals(
    writes.some((write) => write.values.includes("developer-1")),
    false,
  );
  assertEquals(
    writes.some((write) => write.sql.includes("rollback to savepoint")),
    true,
  );
});

test("a developer may create and start tasks but cannot start a readiness check directly", () => {
  const check = permissionForAction("repositories.onboard");
  assertEquals(
    roleHasPermission("developer", permissionForAction("tasks.create")),
    true,
  );
  assertEquals(
    roleHasPermission("developer", permissionForAction("runs.create")),
    true,
  );
  assertEquals(roleHasPermission("developer", check), false);
  assertEquals(roleHasPermission("admin", check), true);
});

test("a task that already ran keeps the base its runs were admitted on", async () => {
  const transaction = {
    query: () => {
      throw new Error("no query expected");
    },
  };
  const task = {
    id: "task-1",
    application_id: "app-1",
    repository_id: "repo-1",
    status: "failed",
    current_run_id: "run-1",
    repository_profile_id: "profile-1",
  } as unknown as Parameters<typeof repinTaskToCurrentBase>[2];
  const error = await assertRejects(
    () =>
      repinTaskToCurrentBase(
        transaction as unknown as Parameters<typeof repinTaskToCurrentBase>[0],
        "org-1",
        task,
      ),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  assertEquals(error.params?.reason, "repository_profile_not_current");
});
