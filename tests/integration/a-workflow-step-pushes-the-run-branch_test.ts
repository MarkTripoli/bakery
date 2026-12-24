import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";
import { readFile, rm, writeFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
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
  type Fixture,
  removeRunSeed,
  type Seed,
  seedAttempt,
  seedRun,
  seedViewer,
} from "../helpers/workflow-step-run-seed.ts";
import { createOpenPullRequestStepRunner } from "../../apps/server/src/modules/delivery/open-pull-request-step.ts";
import {
  brokeredGitLauncher,
  type GitLauncherRunner,
} from "../../apps/server/src/modules/delivery/run-branch-push.ts";
import {
  createPushRunBranchStepRunner,
  RUN_BUNDLE_MEDIA_TYPE,
} from "../../apps/server/src/modules/delivery/push-run-branch-step.ts";
import { postgresUnfinishedRunStore } from "../../apps/server/src/modules/delivery/push-unfinished-run-branch.ts";
import type { openPullRequestForRun } from "../../apps/server/src/modules/delivery/pull-request-registration.ts";

type Remote = {
  root: string;
  remote: string;
  baseSha: string;
  headSha: string;
  bundle: Uint8Array;
  repairedSha: string;
  repairBundle: Uint8Array;
};

async function openRemote(): Promise<Remote> {
  const root = await makeTempDir({ prefix: "push-run-branch-it-" });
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
  const bundleSince = async (base: string, tip: string) => {
    await gitText(work, ["update-ref", "refs/bakery/candidate", tip]);
    const file = `${root}/run.bundle`;
    await gitText(work, [
      "bundle",
      "create",
      "-q",
      file,
      "refs/bakery/candidate",
      `^${base}`,
    ]);
    return new Uint8Array(await readFile(file));
  };
  const bundle = await bundleSince(baseSha, headSha);
  await writeFile(`${work}/change.txt`, "repaired");
  await gitText(work, ["commit", "-q", "-a", "-m", "repair"]);
  const repairedSha = await gitText(work, ["rev-parse", "HEAD"]);
  const repairBundle = await bundleSince(headSha, repairedSha);
  return {
    root,
    remote,
    baseSha,
    headSha,
    bundle,
    repairedSha,
    repairBundle,
  };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function seedBundle(
  fixture: Fixture,
  seed: Seed,
  runId: string,
  attemptId: string,
  published: Pick<Remote, "baseSha" | "headSha" | "bundle">,
): Promise<void> {
  const artifactId = crypto.randomUUID();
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
      published.headSha,
      published.baseSha,
      published.bundle,
      await sha256(published.bundle),
      published.bundle.byteLength,
      RUN_BUNDLE_MEDIA_TYPE,
      runId,
      attemptId,
    ],
  );
}

