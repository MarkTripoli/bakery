import { createHash } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  authorizeBaseBundle,
  pinnedBase,
  publishedBundleResponse,
  readBaseBundle,
  readTargetHead,
  repositoryBaseBundleRoute,
  resolveBaseBundle,
  type WorkerTransact,
} from "../../apps/server/src/modules/projects/base-bundle-route.ts";
import type {
  ExecutionRouteOptions,
  HostRow,
  PgTransactionClient,
  WorkerIdentity,
} from "../../apps/server/src/modules/execution/shared.ts";
import type { ConnectedRepositoryDependencies } from "../../apps/server/src/modules/projects/connected-source.ts";
import {
  type LeaseProof,
  leaseProof,
} from "../../apps/server/src/modules/execution/attempt-claim.ts";
import { sha256Hex } from "../../apps/server/src/modules/execution/shared.ts";
import { createGitHubMergeBaseReader } from "../../apps/server/src/modules/integrations/providers/github/merge-base.ts";

const ORG = "0d3c1b9a-8e7f-4a6b-9c5d-4e3f2a1b0c9d";
const HOST = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const SESSION = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const ATTEMPT = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const JOB = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
const REPOSITORY = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const PINNED = "c".repeat(40);
const TOKEN = "lease-token";

const lease: LeaseProof = {
  leaseToken: TOKEN,
  fence: "7",
  workerSessionId: SESSION,
  workerSessionGeneration: "3",
};

const host = {
  id: HOST,
  organization_id: ORG,
  protocol_version: 2,
  worker_session_id: SESSION,
  worker_session_generation: "3",
} as HostRow;

const identity: WorkerIdentity = { tokenHash: "unused", host };

type Scenario = {
  attempt?: Record<string, unknown>;
  job?: Record<string, unknown> | null;
  published?: Record<string, unknown>;
  mergedTarget?: boolean;
};

