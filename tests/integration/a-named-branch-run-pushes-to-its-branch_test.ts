import { test } from "node:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { gitText } from "../helpers/harness.ts";
import { serveChallengedGitRepositories } from "../helpers/git-http-server.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import {
  removeSeed,
  seedTaskAndRepository,
} from "../helpers/github-intake/seed.ts";
import {
  removeRunSeed,
  type Seed,
  seedAttempt,
  seedRun,
} from "../helpers/workflow-step-run-seed.ts";
import { createOpenPullRequestStepRunner } from "../../apps/server/src/modules/delivery/open-pull-request-step.ts";
import {
  createPushRunBranchStepRunner,
  RUN_BUNDLE_MEDIA_TYPE,
  runBranchName,
} from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";

const BRANCH = "feature/named";

async function commit(dir: string, name: string): Promise<string> {
  await writeFile(`${dir}/${name}`, name);
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-q", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function openRemote() {
  const root = await makeTempDir({ prefix: "named-branch-push-" });
  const remote = `${root}/remote.git`;
  const work = `${root}/work`;
  await gitText(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await gitText(remote, ["config", "http.receivepack", "true"]);
  await gitText(root, ["init", "-q", "-b", "main", work]);
  await gitText(work, ["config", "user.email", "run@bakery.local"]);
  await gitText(work, ["config", "user.name", "Run"]);
  await commit(work, "base.txt");
  await gitText(work, ["push", "-q", remote, "main"]);
  await gitText(work, ["checkout", "-q", "-b", BRANCH]);
  const startSha = await commit(work, "earlier.txt");
  await gitText(work, ["push", "-q", remote, BRANCH]);
  const headSha = await commit(work, "candidate.txt");
  await gitText(work, ["update-ref", "refs/bakery/candidate", headSha]);
  await gitText(work, [
    "bundle",
    "create",
    "-q",
    `${root}/run.bundle`,
    "refs/bakery/candidate",
    `^${startSha}`,
  ]);
  const bundle = new Uint8Array(await readFile(`${root}/run.bundle`));
  return { root, remote, startSha, headSha, bundle };
}

test("a named-branch run pushes to that branch and adopts its unregistered pull request, or pushes to its own branch from an older commit", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(remote.root, () => true);
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, seed.organizationId, runId);
    await fixture.pgDatabase.query(
      "update bakery.job_attempts set status = 'completed' where id = $1",
      [attemptId],
    );
    const artifactId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.artifacts (id, organization_id, task_id,
         artifact_type, name)
       values ($1, $2, $3, 'other', 'run.bundle')`,
      [artifactId, seed.organizationId, seed.taskId],
    );
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", remote.bundle)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    await fixture.pgDatabase.query(
      `insert into bakery.artifact_versions (organization_id, artifact_id,
         task_id, revision, author_id, subject_revision,
         subject_base_revision, metadata, content, sha256, size_bytes,
         media_type, run_id, attempt_id, publication_status)
       values ($1, $2, $3, 1, $4, $5, $6, '{"immutable":true}', $7, $8, $9,
         $10, $11, $12, 'current')`,
      [
        seed.organizationId,
        artifactId,
        seed.taskId,
        fixture.adminId,
        remote.headSha,
        remote.startSha,
        remote.bundle,
        digest,
        remote.bundle.byteLength,
        RUN_BUNDLE_MEDIA_TYPE,
        runId,
        attemptId,
      ],
    );
    const startedWith = async (pushes: boolean) => {
      await fixture.pgDatabase.query(
        "update bakery.workflow_runs set snapshot = $2::jsonb where id = $1",
        [
          runId,
          JSON.stringify({
            name: "open-pr",
            continuesBranch: {
              repositoryId: seed!.repositoryId,
              branch: BRANCH,
              headSha: remote.startSha,
            },
            startBranch: { branch: BRANCH, pushes },
          }),
        ],
      );
    };
    const registration = {
      database: fixture.runtimePgDatabase!,
      github: fixture.github.client,
      secretsKey: fixture.secretsKey,
      broker: fixture.broker,
    };
    const push = createPushRunBranchStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
      remoteUrl: () => `${served.origin}/remote.git`,
      git: {
        approveRemote: (remoteUrl) =>
          Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
      },
    });
    const step = {
      organizationId: seed.organizationId,
      runId,
      taskId: seed.taskId,
      repositoryId: seed.repositoryId,
      requestedBy: fixture.adminId,
      traceId: crypto.randomUUID().replaceAll("-", ""),
      stepKey: "deliver.push",
      iteration: 1,
      action: "delivery.push_run_branch",
      input: { headSha: remote.headSha },
    };
    const branchAt = (branch: string) =>
      gitText(remote.remote, ["rev-parse", `refs/heads/${branch}`]);
    const completedOn = (branch: string) => ({
      kind: "completed" as const,
      output: {
        repositoryId: seed!.repositoryId,
        branch,
        headSha: remote.headSha,
      },
    });

    await startedWith(false);
    assertEquals(await push.run(step), completedOn(runBranchName(runId)));
    assertEquals(await branchAt(BRANCH), remote.startSha);

    await startedWith(true);
    assertEquals(await push.run(step), completedOn(BRANCH));
    assertEquals(await branchAt(BRANCH), remote.headSha);

    const providerRepository = Number(connection.selected[0].external_id);
    const existing = fixture.github.seedPullRequest(providerRepository, {
      headSha: remote.headSha,
    });
    existing.headRef = BRANCH;
    existing.baseRef = "main";
    fixture.github.seedIssueDetail(providerRepository, existing.number, {
      title: "Opened outside Bakery",
      body: "Opened by hand.",
    });
    const open = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
    });
    const opened = await open.run({
      ...step,
      stepKey: "deliver.open",
      action: "delivery.open_pull_request",
      input: { headBranch: BRANCH },
    });
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    assertEquals(fixture.github.openedPullRequests().length, 0);
    const registered = await fixture.pgDatabase.query<
      { provider_number: number }
    >(
      "select provider_number from bakery.pull_requests where task_id = $1",
      [seed.taskId],
    );
    assertEquals(registered.rows, [{ provider_number: existing.number }]);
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
