import { test } from "node:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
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
import {
  removeRunSeed,
  seedAttempt,
  seedRun,
} from "../helpers/workflow-step-run-seed.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { TaskImplementedAction } from "../../packages/contracts/src/implemented-actions.ts";
import { createWorkTaskHandlers } from "../../apps/server/src/modules/work/index.ts";
import { PostgresAuthorityRunner } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import { createTaskActionRegistry } from "../../apps/server/src/task-actions.ts";
import {
  createPushRunBranchStepRunner,
  RUN_BUNDLE_MEDIA_TYPE,
  runBranchName,
} from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";
import { ENDED_RUN_PUSH_STEP_KEY } from "../../apps/server/src/modules/delivery/push-ended-run-branch.ts";
import {
  brokeredGitLauncher,
  type GitLauncherRunner,
} from "../../apps/server/src/modules/delivery/run-branch-push.ts";

type RunStepView = {
  readonly stepKey: string;
  readonly status: string;
  readonly output: { branch?: string; headSha?: string } | null;
};

async function openRemote() {
  const root = await makeTempDir({ prefix: "push-limit-reached-it-" });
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
  return {
    root,
    remote,
    baseSha,
    headSha,
    bundle: new Uint8Array(await readFile(file)),
  };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

function passwordOf(authorization: string): string | null {
  const encoded = /^Basic (.+)$/.exec(authorization)?.[1];
  if (encoded === undefined) return null;
  const decoded = atob(encoded);
  const prefix = "x-access-token:";
  if (!decoded.startsWith(prefix)) return null;
  const password = decoded.slice(prefix.length);
  return password === "" ? null : password;
}

async function remoteBranch(remote: string, branch: string) {
  const listed = await gitText(remote, [
    "for-each-ref",
    "--format=%(objectname)",
    `refs/heads/${branch}`,
  ]);
  return listed === "" ? null : listed;
}

test("a run that ends limit_reached after committing has its branch on origin and the run read names it", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => passwordOf(authorization) !== null,
  );
  let organizationId: string | undefined;
  let seed: Awaited<ReturnType<typeof seedTaskAndRepository>> | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    organizationId = seed.organizationId;
    const database = fixture.runtimePgDatabase!;
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, organizationId, runId);
    const artifactId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.artifacts (id, organization_id, task_id,
         artifact_type, name)
       values ($1, $2, $3, 'other', $4)`,
      [artifactId, organizationId, seed.taskId, `${artifactId}.bundle`],
    );
    await fixture.pgDatabase.query(
      `insert into bakery.artifact_versions (organization_id, artifact_id,
         task_id, revision, author_id, subject_revision,
         subject_base_revision, metadata, content, sha256, size_bytes,
         media_type, run_id, attempt_id, publication_status)
       values ($1, $2, $3, 1, $4, $5, $6, '{"immutable":true}', $7, $8, $9,
         $10, $11, $12, 'current')`,
      [
        organizationId,
        artifactId,
        seed.taskId,
        fixture.adminId,
        remote.headSha,
        remote.baseSha,
        remote.bundle,
        await sha256(remote.bundle),
        remote.bundle.byteLength,
        RUN_BUNDLE_MEDIA_TYPE,
        runId,
        attemptId,
      ],
    );
    await fixture.pgDatabase.query(
      "update bakery.job_attempts set status = 'completed' where id = $1",
      [attemptId],
    );
    await fixture.pgDatabase.query(
      `update bakery.run_steps
          set status = 'completed', output = $3::jsonb,
              started_at = clock_timestamp(), finished_at = clock_timestamp()
        where organization_id = $1 and run_id = $2`,
      [
        organizationId,
        runId,
        JSON.stringify({ baseSha: remote.baseSha, headSha: remote.headSha }),
      ],
    );
    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'failed' where id = $1",
      [runId],
    );

    const runnerWith = (runLauncher?: GitLauncherRunner) =>
      createPushRunBranchStepRunner({
        database,
        registration: {
          database,
          github: fixture.github.client,
          secretsKey: fixture.secretsKey,
          broker: fixture.broker,
        },
        remoteUrl: () => `${served.origin}/remote.git`,
        git: {
          ...(runLauncher === undefined ? {} : { runLauncher }),
          approveRemote: (remoteUrl) =>
            Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
        },
      });
    const branch = runBranchName(runId);

    const rejecting: GitLauncherRunner = async (args, stdin) =>
      args[0] === "push-auth"
        ? {
          code: 1,
          stdout: new Uint8Array(),
          stderr: new TextEncoder().encode("remote: permission denied"),
        }
        : await brokeredGitLauncher(args, stdin);
    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (line: string) => {
      warnings.push(line);
    };
    try {
      await runnerWith(rejecting).afterRunEnded!(runId);
    } finally {
      console.warn = warn;
    }
    assertEquals(await remoteBranch(remote.remote, branch), null);
    assertEquals(warnings.length, 1);
    assertEquals(JSON.parse(warnings[0]!).detail, "RUN_BRANCH_PUSH_FAILED");
    const status = await fixture.pgDatabase.query<{ status: string }>(
      "select status from bakery.workflow_runs where id = $1",
      [runId],
    );
    assertEquals(status.rows[0]?.status, "failed");

    await runnerWith().afterRunEnded!(runId);
    assertEquals(await remoteBranch(remote.remote, branch), remote.headSha);
    await runnerWith().afterRunEnded!(runId);

    const registry = createTaskActionRegistry(
      createWorkTaskHandlers("push-limit-reached-test-secret"),
      { authorityRunner: new PostgresAuthorityRunner(database) },
    );
    const context: ActionContext = {
      request: new Request(`http://test/v1/runs/${runId}/steps`, {
        headers: { "Bakery-Organization-Id": organizationId },
      }),
      params: { id: runId },
      requestId: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
      signal: new AbortController().signal,
      principal: {
        principalId: fixture.adminId,
        principalType: "human",
        displayName: "Admin",
      },
    };
    const listed = await registry.execute(
      TaskImplementedAction.RunStepsList,
      context,
      {},
    ) as { items: RunStepView[] };
    const kept = listed.items.filter((step) =>
      step.stepKey === ENDED_RUN_PUSH_STEP_KEY
    );
    assertEquals(kept.length, 1);
    assertEquals(kept[0]?.status, "completed");
    assertEquals(kept[0]?.output?.branch, branch);
    assertEquals(kept[0]?.output?.headSha, remote.headSha);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await served.close();
    await fixture.finish();
    await rm(remote.root, { recursive: true });
  }
});