async function setAttemptStatus(
  fixture: Fixture,
  attemptId: string,
  status: string,
): Promise<void> {
  await fixture.pgDatabase.query(
    "update bakery.job_attempts set status = $2 where id = $1",
    [attemptId, status],
  );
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

async function remoteBranch(remote: Remote, branch: string) {
  const listed = await gitText(remote.remote, [
    "for-each-ref",
    "--format=%(objectname)",
    `refs/heads/${branch}`,
  ]);
  return listed === "" ? null : listed;
}

test("a delivery.push_run_branch step pushes the run's bundle as a branch, and the pull request takes the task's title", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => passwordOf(authorization) !== null,
  );
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    await fixture.pgDatabase.query(
      `update bakery.tasks set title = 'Ship the run branch',
         description = 'Pushed from the run bundle.'
       where organization_id = $1 and id = $2`,
      [seed.organizationId, seed.taskId],
    );
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, seed.organizationId, runId);
    await seedBundle(fixture, seed, runId, attemptId, remote);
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
      input: { branch: "bakery/run-branch", headSha: remote.headSha },
    };
    assertEquals(push.handles("delivery.push_run_branch"), true);

    const viewerId = await seedViewer(fixture, seed.organizationId);
    const unpermitted = await push.run({ ...step, requestedBy: viewerId });
    assertEquals(
      [unpermitted.kind, (unpermitted as { code?: string }).code],
      ["failed", "AUTH_FORBIDDEN"],
    );
    assertEquals(await remoteBranch(remote, "bakery/run-branch"), null);

    const missing = await push.run({
      ...step,
      input: { branch: "bakery/run-branch", headSha: "f".repeat(40) },
    });
    assertEquals(
      [missing.kind, (missing as { code?: string }).code],
      ["failed", "RUN_BUNDLE_MISSING"],
    );

    for (const status of ["running", "failed", "canceled", "lost"]) {
      await setAttemptStatus(fixture, attemptId, status);
      const unfinished = await push.run(step);
      assertEquals(
        [unfinished.kind, (unfinished as { code?: string }).code],
        ["failed", "RUN_BUNDLE_MISSING"],
        status,
      );
    }
    assertEquals(await remoteBranch(remote, "bakery/run-branch"), null);
    await setAttemptStatus(fixture, attemptId, "completed");

    const pushed = await push.run(step);
    assertEquals(pushed, {
      kind: "completed",
      output: {
        repositoryId: seed.repositoryId,
        branch: "bakery/run-branch",
        headSha: remote.headSha,
      },
    }, JSON.stringify(pushed));
    assertEquals(
      await remoteBranch(remote, "bakery/run-branch"),
      remote.headSha,
    );
    assertEquals(await push.run(step), pushed);
    const presented = new Set(
      served.authorizations.flatMap((authorization) => {
        const password = authorization === null
          ? null
          : passwordOf(authorization);
        return password === null ? [] : [password];
      }),
    );
    assertEquals(presented.size > 0, true);
    for (const token of presented) {
      assertEquals(token.startsWith("ghs_"), true);
      assertEquals(fixture.github.issuedTokens.includes(token), true);
    }

    await seedBundle(fixture, seed, runId, attemptId, {
      baseSha: remote.headSha,
      headSha: remote.repairedSha,
      bundle: remote.repairBundle,
    });
    const repaired = await push.run({
      ...step,
      input: { branch: "bakery/repaired", headSha: remote.repairedSha },
    });
    assertEquals(repaired.kind, "completed", JSON.stringify(repaired));
    assertEquals(
      await remoteBranch(remote, "bakery/repaired"),
      remote.repairedSha,
    );

    const open = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
    });
    const opened = await open.run({
      ...step,
      stepKey: "deliver.open",
      action: "delivery.open_pull_request",
      input: { headBranch: "bakery/run-branch" },
    });
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    const requests = fixture.github.openedPullRequests();
    assertEquals(requests.length, 1);
    assertEquals(requests[0]!.head, "bakery/run-branch");
    assertEquals(requests[0]!.title, "Ship the run branch");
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

async function mergeMovedTarget(remote: Remote) {
  const work = `${remote.root}/work`;
  await gitText(work, ["checkout", "-q", "-b", "target", remote.baseSha]);
  await writeFile(`${work}/target.txt`, "target");
  await gitText(work, ["add", "-A"]);
  await gitText(work, ["commit", "-q", "-m", "target"]);
  const targetSha = await gitText(work, ["rev-parse", "HEAD"]);
  await gitText(work, ["push", "-q", remote.remote, "target:main"]);
  await gitText(work, ["checkout", "-q", "-b", "merged", remote.headSha]);
  await gitText(work, ["merge", "-q", "--no-ff", "-m", "merge", "target"]);
  const mergedSha = await gitText(work, ["rev-parse", "HEAD"]);
  await gitText(work, ["update-ref", "refs/bakery/candidate", mergedSha]);
  const file = `${remote.root}/merge.bundle`;
  await gitText(work, [
    "bundle",
    "create",
    "-q",
    file,
    "refs/bakery/candidate",
    `^${remote.headSha}`,
    `^${targetSha}`,
  ]);
  return { mergedSha, targetSha, bundle: new Uint8Array(await readFile(file)) };
}

