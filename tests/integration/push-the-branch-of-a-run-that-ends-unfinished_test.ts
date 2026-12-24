import { test } from "node:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import type { Inngest } from "inngest";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import {
  removeSeed,
  seedTaskAndRepository,
} from "../helpers/github-intake/seed.ts";
import { serveChallengedGitRepositories } from "../helpers/git-http-server.ts";
import { gitText } from "../helpers/harness.ts";
import { seedPlanRun, setRow } from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { compiled, noop, REPO_ID } from "../helpers/workflow-interpreter.ts";
import {
  type Fixture,
  removeRunSeed,
  type Seed,
  seedAttempt,
  seedRun,
} from "../helpers/workflow-step-run-seed.ts";
import {
  createPushRunBranchStepRunner,
  RUN_BUNDLE_MEDIA_TYPE,
  runBranchName,
} from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";
import {
  createBakeryPostgresWorkflowRepository,
  createBakeryWorkflowRecovery,
} from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type { EngineStepRunner } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { readUnfinishedRunBranch } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";

async function openRemote() {
  const root = await makeTempDir({ prefix: "push-unfinished-it-" });
  const remote = `${root}/remote.git`;
  const work = `${root}/work`;
  await gitText(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await gitText(remote, ["config", "http.receivepack", "true"]);
  await gitText(root, ["init", "-q", "-b", "main", work]);
  await gitText(work, ["config", "user.email", "run@bakery.local"]);
  await gitText(work, ["config", "user.name", "Run"]);
  await writeFile(`${work}/base.txt`, "base");
  await gitText(work, ["add", "-A"]);
  await gitText(work, ["commit", "-q", "-m", "base"]);
  const baseSha = await gitText(work, ["rev-parse", "HEAD"]);
  await gitText(work, ["push", "-q", remote, "main"]);
  await writeFile(`${work}/change.txt`, "change");
  await gitText(work, ["add", "-A"]);
  await gitText(work, ["commit", "-q", "-m", "change"]);
  const headSha = await gitText(work, ["rev-parse", "HEAD"]);
  await gitText(work, ["update-ref", "refs/bakery/candidate", headSha]);
  const file = `${root}/run.bundle`;
  await gitText(work, [
    "bundle",
    "create",
    "-q",
    file,
    "refs/bakery/candidate",
    `^${baseSha}`,
  ]);
  const bundle = new Uint8Array(await readFile(file));
  return { root, remote, baseSha, headSha, bundle };
}

type Remote = Awaited<ReturnType<typeof openRemote>>;

async function seedBundle(
  fixture: Fixture,
  seed: Seed,
  runId: string,
  attemptId: string,
  remote: Remote,
) {
  const artifactId = crypto.randomUUID();
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(remote.bundle)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type,
       name)
     values ($1, $2, $3, 'other', $4)`,
    [artifactId, seed.organizationId, seed.taskId, `${artifactId}.bundle`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, subject_revision, subject_base_revision,
       metadata, content, sha256, size_bytes, media_type, run_id,
       attempt_id, publication_status)
     values ($1, $2, $3, 1, $4, $5, $6, '{"immutable":true}', $7, $8, $9, $10,
       $11, $12, 'current')`,
    [
      seed.organizationId,
      artifactId,
      seed.taskId,
      fixture.adminId,
      remote.headSha,
      remote.baseSha,
      remote.bundle,
      digest,
      remote.bundle.byteLength,
      RUN_BUNDLE_MEDIA_TYPE,
      runId,
      attemptId,
    ],
  );
}

const recoveryStep = {
  run: async (_id: string, work: () => Promise<unknown>) =>
    JSON.parse(JSON.stringify(await work() ?? null)),
  sendEvent: () => Promise.resolve(),
};

async function recover(
  database: Parameters<typeof createBakeryWorkflowRecovery>[0]["database"],
  engineSteps: EngineStepRunner,
) {
  const client = {
    createFunction: (_config: unknown, handler: unknown) => handler,
  } as unknown as Inngest;
  const handler = createBakeryWorkflowRecovery({
    client,
    database,
    engineSteps,
  }) as unknown as (input: { step: typeof recoveryStep }) => Promise<unknown>;
  await handler({ step: recoveryStep });
}

