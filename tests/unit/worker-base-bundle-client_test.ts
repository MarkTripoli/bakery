import { test } from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  BASE_BUNDLE_MEDIA_TYPE,
  WorkerApiClient,
  WorkerRequestError,
} from "../../apps/worker/src/client.ts";

const BASE = "a".repeat(40);
const ATTEMPT = "4b1f4c2e-7a52-4b8b-9f7e-1f2d3c4b5a69";
const BODY = new TextEncoder().encode("# v2 git bundle\nbundle bytes\n");

const lease = {
  leaseToken: "lease-token-1",
  fence: "3",
  workerSessionId: "session-1",
  workerSessionGeneration: "2",
  baseSha: BASE,
};

function bundleResponse(
  overrides: Record<string, string> = {},
  body: Uint8Array<ArrayBuffer> = BODY,
): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": BASE_BUNDLE_MEDIA_TYPE,
      "content-length": String(body.byteLength),
      "cache-control": "no-store",
      "x-bakery-base-sha": BASE,
      "X-Bakery-Worker-Protocol-Version": "2",
      ...overrides,
    },
  });
}

function clientAnswering(
  answer: () => Response,
  seen: Request[] = [],
): WorkerApiClient {
  return new WorkerApiClient({
    baseUrl: "https://worker.example.test",
    credential: "synthetic-credential",
    logger: () => undefined,
    fetcher: (input, init) => {
      seen.push(new Request(input, init));
      return Promise.resolve(answer());
    },
  });
}

async function withDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "base-bundle-client-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true });
  }
}

test("the base bundle is streamed to the destination with the lease headers sent", async () => {
  await withDirectory(async (directory) => {
    const seen: Request[] = [];
    const client = clientAnswering(() => bundleResponse(), seen);
    const destination = join(directory, "base.bundle");
    const result = await client.getRepositoryBaseBundle(
      ATTEMPT,
      lease,
      destination,
    );
    assertEquals(result, { bytes: BODY.byteLength });
    assertEquals(new Uint8Array(await readFile(destination)), BODY);
    assertEquals((await stat(destination)).mode & 0o777, 0o600);
    const request = seen[0]!;
    assertEquals(request.method, "GET");
    assertEquals(
      new URL(request.url).pathname,
      `/v1/job-attempts/${ATTEMPT}/repository-base-bundle`,
    );
    assertEquals(new URL(request.url).search, "");
    assertEquals(request.headers.get("x-worker-lease-token"), "lease-token-1");
    assertEquals(request.headers.get("x-worker-fence"), "3");
    assertEquals(request.headers.get("x-worker-session-id"), "session-1");
    assertEquals(request.headers.get("x-worker-session-generation"), "2");
  });
});

test("a bundle for another commit, media type or cache policy is refused", async () => {
  for (
    const overrides of [
      { "x-bakery-base-sha": "b".repeat(40) },
      { "content-type": "application/octet-stream" },
      { "cache-control": "max-age=60" },
      { "content-length": "0" },
      { "content-length": String(268_435_457) },
    ]
  ) {
    await withDirectory(async (directory) => {
      const client = clientAnswering(() => bundleResponse(overrides));
      await assertRejects(
        () =>
          client.getRepositoryBaseBundle(
            ATTEMPT,
            lease,
            join(directory, "base.bundle"),
          ),
        WorkerRequestError,
        "BASE_BUNDLE_RESPONSE_INVALID",
      );
    });
  }
});

test("a body longer than its declared length is refused", async () => {
  await withDirectory(async (directory) => {
    const client = clientAnswering(() =>
      bundleResponse({ "content-length": "4" })
    );
    await assertRejects(
      () =>
        client.getRepositoryBaseBundle(
          ATTEMPT,
          lease,
          join(directory, "base.bundle"),
        ),
      WorkerRequestError,
      "BASE_BUNDLE_TOO_LARGE",
    );
  });
});

