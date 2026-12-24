import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { withFreeformWorkspace } from "../../apps/worker/src/freeform-checkout.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import { startRevisionMatchesRun } from "../../packages/persistence/src/repository-admission.ts";
import {
  authorizeBaseBundle,
  resolveBaseBundle,
} from "../../apps/server/src/modules/projects/base-bundle-route.ts";
import { sha256Hex } from "../../apps/server/src/modules/execution/shared.ts";
import type {
  HostRow,
  PgTransactionClient,
} from "../../apps/server/src/modules/execution/shared.ts";
import {
  runPushTarget,
  startPointForNamedBranch,
} from "../../apps/server/src/modules/delivery/continued-pull-request.ts";
import { assertStartBranchRequest } from "../../apps/server/src/modules/projects/start-branch.ts";

const REPOSITORY = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const SESSION = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const PINNED = "c".repeat(40);
const HEAD = "d".repeat(40);
const OLDER = "e".repeat(40);

function snapshotAt(headSha: string, pushes: boolean) {
  return {
    continuesBranch: {
      repositoryId: REPOSITORY,
      branch: "feature/named",
      headSha,
    },
    startBranch: { branch: "feature/named", pushes },
  };
}

function answering(rows: readonly unknown[]): PgTransactionClient {
  return {
    query: () => Promise.resolve({ rows }),
  } as unknown as PgTransactionClient;
}

