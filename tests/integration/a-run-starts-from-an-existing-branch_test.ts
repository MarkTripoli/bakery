import { test } from "node:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { gitText } from "../helpers/harness.ts";
import { serveChallengedGitRepositories } from "../helpers/git-http-server.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { runContinuesFrom } from "../../packages/contracts/src/continued-pull-request.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { resolveOrganizationActor } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import type { ConnectedRepositoryDependencies } from "../../apps/server/src/modules/projects/connected-source.ts";
import {
  createRunCommand,
  prepareRunBaseRefresh,
} from "../../apps/server/src/modules/work/run-command.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import { startFreshFromPinnedBase } from "../../apps/worker/src/harness-common.ts";
import {
  admitPresetRun,
  createPresetTask,
  presetBudgetEnv,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";

const BRANCH = "feature/named";

async function commit(dir: string, name: string): Promise<string> {
  await writeFile(`${dir}/${name}`, name);
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-q", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function openOrigin(repositoryId: string) {
  const root = await makeTempDir({ prefix: "start-branch-it-" });
  const work = `${root}/work`;
  const bare = `${root}/preset-owner/preset-${repositoryId}.git`;
  await mkdir(`${root}/preset-owner`);
  await gitText(root, ["init", "-q", "-b", "main", work]);
  await gitText(work, ["config", "user.email", "run@bakery.local"]);
  await gitText(work, ["config", "user.name", "Run"]);
  const baseSha = await commit(work, "base.txt");
  await gitText(work, ["checkout", "-q", "-b", BRANCH]);
  const olderSha = await commit(work, "first.txt");
  const headSha = await commit(work, "second.txt");
  await gitText(work, ["checkout", "-q", "main"]);
  const mainSha = await commit(work, "main-moved.txt");
  await gitText(root, ["clone", "-q", "--bare", work, bare]);
  return { root, work, bare, baseSha, olderSha, headSha, mainSha };
}

async function connect(
  fixture: WorkerFixture,
  repositoryId: string,
): Promise<void> {
  const [registrationId, installationId, clientSecretId, privateKeyId] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const db = fixture.pgDatabase;
  await db.query(
    `insert into bakery.secrets (id, name) values
       ($1, 'start-branch-client-secret'), ($2, 'start-branch-private-key')`,
    [clientSecretId, privateKeyId],
  );
  await db.query(
    `insert into bakery.integration_app_registrations (
       id, provider, external_app_id, slug, name, client_id, owner_login,
       owner_id, owner_type, html_url, permissions, events,
       client_secret_id, private_key_secret_id, status, registered_by
     ) values ($1, 'github', 1, 'bakery-start-branch', 'Bakery start branch',
       'Iv1.startbranch', 'preset-owner', 1, 'Organization',
       'https://github.com/apps/bakery-start-branch', '{}'::jsonb,
       '[]'::jsonb, $2, $3, 'registered', $4)`,
    [registrationId, clientSecretId, privateKeyId, fixture.principalId],
  );
  await db.query(
    `insert into bakery.integration_installations (
       id, provider, registration_id, external_authorization_id,
       external_account_id, account_login, account_type,
       repository_selection, granted_permissions, status
     ) values ($1, 'github', $2, '7', '1', 'preset-owner', 'Organization',
       'selected', '{"contents":"read"}'::jsonb, 'enabled')`,
    [installationId, registrationId],
  );
  await db.query(
    `insert into bakery.integration_connections (
       id, organization_id, provider, installation_id,
       external_authorization_id, external_account_id, label,
       adapter_version, granted_permissions, status, health, created_by
     )
     select integration_connection_id, organization_id, 'github', $2, '7', '1',
            'preset-owner', 'github@start-branch',
            '{"contents":"read"}'::jsonb, 'enabled', 'healthy', $3
       from bakery.repositories where id = $1`,
    [repositoryId, installationId, fixture.principalId],
  );
}

async function actingAs(
  fixture: WorkerFixture,
  taskId: string,
  transaction: PgTransactionClient,
): Promise<ActionContext> {
  const actor = await resolveOrganizationActor(
    transaction,
    fixture.principalId as never,
    fixture.organizationId as never,
  );
  return {
    request: new Request("https://internal.invalid/start-branch-test"),
    params: { id: taskId },
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID().replaceAll("-", ""),
    signal: new AbortController().signal,
    principal: actor.subject,
    authority: actor,
    transaction,
    commandMetadata: {
      operation: "runs.create",
      idempotencyKey: `start-branch-${crypto.randomUUID()}`,
      target: `/v1/tasks/${taskId}/runs`,
    },
  } as ActionContext;
}

async function startRun(
  fixture: WorkerFixture,
  connected: ConnectedRepositoryDependencies,
  taskId: string,
  body: Record<string, unknown>,
) {
  const input = contractSchemas.RunCreate.parse(body);
  const afterCommit = await withPgTransaction(
    fixture.pgDatabase,
    async (transaction) =>
      await prepareRunBaseRefresh(
        await actingAs(fixture, taskId, transaction),
        input,
        undefined,
        undefined,
        connected,
      ),
  );
  const prepared = await afterCommit?.();
  return await withPgTransaction(
    fixture.pgDatabase,
    async (transaction) =>
      await createRunCommand(
        Object.assign(await actingAs(fixture, taskId, transaction), {
          prepared,
        }),
        input,
      ),
  );
}

function refusalOf(error: StandardError): string | undefined {
  const params = error.params as
    | { reason?: string; issues?: { code: string }[] }
    | undefined;
  return params?.issues?.[0]?.code ?? params?.reason;
}

test("a run starts on an existing branch, its candidate holds the branch's commits, and a refused start leaves no run", () =>
  withWorkerFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(fixture, fixture, "start-branch");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    await connect(fixture, repository.repositoryId);
    const origin = await openOrigin(repository.repositoryId);
    const served = await serveChallengedGitRepositories(
      origin.root,
      () => true,
    );
    const connected: ConnectedRepositoryDependencies = {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: served.origin,
      readMergeBase: (_repository, commits) =>
        gitText(origin.bare, ["merge-base", commits.base, commits.head]).catch(
          () => null,
        ),
    };
    try {
      const task = await createPresetTask(fixture, fixture, repository);
      const run = await startRun(
        fixture,
        connected,
        task.id,
        presetRunBody(repository, { startBranch: BRANCH }),
      );
      const snapshot = (await fixture.pgDatabase.query<{
        snapshot: Record<string, unknown>;
      }>("select snapshot from bakery.workflow_runs where id = $1", [run.id]))
        .rows[0]!.snapshot;
      assertEquals(snapshot.startBranch, { branch: BRANCH, pushes: true });
      assertEquals(runContinuesFrom(snapshot), origin.headSha);

      await admitPresetRun(fixture.pgDatabase, fixture, {
        id: run.id,
        workflowVersionId: run.workflowVersionId!,
      });
      const job = (await fixture.pgDatabase.query<{
        input: Record<string, unknown>;
      }>(
        `select job.input from bakery.jobs job
           join bakery.run_steps step on step.id = job.run_step_id
          where step.run_id = $1 and job.action = 'harness.implement'`,
        [run.id],
      )).rows[0]!;
      assertEquals(job.input.continueFrom, origin.headSha);

      const copy = `${origin.root}/copy`;
      await gitText(origin.root, ["clone", "-q", origin.work, copy]);
      await gitText(copy, ["config", "user.email", "run@bakery.local"]);
      await gitText(copy, ["config", "user.name", "Run"]);
      await gitText(copy, ["fetch", "-q", "origin", origin.headSha]);
      const outcome = await startFreshFromPinnedBase(
        copy,
        {
          ...withRunIdentity({}, {
            action: "harness.implement",
            startFresh: false,
            continueFrom: String(job.input.continueFrom),
            repository: true,
            runId: run.id,
          }),
          repositoryProfile: { baseSha: origin.mainSha },
        },
        "attempt-start-branch",
        "TEST_HARNESS",
      );
      assertEquals(outcome, null);
      const candidate = await commit(copy, "candidate.txt");
      assertEquals(
        await gitText(copy, ["merge-base", candidate, origin.headSha]),
        origin.headSha,
      );

      const olderTask = await createPresetTask(fixture, fixture, repository);
      const older = await startRun(
        fixture,
        connected,
        olderTask.id,
        presetRunBody(repository, {
          startBranch: BRANCH,
          startSha: origin.olderSha,
        }),
      );
      const olderSnapshot = (await fixture.pgDatabase.query<{
        snapshot: Record<string, unknown>;
      }>("select snapshot from bakery.workflow_runs where id = $1", [older.id]))
        .rows[0]!.snapshot;
      assertEquals(olderSnapshot.startBranch, {
        branch: BRANCH,
        pushes: false,
      });
      assertEquals(runContinuesFrom(olderSnapshot), origin.olderSha);

      const refused = await createPresetTask(fixture, fixture, repository);
      const assertRefused = async (
        extra: Record<string, unknown>,
        reason: string,
      ) => {
        const error = await assertRejects(
          () =>
            startRun(
              fixture,
              connected,
              refused.id,
              presetRunBody(repository, extra),
            ),
          StandardError,
        );
        assertEquals(refusalOf(error), reason);
        const runs = await fixture.pgDatabase.query(
          "select id from bakery.workflow_runs where task_id = $1",
          [refused.id],
        );
        assertEquals(runs.rows.length, 0, reason);
      };
      await assertRefused({ startBranch: "feature/gone" }, "branch_not_found");
      await assertRefused({ startBranch: "main" }, "start_branch_is_default");
      await assertRefused(
        { startBranch: BRANCH, startSha: origin.mainSha },
        "start_sha_not_on_branch",
      );
      await assertRefused(
        { startSha: origin.headSha },
        "start_sha_needs_branch",
      );
      await assertRefused(
        { startBranch: BRANCH, startFresh: true },
        "start_branch_conflicts_with_start_fresh",
      );
      const linked = await fixture.pgDatabase.query(
        `insert into bakery.pull_requests (
           id, organization_id, task_id, repository_id, provider_number, url,
           head_sha, base_sha, status, head_branch, version
         ) values (gen_random_uuid(), $1, $2, $3, 12,
           'https://github.com/preset-owner/preset/pull/12', $4, $5, 'open',
           $6, 1)`,
        [
          fixture.organizationId,
          task.id,
          repository.repositoryId,
          origin.headSha,
          origin.mainSha,
          BRANCH,
        ],
      );
      assert(linked.rowCount === 1);
      await assertRefused(
        { startBranch: BRANCH },
        "start_branch_pull_request_elsewhere",
      );
    } finally {
      await served.close();
      await rm(origin.root, { recursive: true });
    }
  }, { env: presetBudgetEnv }));
