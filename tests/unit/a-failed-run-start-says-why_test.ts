import { test } from "node:test";
import { StandardError, toProblem } from "../../packages/contracts/src/http.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  createRunStartBase,
  repositoryCheckRefusal,
  type Transact,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import { refreshBaseForRun } from "../../apps/server/src/modules/work/run-command.ts";
import { runWithCommandReplay } from "../../apps/server/src/platform/command-replay.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const scope = {
  organizationId: "0f5c2b1e-6a4d-4c8e-9b7a-1d2e3f4a5b6c",
  repositoryId: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
};
const principalId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const taskId = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";

const connectedRow = {
  owner: "acme",
  name: "shop",
  defaultBranch: "main",
  providerRepoId: "1",
  connectionId: "c",
  connectionStatus: "enabled",
  installationStatus: "enabled",
  installationExternalId: "2",
  registrationId: "r",
};

const staleRepository: Transact = (work) =>
  work({
    query: (sql: string) =>
      Promise.resolve({
        rows: sql.includes("integration_connections")
          ? [connectedRow]
          : sql.includes("o.base_sha")
          ? [{ base_sha: "1".repeat(40) }]
          : [],
      }),
  } as unknown as PgTransactionClient);

function refusingCheck(error: StandardError) {
  return createRunStartBase({
    transact: staleRepository,
    connected: {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: () =>
        Promise.resolve([
          { name: "main", committedAt: null, headSha: "2".repeat(40) },
        ]),
    },
    startCheck: () => Promise.reject(error),
  });
}

function problemOf(error: unknown) {
  return toProblem(error, {
    requestId: "22222222-2222-4222-8222-222222222222",
    traceId: "33333333333333333333333333333333",
    publicBaseUrl: "https://bakery.example",
  });
}

test("a refused repository check names the machine or service it needs", () => {
  const refusalOf = (code: StandardError["code"], reason?: string) =>
    repositoryCheckRefusal(
      new StandardError({
        code,
        ...(reason === undefined ? {} : { params: { reason } }),
      }),
    );
  assertEquals(
    refusalOf("STATE_CONFLICT", "no_machine_linked"),
    "repository_check_no_machine",
  );
  assertEquals(
    refusalOf("STATE_CONFLICT", "no_machine_ready"),
    "repository_check_machine_offline",
  );
  assertEquals(
    refusalOf("STATE_CONFLICT", "source_unreadable"),
    "repository_check_source_unreadable",
  );
  assertEquals(
    refusalOf("DEPENDENCY_UNAVAILABLE"),
    "repository_check_source_unreadable",
  );
  assertEquals(
    refusalOf("STATE_CONFLICT", "repository_unavailable"),
    "repository_check_refused",
  );
});

test("a run start whose check is refused for no linked machine answers 503 with that reason", async () => {
  const error = await assertRejects(
    () =>
      refreshBaseForRun(
        refusingCheck(
          new StandardError({
            code: "STATE_CONFLICT",
            params: { reason: "no_machine_linked" },
          }),
        ),
        scope,
        new AbortController().signal,
      ),
    StandardError,
  );
  const problem = problemOf(error);
  assertEquals(problem.status, 503);
  assertEquals(problem.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(problem.reason, "repository_check_no_machine");
});

test("a run start whose check cannot read GitHub answers with the source reason", async () => {
  const error = await assertRejects(
    () =>
      refreshBaseForRun(
        refusingCheck(new StandardError({ code: "DEPENDENCY_UNAVAILABLE" })),
        scope,
        new AbortController().signal,
      ),
    StandardError,
  );
  assertEquals(problemOf(error).reason, "repository_check_source_unreadable");
});

type StoredReplay = {
  request_digest: string;
  status: string;
  response_status: number;
  response_body: string;
  response_headers: unknown;
};

function replayContext(): ActionContext {
  const records = new Map<string, StoredReplay>();
  const keyOf = (values: unknown[]) => `${values[3]}\u001f${values[4]}`;
  const transaction = {
    query: (sql: string, values: unknown[] = []) => {
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return Promise.resolve({ rows: [{ locked: true }] });
      }
      if (sql.includes("insert into bakery.idempotency_records")) {
        records.set(keyOf(values), {
          request_digest: String(values[5]),
          status: "completed",
          response_status: Number(values[6]),
          response_body: String(values[7]),
          response_headers: JSON.parse(String(values[8])),
        });
        return Promise.resolve({ rows: [{ id: "record" }] });
      }
      if (sql.includes("from bakery.idempotency_records")) {
        const stored = records.get(keyOf(values));
        return Promise.resolve({ rows: stored === undefined ? [] : [stored] });
      }
      return Promise.resolve({ rows: [] });
    },
  } as unknown as PgTransactionClient;
  return {
    authority: {
      organizationId: scope.organizationId,
      subject: { principalId },
    },
    transaction,
  } as unknown as ActionContext;
}

function created(id: string) {
  return {
    status: 201,
    body: new TextEncoder().encode(JSON.stringify({ id })),
    headers: { "content-type": "application/json" },
  };
}

test("retrying a run start after a 503 makes no second task and starts the run once", async () => {
  const context = replayContext();
  let tasksCreated = 0;
  let runAttempts = 0;
  const createTask = () =>
    runWithCommandReplay({
      context,
      input: { taskType: "feature", title: "Fix the login" },
      metadata: {
        operation: "tasks.create",
        idempotencyKey: "intent:task",
        target: scope.organizationId,
      },
      invokeAndEncode: () => {
        tasksCreated += 1;
        return Promise.resolve(created(taskId));
      },
    });
  const startRun = () =>
    runWithCommandReplay({
      context,
      input: { presetId: "fixed-coding", executionMode: "repository" },
      metadata: {
        operation: "runs.create",
        idempotencyKey: "intent:run",
        target: taskId,
      },
      invokeAndEncode: () => {
        runAttempts += 1;
        return runAttempts === 1
          ? Promise.reject(
            new StandardError({
              code: "DEPENDENCY_UNAVAILABLE",
              params: { reason: "repository_check_machine_offline" },
            }),
          )
          : Promise.resolve(created("run-1"));
      },
    });
  await createTask();
  const refused = await assertRejects(startRun, StandardError);
  assertEquals(refused.params?.reason, "repository_check_machine_offline");
  const replayed = await createTask();
  assertEquals(replayed.replayed, true);
  const started = await startRun();
  assertEquals(started.status, 201);
  assertEquals(tasksCreated, 1);
  assertEquals(runAttempts, 2);
});