async function withUnfinishedRun(
  work: (run: {
    fixture: Fixture;
    push: EngineStepRunner;
    runId: string;
    end: (status: string) => Promise<unknown>;
    remoteHead: () => Promise<string>;
    namedBranch: () => Promise<string | null>;
    audit: (operation: string) => Promise<unknown>;
    headSha: string;
  }) => Promise<void>,
) {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => authorization.startsWith("Basic "),
  );
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const { organizationId } = seed;
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, organizationId, runId);
    await seedBundle(fixture, seed, runId, attemptId, remote);
    await fixture.pgDatabase.query(
      "update bakery.job_attempts set status = 'completed' where id = $1",
      [attemptId],
    );
    const push = createPushRunBranchStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
      remoteUrl: () => `${served.origin}/remote.git`,
      git: {
        approveRemote: (remoteUrl) =>
          Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
      },
    });
    await work({
      fixture,
      push,
      runId,
      headSha: remote.headSha,
      end: (status) =>
        fixture.pgDatabase.query(
          `update bakery.workflow_runs
              set status = $2,
                  finished_at = case when $3::boolean then now() end
            where id = $1`,
          [runId, status, status !== "paused"],
        ),
      remoteHead: () =>
        gitText(remote.remote, [
          "for-each-ref",
          "--format=%(objectname)",
          `refs/heads/${runBranchName(runId)}`,
        ]),
      namedBranch: () =>
        withPgTransaction(
          fixture.runtimePgDatabase!,
          async (transaction) => {
            const run = await transaction.query<{ status: string }>(
              "select status from bakery.workflow_runs where id = $1",
              [runId],
            );
            return await readUnfinishedRunBranch(transaction, organizationId, {
              id: runId,
              status: run.rows[0]!.status,
            });
          },
        ),
      audit: (operation) =>
        fixture.pgDatabase.query(
          `insert into bakery.audit_events (organization_id, principal_id,
             operation, resource_type, resource_id, outcome, request_id,
             trace_id, details)
           values ($1, $2, $3, 'workflow_run', $4, 'succeeded', $5, $6, '{}')`,
          [
            organizationId,
            fixture.adminId,
            operation,
            runId,
            crypto.randomUUID(),
            crypto.randomUUID().replaceAll("-", ""),
          ],
        ),
    });
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await served.close();
    await fixture.finish();
    await rm(remote.root, { recursive: true });
  }
}

test("a run that failed after changing files has its last commit on the run branch, and the run names it (#2383)", () =>
  withUnfinishedRun(async (run) => {
    await run.end("failed");
    await run.push.afterRunEnded!(run.runId);
    assertEquals(await run.remoteHead(), run.headSha);
    assertEquals(await run.namedBranch(), runBranchName(run.runId));
    await run.push.afterRunEnded!(run.runId);
    assertEquals(await run.namedBranch(), runBranchName(run.runId));
  }));

test("a paused run that is canceled is pushed from recovery (#2383)", () =>
  withUnfinishedRun(async (run) => {
    await run.end("paused");
    await recover(run.fixture.pgDatabase, run.push);
    assertEquals(await run.remoteHead(), "");
    await run.end("canceled");
    await recover(run.fixture.pgDatabase, run.push);
    assertEquals(await run.remoteHead(), run.headSha);
    assertEquals(await run.namedBranch(), runBranchName(run.runId));
  }));

test("a push from before a reopen is ignored, and a later push failure wins (#2383)", () =>
  withUnfinishedRun(async (run) => {
    await run.end("failed");
    await run.push.afterRunEnded!(run.runId);
    await run.audit("runs.reopen");
    assertEquals(await run.namedBranch(), null);
    await run.push.afterRunEnded!(run.runId);
    assertEquals(await run.namedBranch(), runBranchName(run.runId));
    await run.audit("unfinished_branch_push_failed");
    assertEquals(await run.namedBranch(), null);
  }));

test("a run failed by a stuck step gets its run end follow-up from recovery (#2383)", () =>
  withWorkerFixture(async (fixture) => {
    const followed: string[] = [];
    const runner: EngineStepRunner = {
      handles: () => true,
      pacing: () => ({ retryMs: 10_000, waitLimitMs: 60_000 }),
      run: () => Promise.resolve({ kind: "pending" }),
      afterRunEnded: (runId) => {
        followed.push(runId);
        return Promise.resolve();
      },
    };
    const seeded = await seedPlanRun(
      fixture,
      await compiled([
        noop("first"),
        {
          id: "push",
          uses: "delivery.push_run_branch",
          needs: ["first"],
          with: { repositoryId: REPO_ID, headSha: "a".repeat(40) },
        },
      ]),
    );
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const repository = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 3,
      engineSteps: runner,
    });
    const runId = seeded.job.runId;
    const key = await repository.findNext(runId, seeded.owner);
    assert(key !== undefined);
    await repository.admit(key, seeded.owner);
    await fixture.pgDatabase.query(
      `update bakery.run_steps
          set dispatch = jsonb_set(dispatch, '{stepWaitingSince}',
                                   to_jsonb('2020-01-01T00:00:00.000Z'::text))
        where run_id = $1 and step_key = 'push'`,
      [runId],
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set engine_owner_lease_expires_at = clock_timestamp() - interval '1 minute'
        where id = $1`,
      [runId],
    );
    await recover(fixture.pgDatabase, runner);
    assertEquals(followed, [runId]);
  }));
