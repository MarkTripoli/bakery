import { test } from "node:test";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  type BaseRefreshSteps,
  refreshStaleBase,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  createdTaskRepository,
  withBaseRefresh,
} from "../../apps/server/src/modules/work/base-refresh-hook.ts";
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

test("task creation refreshes the base of the repository it names before creating the task", async () => {
  const order: string[] = [];
  const handler = withBaseRefresh(
    (_context: ActionContext, input: unknown) => {
      order.push("create");
      return Promise.resolve(input);
    },
    (_context, repositoryId) => {
      order.push(`refresh:${repositoryId}`);
      return Promise.resolve();
    },
    createdTaskRepository,
  );
  const context = {} as ActionContext;
  await handler(context, { title: "x", repositoryId: "repo-1" });
  await handler(context, { title: "no repository" });
  assertEquals(order, ["refresh:repo-1", "create", "create"]);
});

test("without a connected source the handler is used as it is", () => {
  const handler = (_context: ActionContext, input: unknown) =>
    Promise.resolve(input);
  assertEquals(
    withBaseRefresh(handler, undefined, createdTaskRepository),
    handler,
  );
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