test("a server refusal surfaces as the server's problem code", async () => {
  await withDirectory(async (directory) => {
    const client = clientAnswering(() =>
      new Response(
        JSON.stringify({ code: "LEASE_FENCED", detail: "fenced" }),
        {
          status: 409,
          headers: {
            "content-type": "application/problem+json",
            "X-Bakery-Worker-Protocol-Version": "2",
          },
        },
      )
    );
    await assertRejects(
      () =>
        client.getRepositoryBaseBundle(
          ATTEMPT,
          lease,
          join(directory, "base.bundle"),
        ),
      WorkerRequestError,
      "LEASE_FENCED",
    );
  });
});

test("a malformed base commit is refused before any request", async () => {
  const seen: Request[] = [];
  const client = clientAnswering(() => bundleResponse(), seen);
  await assertRejects(
    () =>
      client.getRepositoryBaseBundle(
        ATTEMPT,
        { ...lease, baseSha: "main" },
        "/nonexistent/base.bundle",
      ),
    WorkerRequestError,
    "BASE_BUNDLE_REQUEST_INVALID",
  );
  assertEquals(seen.length, 0);
});

test("a server refusal keeps its reason on the error and in the logged problem", async () => {
  await withDirectory(async (directory) => {
    const logged: string[] = [];
    const client = new WorkerApiClient({
      baseUrl: "https://worker.example.test",
      credential: "synthetic-credential",
      logger: (line) => logged.push(line),
      fetcher: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: "STATE_CONFLICT",
              detail: "This request conflicts with the current state.",
              reason: "source_unreadable",
              requestId: "request-1",
            }),
            {
              status: 409,
              headers: {
                "content-type": "application/problem+json",
                "X-Bakery-Worker-Protocol-Version": "2",
              },
            },
          ),
        ),
    });
    const error = await client.getRepositoryBaseBundle(
      ATTEMPT,
      lease,
      join(directory, "base.bundle"),
    ).then(() => undefined, (caught: unknown) => caught);
    if (!(error instanceof WorkerRequestError)) throw error;
    assertEquals(error.code, "STATE_CONFLICT");
    assertEquals(error.reason, "source_unreadable");
    const problem = logged.map((line) => JSON.parse(line)).find((entry) =>
      entry.event === "problem_response"
    );
    assertEquals(problem?.reason, "source_unreadable");
  });
});

function mergeBaseResponse(overrides: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
      "x-bakery-base-sha": BASE,
      "X-Bakery-Worker-Protocol-Version": "2",
      ...overrides,
    },
  });
}

const headLease = {
  leaseToken: lease.leaseToken,
  fence: lease.fence,
  workerSessionId: lease.workerSessionId,
  workerSessionGeneration: lease.workerSessionGeneration,
  headSha: BASE,
};

test("the merge base is read from a header-only answer, without downloading a bundle", async () => {
  const fork = "b".repeat(40);
  const seen: Request[] = [];
  const named = await clientAnswering(
    () => mergeBaseResponse({ "x-bakery-merge-base": fork }),
    seen,
  ).getRepositoryMergeBase(ATTEMPT, headLease);
  assertEquals(named, fork);
  assertEquals(seen[0]!.headers.get("x-bakery-merge-base-only"), "true");
  assertEquals(seen[0]!.headers.get("x-bakery-base-sha"), BASE);
  assertEquals(seen[0]!.headers.get("accept"), null);
  assertEquals(
    await clientAnswering(() => mergeBaseResponse()).getRepositoryMergeBase(
      ATTEMPT,
      headLease,
    ),
    null,
  );
  assertEquals(
    await clientAnswering(() =>
      mergeBaseResponse({ "x-bakery-merge-base": "main" })
    ).getRepositoryMergeBase(ATTEMPT, headLease),
    null,
  );
});

test("a merge base answer for another commit or with a bundle body is refused", async () => {
  for (
    const answer of [
      () => mergeBaseResponse({ "x-bakery-base-sha": "c".repeat(40) }),
      () => mergeBaseResponse({ "cache-control": "max-age=60" }),
      () => bundleResponse(),
    ]
  ) {
    await assertRejects(
      () => clientAnswering(answer).getRepositoryMergeBase(ATTEMPT, headLease),
      WorkerRequestError,
    );
  }
});