async function seedMergeAttempt(
  fixture: Fixture,
  organizationId: string,
  runId: string,
  implementAttemptId: string,
): Promise<string> {
  const ids = {
    step: crypto.randomUUID(),
    job: crypto.randomUUID(),
    attempt: crypto.randomUUID(),
  };
  await fixture.pgDatabase.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input)
     values ($1, $2, $3, 'merge_target', 2, 0, 'running', '{}')`,
    [ids.step, organizationId, runId],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.jobs (id, organization_id, run_step_id, action, status,
       current_fence)
     values ($1, $2, $3, 'delivery.merge_target', 'running', 1)`,
    [ids.job, organizationId, ids.step],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.job_attempts (id, organization_id, job_id,
       worker_host_id, worker_session_id, worker_session_generation,
       attempt_no, fence, lease_token_hash, lease_expires_at, status)
     select $1, organization_id, $2, worker_host_id, worker_session_id,
            worker_session_generation, 1, 1, $3,
            clock_timestamp() + interval '5 minutes', 'running'
       from bakery.job_attempts where id = $4`,
    [ids.attempt, ids.job, `lease-${ids.attempt}`, implementAttemptId],
  );
  return ids.attempt;
}

async function seedVerification(
  fixture: Fixture,
  seed: Seed,
  headSha: string,
) {
  const artifactId = crypto.randomUUID();
  const content = new TextEncoder().encode(`verified ${headSha}`);
  const digest = await sha256(content);
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type,
       name)
     values ($1, $2, $3, 'other', $4)`,
    [artifactId, seed.organizationId, seed.taskId, `${artifactId}.md`],
  );
  const inserted = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, subject_revision, metadata, content,
       sha256, size_bytes, media_type, publication_status)
     values ($1, $2, $3, 1, $4, $5, '{"documentVerdict":"approve"}', $6, $7,
       $8, 'text/markdown', 'current')
     returning id`,
    [
      seed.organizationId,
      artifactId,
      seed.taskId,
      fixture.adminId,
      headSha,
      content,
      digest,
      content.byteLength,
    ],
  );
  return { artifactId, versionId: inserted.rows[0]!.id, sha256: digest };
}

test("after a conflicted merge the run's own head is pushed and the pull request names the files", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => passwordOf(authorization) !== null,
  );
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, seed.organizationId, runId);
    await seedBundle(fixture, seed, runId, attemptId, remote);
    await setAttemptStatus(fixture, attemptId, "completed");
    const mergeAttemptId = await seedMergeAttempt(
      fixture,
      seed.organizationId,
      runId,
      attemptId,
    );
    await setAttemptStatus(fixture, mergeAttemptId, "completed");
    await fixture.pgDatabase.query(
      `update bakery.run_steps set status = 'completed', output = $3::jsonb
        where organization_id = $1 and run_id = $2
          and step_key = 'merge_target'`,
      [
        seed.organizationId,
        runId,
        JSON.stringify({
          repositoryId: seed.repositoryId,
          headSha: remote.headSha,
          previousHeadSha: remote.headSha,
          targetSha: remote.baseSha,
          changed: false,
          conflictingFiles: ["change.txt"],
          omittedConflictingFiles: 0,
        }),
      ],
    );
    const unfinished = postgresUnfinishedRunStore(fixture.runtimePgDatabase!);
    assertEquals((await unfinished.read(runId))?.headSha, remote.headSha);
    const registration = {
      database: fixture.runtimePgDatabase!,
      github: fixture.github.client,
      secretsKey: fixture.secretsKey,
      broker: fixture.broker,
    };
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
      input: { branch: "bakery/conflicted", headSha: remote.headSha },
    };
    const pushed = await createPushRunBranchStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
      remoteUrl: () => `${served.origin}/remote.git`,
      git: {
        approveRemote: (remoteUrl) =>
          Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
      },
    }).run(step);
    assertEquals(pushed.kind, "completed", JSON.stringify(pushed));
    assertEquals(
      await remoteBranch(remote, "bakery/conflicted"),
      remote.headSha,
    );
    const opened = await createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
    }).run({
      ...step,
      stepKey: "deliver.open",
      action: "delivery.open_pull_request",
      input: { headBranch: "bakery/conflicted" },
    });
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    const [request] = fixture.github.openedPullRequests();
    assertEquals(request!.head, "bakery/conflicted");
    assertEquals(request!.body.includes("- `change.txt`"), true, request!.body);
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

test("a merged head is pushed and opened with the pre-merge evidence", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => passwordOf(authorization) !== null,
  );
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, seed.organizationId, runId);
    await seedBundle(fixture, seed, runId, attemptId, remote);
    await setAttemptStatus(fixture, attemptId, "completed");
    const merged = await mergeMovedTarget(remote);
    const mergeAttemptId = await seedMergeAttempt(
      fixture,
      seed.organizationId,
      runId,
      attemptId,
    );
    await seedBundle(fixture, seed, runId, mergeAttemptId, {
      baseSha: remote.headSha,
      headSha: merged.mergedSha,
      bundle: merged.bundle,
    });
    await setAttemptStatus(fixture, mergeAttemptId, "completed");
    await fixture.pgDatabase.query(
      `update bakery.run_steps set status = 'completed', output = $3::jsonb
        where organization_id = $1 and run_id = $2
          and step_key = 'merge_target'`,
      [
        seed.organizationId,
        runId,
        JSON.stringify({
          repositoryId: seed.repositoryId,
          headSha: merged.mergedSha,
          previousHeadSha: remote.headSha,
          targetSha: merged.targetSha,
          changed: true,
          conflictingFiles: [],
          omittedConflictingFiles: 0,
        }),
      ],
    );
    const registration = {
      database: fixture.runtimePgDatabase!,
      github: fixture.github.client,
      secretsKey: fixture.secretsKey,
      broker: fixture.broker,
    };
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
      input: { branch: "bakery/merged", headSha: merged.mergedSha },
    };
    const pushed = await createPushRunBranchStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
      remoteUrl: () => `${served.origin}/remote.git`,
      git: {
        approveRemote: (remoteUrl) =>
          Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
      },
    }).run(step);
    assertEquals(pushed.kind, "completed", JSON.stringify(pushed));
    assertEquals(
      await remoteBranch(remote, "bakery/merged"),
      merged.mergedSha,
    );

    const opens: unknown[] = [];
    const open = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration,
      open: (_database, _dependencies, request) => {
        opens.push([request.headSha, request.evidenceHeadSha]);
        return Promise.resolve(
          {} as Awaited<ReturnType<typeof openPullRequestForRun>>,
        );
      },
    });
    const openWith = async (verifiedSha: string) =>
      await open.run({
        ...step,
        stepKey: "deliver.open",
        action: "delivery.open_pull_request",
        input: {
          headBranch: "bakery/merged",
          headSha: merged.mergedSha,
          evidence: [await seedVerification(fixture, seed!, verifiedSha)],
          evidenceFacts: ["status=approve"],
        },
      });
    const stale = await openWith(remote.baseSha);
    assertEquals(
      [stale.kind, (stale as { code?: string }).code],
      ["failed", "PUBLICATION_GATE_REFUSED"],
    );
    assertEquals(opens, []);
    const opened = await openWith(remote.headSha);
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    assertEquals(opens, [[merged.mergedSha, remote.headSha]]);

    const unfinished = postgresUnfinishedRunStore(fixture.runtimePgDatabase!);
    assertEquals((await unfinished.read(runId))?.headSha, merged.mergedSha);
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

test("a delivery.push_run_branch step whose push exits non-zero fails at once with the reason, unless the remote already holds the head", async () => {
  const fixture = await openGitHubAppFixture();
  const remote = await openRemote();
  const served = await serveChallengedGitRepositories(
    remote.root,
    (authorization) => passwordOf(authorization) !== null,
  );
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const attemptId = await seedAttempt(fixture, seed.organizationId, runId);
    await seedBundle(fixture, seed, runId, attemptId, remote);
    await setAttemptStatus(fixture, attemptId, "completed");
    const runnerWith = (
      runLauncher: GitLauncherRunner,
    ) =>
      createPushRunBranchStepRunner({
        database: fixture.runtimePgDatabase!,
        registration: {
          database: fixture.runtimePgDatabase!,
          github: fixture.github.client,
          secretsKey: fixture.secretsKey,
          broker: fixture.broker,
        },
        remoteUrl: () => `${served.origin}/remote.git`,
        git: {
          runLauncher,
          approveRemote: (remoteUrl) =>
            Promise.resolve(`${new URL(remoteUrl).host}:127.0.0.1`),
        },
      });
    const step = (branch: string) => ({
      organizationId: seed!.organizationId,
      runId,
      taskId: seed!.taskId,
      repositoryId: seed!.repositoryId,
      requestedBy: fixture.adminId,
      traceId: crypto.randomUUID().replaceAll("-", ""),
      stepKey: "deliver.push",
      iteration: 1,
      action: "delivery.push_run_branch",
      input: { branch, headSha: remote.headSha },
    });
    const rejecting: GitLauncherRunner = async (args, stdin) =>
      args[0] === "push-auth"
        ? {
          code: 1,
          stdout: new Uint8Array(),
          stderr: new TextEncoder().encode("remote: permission denied"),
        }
        : await brokeredGitLauncher(args, stdin);
    const failed = await runnerWith(rejecting).run(step("bakery/rejected"));
    assertEquals(failed.kind, "failed", JSON.stringify(failed));
    const failure = failed as { code: string; message: string };
    assertEquals(failure.code, "RUN_BRANCH_PUSH_FAILED");
    assertEquals(failure.message.includes("exited 1"), true, failure.message);
    assertEquals(
      failure.message.includes("remote: permission denied"),
      true,
      failure.message,
    );
    assertEquals(await remoteBranch(remote, "bakery/rejected"), null);

    const lackingWorkflows: GitLauncherRunner = async (args, stdin) =>
      args[0] === "push-auth"
        ? {
          code: 1,
          stdout: new Uint8Array(),
          stderr: new TextEncoder().encode(
            " ! [remote rejected] HEAD -> bakery/workflow (refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission)",
          ),
        }
        : await brokeredGitLauncher(args, stdin);
    const refused = await runnerWith(lackingWorkflows).run(
      step("bakery/workflow"),
    );
    assertEquals(refused.kind, "failed", JSON.stringify(refused));
    const refusal = refused as { code: string; message: string };
    assertEquals(refusal.code, "RUN_BRANCH_WORKFLOWS_PERMISSION_MISSING");
    for (
      const named of [
        "workflows permission",
        ".github/workflows/ci.yml",
        remote.headSha,
        "bakery/workflow",
      ]
    ) {
      assertEquals(refusal.message.includes(named), true, refusal.message);
    }
    assertEquals(await remoteBranch(remote, "bakery/workflow"), null);
    const kept = await fixture.pgDatabase.query(
      `select publication_status, purged_at from bakery.artifact_versions
        where organization_id = $1 and run_id = $2 and media_type = $3`,
      [seed.organizationId, runId, RUN_BUNDLE_MEDIA_TYPE],
    );
    assertEquals(kept.rows, [
      { publication_status: "current", purged_at: null },
    ]);

    const landedThenFailed: GitLauncherRunner = async (args, stdin) => {
      const result = await brokeredGitLauncher(args, stdin);
      return args[0] === "push-auth" ? { ...result, code: 1 } : result;
    };
    const settled = await runnerWith(landedThenFailed).run(
      step("bakery/landed"),
    );
    assertEquals(settled.kind, "completed", JSON.stringify(settled));
    assertEquals(await remoteBranch(remote, "bakery/landed"), remote.headSha);

    const timingOut: GitLauncherRunner = (args, stdin) =>
      args[0] === "push-auth"
        ? Promise.reject(new DOMException("timed out", "TimeoutError"))
        : brokeredGitLauncher(args, stdin);
    const waiting = await runnerWith(timingOut).run(step("bakery/waiting"));
    assertEquals(waiting, { kind: "pending", reason: "git_launcher_timeout" });
    assertEquals(await remoteBranch(remote, "bakery/waiting"), null);

    const unreadable: GitLauncherRunner = (args, stdin) =>
      args[0] === "ls-remote-auth"
        ? Promise.resolve({
          code: 128,
          stdout: new Uint8Array(),
          stderr: new TextEncoder().encode("fatal: https://secret@host"),
        })
        : brokeredGitLauncher(args, stdin);
    const unread = await runnerWith(unreadable).run(step("bakery/unread"));
    assertEquals(unread, {
      kind: "pending",
      reason: "remote_branch_read_exit_128",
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
});