async function transactionFor(scenario: Scenario) {
  const queries: string[] = [];
  const attempt = {
    id: ATTEMPT,
    organizationId: ORG,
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
    ...scenario.attempt,
  };
  const job = scenario.job === undefined
    ? {
      status: "running",
      cancel_requested_at: null,
      input: {
        repositoryProfile: {
          repositoryId: REPOSITORY,
          baseSha: PINNED,
          revision: 1,
        },
      },
    }
    : scenario.job;
  const transaction = {
    query: (sql: string) => {
      queries.push(sql);
      if (sql.includes("from bakery.job_attempts attempt")) {
        return Promise.resolve({ rows: [attempt] });
      }
      if (sql.includes("target_step.output->>'targetSha'")) {
        return Promise.resolve({
          rows: scenario.mergedTarget === true ? [{}] : [],
        });
      }
      if (sql.includes("from bakery.artifact_versions version")) {
        return Promise.resolve({
          rows: scenario.published === undefined ? [] : [scenario.published],
        });
      }
      if (sql.includes("from bakery.jobs")) {
        return Promise.resolve({ rows: job === null ? [] : [job] });
      }
      if (sql.includes("as branch")) {
        return Promise.resolve({ rows: [{ branch: "main" }] });
      }
      if (sql.includes("from bakery.repositories r")) {
        return Promise.resolve({
          rows: [{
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
        });
      }
      return Promise.reject(new Error(`unexpected query: ${sql}`));
    },
  } as unknown as PgTransactionClient;
  return { transaction, queries };
}

const connected: ConnectedRepositoryDependencies = {
  prepareToken: () => Promise.resolve(() => Promise.resolve("read-token")),
  gitOrigin: "https://github.com",
};

async function authorize(
  scenario: Scenario,
  headers = lease,
  requested: string | null = null,
  dependencies: ConnectedRepositoryDependencies = connected,
  mergeBaseOnly = false,
) {
  const { transaction } = await transactionFor(scenario);
  const grant = await authorizeBaseBundle(
    transaction,
    identity,
    ATTEMPT,
    headers,
    dependencies,
    requested,
    mergeBaseOnly,
  );
  return await resolveBaseBundle(
    grant,
    dependencies,
    AbortSignal.timeout(5_000),
  );
}

async function refusal(scenario: Scenario, headers = lease) {
  const error = await assertRejects(
    () => authorize(scenario, headers),
    StandardError,
  );
  return error.code;
}

test("a live lease gets the job's own pinned commit from its connected repository", async () => {
  const read = await authorize({});
  assertEquals(read.baseSha, PINNED);
  assertEquals(read.source.token, "read-token");
  assertEquals(read.source.row.owner, "acme");
});

test("a fenced, foreign, stale or expired lease is refused before any repository read", async () => {
  assertEquals(await refusal({}, { ...lease, fence: "6" }), "LEASE_FENCED");
  assertEquals(
    await refusal({}, { ...lease, leaseToken: "other" }),
    "LEASE_FENCED",
  );
  assertEquals(
    await refusal({ attempt: { jobCurrentFence: "8" } }),
    "LEASE_FENCED",
  );
  assertEquals(
    await refusal({ attempt: { workerHostId: SESSION } }),
    "LEASE_FENCED",
  );
  assertEquals(
    await refusal({ attempt: { leaseExpired: true } }),
    "LEASE_EXPIRED",
  );
  assertEquals(
    await refusal({}, { ...lease, workerSessionGeneration: "2" }),
    "LEASE_FENCED",
  );
});

test("a canceled or settled job gets no bundle", async () => {
  assertEquals(
    await refusal({
      job: { status: "running", cancel_requested_at: new Date(), input: {} },
    }),
    "CANCEL_REQUESTED",
  );
  assertEquals(
    await refusal({
      job: { status: "completed", cancel_requested_at: null, input: {} },
    }),
    "CANCEL_REQUESTED",
  );
});

test("a job whose profile pins no commit gets no bundle", async () => {
  for (
    const input of [
      {},
      { repositoryProfile: { repositoryId: REPOSITORY, baseSha: null } },
      { repositoryProfile: { repositoryId: REPOSITORY, baseSha: "main" } },
      { repositoryProfile: { repositoryId: "x", baseSha: PINNED } },
    ]
  ) {
    const error = await assertRejects(
      () =>
        authorize({
          job: { status: "running", cancel_requested_at: null, input },
        }),
      StandardError,
    );
    assertEquals(error.code, "STATE_CONFLICT");
    assertEquals(
      (error.params as { reason?: string }).reason,
      "base_not_pinned",
    );
  }
  assertEquals(
    pinnedBase({
      repositoryProfile: { repositoryId: REPOSITORY, baseSha: PINNED },
    }),
    { repositoryId: REPOSITORY, baseSha: PINNED },
  );
});

test("lease headers must all be present and well formed", () => {
  const complete = {
    "X-Worker-Lease-Token": TOKEN,
    "X-Worker-Fence": "7",
    "X-Worker-Session-Id": SESSION,
    "X-Worker-Session-Generation": "3",
  };
  assertEquals(leaseProof(new Headers(complete)), lease);
  for (
    const broken of [
      { "X-Worker-Fence": "0" },
      { "X-Worker-Fence": "x" },
      { "X-Worker-Session-Generation": "" },
      { "X-Worker-Lease-Token": "t".repeat(513) },
    ]
  ) {
    let code = "";
    try {
      leaseProof(new Headers({ ...complete, ...broken }));
    } catch (error) {
      code = error instanceof StandardError ? error.code : "other";
    }
    assertEquals(code, "MALFORMED_REQUEST");
  }
});

test("the repository-base-bundle route takes no query: a caller cannot name another commit", async () => {
  const app = new Hono();
  let thrown = "";
  app.get("/v1/job-attempts/:id/repository-base-bundle", async (context) => {
    try {
      return await repositoryBaseBundleRoute(
        context,
        { connectedRepositories: connected } as ExecutionRouteOptions,
      );
    } catch (error) {
      thrown = error instanceof StandardError ? error.code : "other";
      return new Response(null, { status: 400 });
    }
  });
  await app.fetch(
    new Request(
      `http://bakery.test/v1/job-attempts/${ATTEMPT}/repository-base-bundle?sha=${
        "d".repeat(40)
      }`,
    ),
  );
  assertEquals(thrown, "MALFORMED_REQUEST");
});

const HEAD = "d".repeat(40);
const FORK = "e".repeat(40);

const continuedJob = {
  status: "running",
  cancel_requested_at: null,
  input: {
    continueFrom: HEAD,
    repositoryProfile: { repositoryId: REPOSITORY, baseSha: PINNED },
  },
};

function comparing(answer: string | null, asked: unknown[]) {
  return {
    ...connected,
    readMergeBase: (
      repository: { token: string; owner: string; name: string },
      commits: { base: string; head: string },
    ) => {
      asked.push({ repository, commits });
      return Promise.resolve(answer);
    },
  };
}

test("the base bundle's database part asks GitHub nothing: the token and merge base come after it", async () => {
  const github: string[] = [];
  const recording: ConnectedRepositoryDependencies = {
    prepareToken: () =>
      Promise.resolve(() => {
        github.push("token");
        return Promise.resolve("read-token");
      }),
    gitOrigin: "https://github.com",
    readMergeBase: () => {
      github.push("merge-base");
      return Promise.resolve(FORK);
    },
  };
  const { transaction, queries } = await transactionFor({ job: continuedJob });
  const grant = await authorizeBaseBundle(
    transaction,
    identity,
    ATTEMPT,
    lease,
    recording,
    HEAD,
    true,
  );
  assertEquals(github, []);
  const asked = queries.length;
  const read = await resolveBaseBundle(
    grant,
    recording,
    AbortSignal.timeout(5_000),
  );
  assertEquals(github, ["token", "merge-base"]);
  assertEquals(queries.length, asked);
  assertEquals(read.mergeBase, FORK);
});

test("a continued job's pull request head is served without asking GitHub for a merge base", async () => {
  const asked: unknown[] = [];
  const read = await authorize(
    { job: continuedJob },
    lease,
    HEAD,
    comparing(FORK, asked),
  );
  assertEquals(read.baseSha, HEAD);
  assertEquals(read.mergeBase, null);
  assertEquals(asked, []);
});

test("a merge-base-only request for the pull request head names the merge base GitHub gives", async () => {
  const asked: unknown[] = [];
  const read = await authorize(
    { job: continuedJob },
    lease,
    HEAD,
    comparing(FORK, asked),
    true,
  );
  assertEquals(read.baseSha, HEAD);
  assertEquals(read.mergeBase, FORK);
  assertEquals(asked, [{
    repository: { token: "read-token", owner: "acme", name: "app" },
    commits: { base: PINNED, head: HEAD },
  }]);
});

test("a merge-base-only request must name the pull request head of a continued job", async () => {
  for (
    const [scenario, requested] of [
      [{ job: continuedJob }, PINNED],
      [{ job: continuedJob }, null],
      [{}, HEAD],
    ] as const
  ) {
    const asked: unknown[] = [];
    const error = await assertRejects(
      () => authorize(scenario, lease, requested, comparing(FORK, asked), true),
      StandardError,
    );
    assertEquals(
      (error.params as { reason?: string }).reason,
      "base_not_pinned",
    );
    assertEquals(asked, []);
  }
});

test("a continued job may take the merge base itself, and nothing else", async () => {
  const fork = await authorize(
    { job: continuedJob },
    lease,
    FORK,
    comparing(FORK, []),
  );
  assertEquals(fork.baseSha, FORK);
  const other = await assertRejects(
    () =>
      authorize(
        { job: continuedJob },
        lease,
        "f".repeat(40),
        comparing(FORK, []),
      ),
    StandardError,
  );
  assertEquals((other.params as { reason?: string }).reason, "base_not_pinned");
  const notContinued = await assertRejects(
    () => authorize({}, lease, FORK, comparing(FORK, [])),
    StandardError,
  );
  assertEquals(
    (notContinued.params as { reason?: string }).reason,
    "base_not_pinned",
  );
});

test("the pinned base is served without asking GitHub for a merge base", async () => {
  const asked: unknown[] = [];
  const read = await authorize(
    { job: continuedJob },
    lease,
    PINNED,
    comparing(FORK, asked),
  );
  assertEquals(read, { ...read, baseSha: PINNED, mergeBase: null });
  assertEquals(asked, []);
});

test("a merge base GitHub cannot name is answered as none", async () => {
  const failing = {
    ...connected,
    readMergeBase: () => Promise.reject(new Error("rate limited")),
  };
  const read = await authorize(
    { job: continuedJob },
    lease,
    HEAD,
    failing,
    true,
  );
  assertEquals(read.baseSha, HEAD);
  assertEquals(read.mergeBase, null);
});

test("GitHub's comparison names the merge base, and a missing comparison names none", async () => {
  const urls: string[] = [];
  const answer = (status: number, body: unknown) =>
    createGitHubMergeBaseReader((input) => {
      urls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    });
  const repository = { token: "t", owner: "acme", name: "app" };
  const commits = { base: PINNED, head: HEAD };
  const signal = AbortSignal.timeout(5_000);
  assertEquals(
    await answer(200, { merge_base_commit: { sha: FORK } })(
      repository,
      commits,
      signal,
    ),
    FORK,
  );
  assertEquals(
    urls[0],
    `https://api.github.com/repos/acme/app/compare/${PINNED}...${HEAD}?per_page=1`,
  );
  assertEquals(await answer(404, {})(repository, commits, signal), null);
  assertEquals(
    await answer(200, { merge_base_commit: { sha: "main" } })(
      repository,
      commits,
      signal,
    ),
    null,
  );
});

const mergeTargetJob = {
  status: "running",
  cancel_requested_at: null,
  action: "delivery.merge_target",
  taskId: "task",
  input: {
    headSha: HEAD,
    repositoryProfile: { repositoryId: REPOSITORY, baseSha: PINNED },
  },
};

test("a merge-target job takes the merge base of its own run head", async () => {
  const asked: unknown[] = [];
  const read = await authorize(
    { job: mergeTargetJob },
    lease,
    HEAD,
    comparing(FORK, asked),
    true,
  );
  assertEquals(read.mergeBase, FORK);
  assertEquals(asked.length, 1);
  const fork = await authorize(
    { job: mergeTargetJob },
    lease,
    FORK,
    comparing(FORK, []),
  );
  assertEquals(fork.baseSha, FORK);
});

const checkJob = {
  status: "running",
  cancel_requested_at: null,
  action: "quality.check",
  input: {
    repositoryProfile: { repositoryId: REPOSITORY, baseSha: PINNED },
  },
};

test("a check job is served the target commit its run merged, and no other", async () => {
  const served = await authorize(
    { job: checkJob, mergedTarget: true },
    lease,
    FORK,
  );
  assertEquals(served.baseSha, FORK);
  const error = await assertRejects(
    () => authorize({ job: checkJob }, lease, FORK),
    StandardError,
  );
  assertEquals((error.params as { reason?: string }).reason, "base_not_pinned");
});

function targetHead(
  scenario: Scenario,
  dependencies: ConnectedRepositoryDependencies,
) {
  return readTargetHead(countedTransact(scenario).transact, dependencies, {
    attemptId: ATTEMPT,
    proof: lease,
    signal: AbortSignal.timeout(20_000),
  });
}

test("the target head is refused without a live merge-target job", async () => {
  for (
    const [job, code] of [
      [null, "STATE_CONFLICT"],
      [
        { ...mergeTargetJob, cancel_requested_at: new Date() },
        "CANCEL_REQUESTED",
      ],
      [{ ...mergeTargetJob, status: "completed" }, "CANCEL_REQUESTED"],
    ] as const
  ) {
    const error = await assertRejects(
      () => targetHead({ job }, connected),
      StandardError,
    );
    assertEquals(error.code, code);
  }
});

const BUNDLE_BYTES = Buffer.from("run bundle bytes");

function publishedRevision(
  content: Buffer | null,
  blobId: string | null = null,
) {
  return {
    content,
    blob_id: blobId,
    sha256: createHash("sha256").update(BUNDLE_BYTES).digest("hex"),
    size_bytes: BUNDLE_BYTES.byteLength,
    subject_revision: HEAD,
  };
}

test("a run's own published bundle is served from its stored bytes", async () => {
  const response = await publishedBundleResponse(
    undefined,
    ORG,
    publishedRevision(BUNDLE_BYTES),
    HEAD,
  );
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("X-Bakery-Base-Sha"), HEAD);
  assertEquals(
    response.headers.get("Content-Length"),
    String(BUNDLE_BYTES.byteLength),
  );
  assertEquals(
    Buffer.from(await response.arrayBuffer()).toString(),
    BUNDLE_BYTES.toString(),
  );
});

test("a published bundle whose bytes cannot be read is refused as unpinned, not failed", async () => {
  for (
    const published of [
      publishedRevision(null),
      publishedRevision(null, "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c"),
    ]
  ) {
    const error = await assertRejects(
      () => publishedBundleResponse(undefined, ORG, published, HEAD),
      StandardError,
    );
    assertEquals(error.code, "STATE_CONFLICT");
    assertEquals(
      (error.params as { reason?: unknown }).reason,
      "base_not_pinned",
    );
  }
});

function countedTransact(scenario: Scenario) {
  const opened: string[][] = [];
  const transact: WorkerTransact = async (work) => {
    const { transaction, queries } = await transactionFor(scenario);
    opened.push(queries);
    return await work(transaction, identity);
  };
  return { transact, opened };
}

test("a token failure after the grant opens no second transaction and surfaces as itself", async () => {
  const tokenFailure = new Error("installation token refused");
  const failing: ConnectedRepositoryDependencies = {
    prepareToken: () => Promise.resolve(() => Promise.reject(tokenFailure)),
    gitOrigin: "https://github.com",
  };
  const { transact, opened } = countedTransact({ job: continuedJob });
  const thrown = await readBaseBundle(transact, failing, {
    attemptId: ATTEMPT,
    proof: lease,
    requested: FORK,
    mergeBaseOnly: false,
    signal: AbortSignal.timeout(5_000),
  }).then(() => null, (error: unknown) => error);
  assertEquals(thrown, tokenFailure);
  assertEquals(opened.length, 1);
});

test("a retry fetching the kept head of a timed-out build gets the stored bundle", async () => {
  const { transact, opened } = countedTransact({
    job: continuedJob,
    published: publishedRevision(BUNDLE_BYTES),
  });
  const read = await readBaseBundle(transact, comparing(null, []), {
    attemptId: ATTEMPT,
    proof: lease,
    requested: HEAD,
    mergeBaseOnly: false,
    signal: AbortSignal.timeout(5_000),
  });
  assertEquals(opened.length, 1);
  if (!("published" in read)) throw new Error("the stored bundle was not used");
  assertEquals(read.baseSha, HEAD);
  const response = await publishedBundleResponse(
    undefined,
    read.organizationId,
    read.published,
    read.baseSha,
  );
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("X-Bakery-Base-Sha"), HEAD);
  assertEquals(
    Buffer.from(await response.arrayBuffer()).toString(),
    BUNDLE_BYTES.toString(),
  );
});

test("an unpinned refusal from GitHub serves the published revision from a second transaction", async () => {
  const published = {
    content: null,
    blob_id: "blob-1",
    sha256: "f".repeat(64),
    size_bytes: 3,
    subject_revision: FORK,
  };
  const { transact, opened } = countedTransact({
    job: continuedJob,
    published,
  });
  const read = await readBaseBundle(transact, comparing(null, []), {
    attemptId: ATTEMPT,
    proof: lease,
    requested: FORK,
    mergeBaseOnly: false,
    signal: AbortSignal.timeout(5_000),
  });
  assertEquals(opened.length, 2);
  assertEquals(
    opened[1].some((sql) => sql.includes("from bakery.job_attempts attempt")),
    true,
  );
  assertEquals(read, { published, baseSha: FORK, organizationId: ORG });
});
