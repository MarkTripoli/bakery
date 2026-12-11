import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  appendWorkspaceRevision,
  startWorkspaceChain,
  workspaceHead,
  workspaceHeads,
} from "../../apps/server/src/modules/work/workspace-revisions.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import { openSocketFixture } from "../helpers/events-socket.ts";
import { seedRun, seedStep } from "../helpers/run-requests.ts";

test("a workspace keeps one linear revision chain per run and refuses a second writer from the same base (#438)", async () => {
  const fixture = await openSocketFixture();
  try {
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "edit");
    const stepId = (await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.run_steps where organization_id = $1 and run_id = $2`,
      [fixture.organizationId, run.runId],
    )).rows[0]!.id;
    const key = (workspace: string, runId = run.runId) => ({
      organizationId: fixture.organizationId,
      runId,
      workspace,
    });
    const inTransaction = <T>(
      work: Parameters<typeof withPgTransaction<T>>[1],
    ) => withPgTransaction(fixture.runtimePgDatabase, work);
    const append = (
      workspace: string,
      baseRevision: string,
      revision: string,
      access: "read" | "write" = "write",
    ) =>
      inTransaction((client) =>
        appendWorkspaceRevision(client, {
          ...key(workspace),
          runStepId: stepId,
          capture: { baseRevision, revision },
          access,
        })
      );
    const outcome = (result: { ok: boolean; code?: string }) =>
      result.ok ? "ok" : result.code;

    assertEquals(
      outcome(await append("footage", "r0", "r1")),
      "WORKSPACE_NOT_STARTED",
    );
    const started = await inTransaction((client) =>
      startWorkspaceChain(client, {
        ...key("footage"),
        kind: "files",
        revision: "r0",
      })
    );
    assertEquals(started.ok && started.head, "r0");
    assertEquals(
      await inTransaction((client) =>
        startWorkspaceChain(client, {
          ...key("footage"),
          kind: "files",
          revision: "r0",
        })
      ),
      started,
    );
    assertEquals(
      outcome(
        await inTransaction((client) =>
          startWorkspaceChain(client, {
            ...key("footage"),
            kind: "files",
            revision: "other",
          })
        ),
      ),
      "WORKSPACE_START_DIFFERS",
    );

    assertEquals(outcome(await append("footage", "r0", "r1")), "ok");
    assertEquals(
      outcome(await append("footage", "r0", "r2")),
      "WORKSPACE_BASE_STALE",
    );
    assertEquals(
      outcome(await append("footage", "r1", "r1")),
      "WORKSPACE_REVISION_UNCHANGED",
    );
    assertEquals(
      outcome(await append("footage", "r1", "r2", "read")),
      "WORKSPACE_READ_ONLY",
    );
    assertEquals(outcome(await append("footage", "r1", "r2")), "ok");
    assertEquals(
      await inTransaction((client) => workspaceHead(client, key("footage"))),
      "r2",
    );

    await inTransaction((client) =>
      startWorkspaceChain(client, {
        ...key("notes"),
        kind: "files",
        revision: "n0",
      })
    );
    assertEquals(
      await inTransaction((client) => workspaceHeads(client, key("footage"))),
      { footage: { revision: "r2" }, notes: { revision: "n0" } },
    );

    const replayed = await inTransaction((client) =>
      startWorkspaceChain(client, {
        ...key("footage"),
        kind: "files",
        revision: "r0",
      })
    );
    assertEquals(replayed.ok && replayed.head, "r2");
    assertEquals(
      outcome(
        await inTransaction((client) =>
          startWorkspaceChain(client, {
            ...key("footage"),
            kind: "repository",
            revision: "r0",
          })
        ),
      ),
      "WORKSPACE_START_DIFFERS",
    );

    const appended = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const secondBackend = Promise.withResolvers<number>();
    const first = inTransaction(async (client) => {
      const result = await appendWorkspaceRevision(client, {
        ...key("notes"),
        runStepId: stepId,
        capture: { baseRevision: "n0", revision: "n1" },
        access: "write",
      });
      appended.resolve();
      await commit.promise;
      return result;
    });
    await appended.promise;
    let secondSettled = false;
    const second = inTransaction(async (client) => {
      const backend = await client.query<{ pid: number }>(
        `select pg_backend_pid() as pid`,
      );
      secondBackend.resolve(backend.rows[0]!.pid);
      return await appendWorkspaceRevision(client, {
        ...key("notes"),
        runStepId: stepId,
        capture: { baseRevision: "n0", revision: "n2" },
        access: "write",
      });
    }).finally(() => {
      secondSettled = true;
    });
    try {
      const pid = await secondBackend.promise;
      const deadline = Date.now() + 30_000;
      while (!secondSettled && Date.now() < deadline) {
        const blocked = await fixture.pgDatabase.query<{ blockers: number }>(
          `select cardinality(pg_blocking_pids($1)) as blockers`,
          [pid],
        );
        if (blocked.rows[0]!.blockers > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } finally {
      commit.resolve();
    }
    assertEquals((await Promise.all([first, second])).map(outcome), [
      "ok",
      "WORKSPACE_BASE_STALE",
    ]);
    assertEquals(
      await inTransaction((client) => workspaceHead(client, key("notes"))),
      "n1",
    );

    const otherRun = await seedRun(fixture, fixture.taskId);
    assertEquals(
      await inTransaction((client) =>
        workspaceHead(client, key("footage", otherRun.runId))
      ),
      null,
    );
    await seedStep(fixture, otherRun, "elsewhere");
    const foreignStepId = (await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.run_steps where organization_id = $1 and run_id = $2`,
      [fixture.organizationId, otherRun.runId],
    )).rows[0]!.id;
    await assertRejects(() =>
      inTransaction((client) =>
        appendWorkspaceRevision(client, {
          ...key("footage"),
          runStepId: foreignStepId,
          capture: { baseRevision: "r2", revision: "r3" },
          access: "write",
        })
      )
    );
    assertEquals(
      await inTransaction((client) => workspaceHead(client, key("footage"))),
      "r2",
    );
  } finally {
    await cleanupAuthFixture(fixture.pgDatabase, [fixture.email]);
    await fixture.close();
  }
});

const GIT_TABLES = [
  "check_runs",
  "delivery_decisions",
  "deployments",
  "integration_remote_facts",
  "merge_entries",
  "prepared_operations",
  "pull_request_line_counts",
  "pull_request_merge_attempts",
  "pull_requests",
  "repositories",
  "repository_onboardings",
  "repository_profile_observations",
  "review_cycles",
  "update_checkpoints",
];

test("only repository, delivery and release tables have a column named for git (#438)", async () => {
  const fixture = await openSocketFixture();
  try {
    const columns = await fixture.pgDatabase.query<
      { table_name: string; column_name: string }
    >(
      `select table_name, column_name
         from information_schema.columns
        where table_schema = 'bakery'
          and column_name ~ '(^|_)(sha|commit|branch)(_|$)'
        order by table_name, column_name`,
    );
    assertEquals(
      [...new Set(columns.rows.map((row) => row.table_name))],
      GIT_TABLES,
    );
  } finally {
    await fixture.close();
  }
});
