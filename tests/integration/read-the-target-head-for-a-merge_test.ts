import { rm } from "node:fs/promises";
import { test } from "node:test";
import {
  readTargetHead,
  type WorkerTransact,
} from "../../apps/server/src/modules/projects/base-bundle-route.ts";
import {
  type HostRow,
  type PgTransactionClient,
  sha256Hex,
} from "../../apps/server/src/modules/execution/shared.ts";
import { assertEquals } from "../helpers/assert.ts";
import { serveChallengedGitRepositories } from "../helpers/git-http-server.ts";
import { gitText } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";

const ORGANIZATION = "0d3c1b9a-8e7f-4a6b-9c5d-4e3f2a1b0c9d";
const HOST = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const SESSION = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const ATTEMPT = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const JOB = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
const REPOSITORY = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const TOKEN = "lease-token";

async function rowsByQuery(): Promise<readonly (readonly [string, object])[]> {
  return [
    ["from bakery.job_attempts attempt", {
      id: ATTEMPT,
      organizationId: ORGANIZATION,
      jobId: JOB,
      workerHostId: HOST,
      workerSessionId: SESSION,
      workerSessionGeneration: "3",
      fence: "7",
      leaseTokenHash: await sha256Hex(TOKEN),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      leaseExpired: false,
      status: "running",
      lastEventSeq: "0",
      jobCurrentFence: "7",
    }],
    ["from bakery.jobs", {
      status: "running",
      cancel_requested_at: null,
      taskId: "task",
      input: {
        repositoryProfile: {
          repositoryId: REPOSITORY,
          baseSha: "c".repeat(40),
        },
      },
    }],
    ["as branch", { branch: "main" }],
    ["from bakery.repositories r", {
      owner: "acme",
      name: "app",
      defaultBranch: "main",
      providerRepoId: "1",
      connectionId: "c",
      connectionStatus: "active",
      installationStatus: "enabled",
      installationExternalId: "9",
      registrationId: "r",
    }],
  ];
}

async function liveMergeTargetJob(): Promise<WorkerTransact> {
  const rows = await rowsByQuery();
  const transaction = {
    query: (sql: string) => {
      const row = rows.find(([fragment]) => sql.includes(fragment));
      return row === undefined
        ? Promise.reject(new Error(`unexpected query: ${sql}`))
        : Promise.resolve({ rows: [row[1]] });
    },
  } as unknown as PgTransactionClient;
  const host = {
    id: HOST,
    organization_id: ORGANIZATION,
    protocol_version: 2,
    worker_session_id: SESSION,
    worker_session_generation: "3",
  } as HostRow;
  return (work) => work(transaction, { tokenHash: "unused", host });
}

test("the target head is the repository's current default branch head", async () => {
  const root = await makeTempDir({ prefix: "target-head-" });
  const bare = `${root}/acme/app.git`;
  const work = `${root}/work`;
  await gitText(root, ["init", "-q", "--bare", "-b", "main", bare]);
  await gitText(root, ["init", "-q", "-b", "main", work]);
  await gitText(work, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@bakery.local",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "test: target",
  ]);
  await gitText(work, ["push", "-q", bare, "main"]);
  const served = await serveChallengedGitRepositories(root, () => true);
  try {
    const read = await readTargetHead(
      await liveMergeTargetJob(),
      {
        prepareToken: () =>
          Promise.resolve(() => Promise.resolve("read-token")),
        gitOrigin: served.origin,
      },
      {
        attemptId: ATTEMPT,
        proof: {
          leaseToken: TOKEN,
          fence: "7",
          workerSessionId: SESSION,
          workerSessionGeneration: "3",
        },
        signal: AbortSignal.timeout(20_000),
      },
    );
    assertEquals(read.baseSha, await gitText(work, ["rev-parse", "HEAD"]));
    assertEquals(read.repositoryId, REPOSITORY);
    assertEquals(read.mergeBase, null);
  } finally {
    await served.close();
    await rm(root, { recursive: true });
  }
});