test("a planning step checks out the named branch and reads a file only it has", async () => {
  const repo = await prepareScratchRepository("start-branch-r-");
  const state = await mkdtemp(join(tmpdir(), "start-branch-s-"));
  try {
    await writeFile(join(repo.dir, "base.txt"), "base\n");
    await gitText(repo.dir, ["add", "base.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "base"]);
    const base = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["checkout", "--quiet", "-b", "feature/named"]);
    await writeFile(join(repo.dir, "branch-only.txt"), "from the branch\n");
    await gitText(repo.dir, ["add", "branch-only.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "branch"]);
    const head = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["checkout", "--quiet", "main"]);
    let read = "";
    const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
    const outcome = await withFreeformWorkspace(
      {
        attemptId: "attempt-start-branch",
        input: {
          repositoryId: REPOSITORY,
          startRevision: head,
          repositoryProfile: { baseSha: base },
        },
      } as unknown as JobAssignment,
      { repository: () => Promise.resolve(repo.dir), stateDir: state },
      AbortSignal.timeout(60_000),
      async (workspace) => {
        read = await readFile(join(workspace!, "branch-only.txt"), "utf8");
        return finished;
      },
    );
    assertEquals(outcome, finished);
    assertEquals(read, "from the branch\n");
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a repository planning job of a named-branch run is given the starting commit, and admission checks it", () => {
  const snapshot = snapshotAt(HEAD, true);
  const input = { repositoryId: REPOSITORY, repositoryProfile: {} };
  const identity = {
    action: "agent.freeform",
    startFresh: false,
    startRevision: HEAD,
    repository: true,
    runId: "run",
  };
  const given = withRunIdentity(input, identity);
  assertEquals(given, { ...input, startRevision: HEAD });
  assertEquals(
    withRunIdentity({ ...input, revision: OLDER }, identity).startRevision,
    undefined,
  );
  assertEquals(
    startRevisionMatchesRun(given, snapshot, "agent.freeform"),
    true,
  );
  assertEquals(
    startRevisionMatchesRun(input, snapshot, "agent.freeform"),
    false,
  );
  assertEquals(
    startRevisionMatchesRun(
      { ...input, startRevision: OLDER },
      snapshot,
      "agent.freeform",
    ),
    false,
  );
  assertEquals(startRevisionMatchesRun(given, {}, "agent.freeform"), false);
});

test("the base bundle route serves a planning job the starting commit of its named branch", async () => {
  const attempt = {
    id: "attempt",
    organizationId: "org",
    jobId: "job",
    workerHostId: "host",
    workerSessionId: SESSION,
    workerSessionGeneration: "3",
    fence: "7",
    leaseTokenHash: await sha256Hex("lease"),
    leaseExpiresAt: new Date(Date.now() + 60_000),
    leaseExpired: false,
    status: "running",
    lastEventSeq: "0",
    jobCurrentFence: "7",
  };
  const job = {
    status: "running",
    cancel_requested_at: null,
    input: {
      startRevision: HEAD,
      repositoryProfile: { repositoryId: REPOSITORY, baseSha: PINNED },
    },
  };
  const transaction = {
    query: (sql: string) => {
      const rows = sql.includes("from bakery.job_attempts attempt")
        ? [attempt]
        : sql.includes("from bakery.artifact_versions version")
        ? []
        : sql.includes("from bakery.jobs")
        ? [job]
        : [{ owner: "acme", name: "app", defaultBranch: "main" }];
      return Promise.resolve({ rows });
    },
  } as unknown as PgTransactionClient;
  const connected = {
    prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
    gitOrigin: "https://github.com",
  };
  const grant = await authorizeBaseBundle(
    transaction,
    {
      tokenHash: "unused",
      host: {
        id: "host",
        organization_id: "org",
        protocol_version: 2,
        worker_session_id: SESSION,
        worker_session_generation: "3",
      } as HostRow,
    },
    "attempt",
    {
      leaseToken: "lease",
      fence: "7",
      workerSessionId: SESSION,
      workerSessionGeneration: "3",
    },
    connected,
    HEAD,
  );
  const served = await resolveBaseBundle(
    grant,
    connected,
    AbortSignal.timeout(5_000),
  );
  assertEquals(served.baseSha, HEAD);
});

test("a run pushes to the named branch from its head, and to its own branch from an older commit", async () => {
  assertEquals(
    await runPushTarget(
      answering([{ snapshot: snapshotAt(HEAD, true) }]),
      "org",
      "run",
    ),
    { repositoryId: REPOSITORY, branch: "feature/named", headSha: HEAD },
  );
  assertEquals(
    await runPushTarget(
      answering([{ snapshot: snapshotAt(OLDER, false) }]),
      "org",
      "run",
    ),
    null,
  );
});

test("the named branch's open pull request is continued only from its head and only by its own task", async () => {
  const resolved = {
    repositoryId: REPOSITORY,
    branch: "feature/named",
    startSha: HEAD,
    headSha: HEAD,
  };
  const own = answering([{ number: 9, task_id: "task" }]);
  assertEquals(
    await startPointForNamedBranch(own, "org", "task", resolved),
    {
      ...snapshotAt(HEAD, true),
      continuesPullRequest: {
        number: 9,
        repositoryId: REPOSITORY,
        branch: "feature/named",
        headSha: HEAD,
      },
    },
  );
  assertEquals(
    await startPointForNamedBranch(own, "org", "task", {
      ...resolved,
      startSha: OLDER,
    }),
    snapshotAt(OLDER, false),
  );
  const error = await assertRejects(
    () =>
      startPointForNamedBranch(
        answering([{ number: 9, task_id: "other" }]),
        "org",
        "task",
        resolved,
      ),
    StandardError,
  );
  assertEquals(
    (error.params as { issues: { code: string }[] }).issues[0]!.code,
    "start_branch_pull_request_elsewhere",
  );
});

test("a start branch request that cannot be honoured is refused with its reason", () => {
  const code = (input: Record<string, unknown>) => {
    try {
      assertStartBranchRequest({ executionMode: "repository", ...input });
      return null;
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      return (error.params as { issues: { code: string }[] }).issues[0]!.code;
    }
  };
  assertEquals(
    [
      code({ startBranch: "feature/named", executionMode: "cloud_only" }),
      code({ startBranch: "feature/named", startFresh: true }),
      code({ startSha: HEAD }),
      code({ startBranch: "feature/named", startSha: "Z".repeat(40) }),
      code({ startBranch: "a..b" }),
      code({ startBranch: "feature/named", startSha: HEAD }),
      code({}),
    ],
    [
      "start_branch_needs_repository",
      "start_branch_conflicts_with_start_fresh",
      "start_sha_needs_branch",
      "start_sha_invalid",
      "branch_name_invalid",
      null,
      null,
    ],
  );
});
