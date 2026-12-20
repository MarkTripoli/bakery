import { test } from "node:test";
import { Buffer } from "node:buffer";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  type AttemptProof,
  WorkerApiClient,
  WorkerRequestError,
} from "../../apps/worker/src/client.ts";

const ATTEMPT = "00000000-0000-4000-8000-0000000000a1";
const proof: AttemptProof = {
  leaseToken: "l".repeat(43),
  fence: "7",
  workerSessionId: "00000000-0000-4000-8000-0000000000a2",
  workerSessionGeneration: "3",
};

const facts = {
  facts: [{ wording: "Tests run with pnpm.", recordedAt: "2026-11-20" }],
  omitted: 2,
};

const served = {
  attemptId: ATTEMPT,
  runId: "00000000-0000-4000-8000-0000000000a3",
  facts,
  inputs: [{
    artifactVersionId: "00000000-0000-4000-8000-0000000000a4",
    artifactId: "00000000-0000-4000-8000-0000000000a5",
    digest: "a".repeat(64),
    sizeBytes: 5,
    mediaType: "text/markdown",
    contentBase64: "YnJpZWY=",
  }],
};

function client(body: unknown, seen: Array<Record<string, string>>) {
  return new WorkerApiClient({
    baseUrl: "http://worker.test",
    credential: "c".repeat(43),
    fetcher: (input, init) => {
      seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
      seen.push({ url: input.toString() });
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Bakery-Worker-Protocol-Version": "2",
          },
        }),
      );
    },
  });
}

test("reading an attempt's context presents the lease proof the route asks for", async () => {
  const seen: Array<Record<string, string>> = [];
  const read = await client(served, seen).attemptContext(ATTEMPT, proof);
  assertEquals(read.value.inputs, served.inputs);
  assertEquals(read.value.facts, facts);
  const headers = seen[0];
  assertEquals(headers["x-worker-lease-token"], proof.leaseToken);
  assertEquals(headers["x-worker-fence"], proof.fence);
  assertEquals(headers["x-worker-session-id"], proof.workerSessionId);
  assertEquals(
    headers["x-worker-session-generation"],
    proof.workerSessionGeneration,
  );
  assertEquals(
    seen[1].url,
    `http://worker.test/v1/worker/attempts/${ATTEMPT}/context`,
  );
});

test("a read with no recorded facts serves null rather than an empty list", async () => {
  const read = await client({ ...served, facts: null }, [])
    .attemptContext(ATTEMPT, proof);
  assertEquals(read.value.facts, null);
});

test("a read whose facts are not the declared shape is refused", async () => {
  const error = await assertRejects(
    () =>
      client({ ...served, facts: { facts: [{ wording: 1 }], omitted: 0 } }, [])
        .attemptContext(ATTEMPT, proof),
    WorkerRequestError,
  );
  assertEquals(error.code, "WORKER_RESPONSE_CONTEXT_INVALID");
});

test("a context read refuses a body that is not the declared read", async () => {
  const error = await assertRejects(
    () =>
      client({
        attemptId: ATTEMPT,
        runId: served.runId,
        items: served.inputs,
      }, []).attemptContext(ATTEMPT, proof),
    WorkerRequestError,
  );
  assertEquals(error.code, "WORKER_RESPONSE_CONTEXT_INVALID");
});

test("a full-size range read fits the client's response bound", async () => {
  const length = 8 * 1024 * 1024;
  const seen: Array<Record<string, string>> = [];
  const read = await client({
    attemptId: ATTEMPT,
    runId: served.runId,
    versionId: served.inputs[0].artifactVersionId,
    digest: "a".repeat(64),
    sizeBytes: length,
    offset: 0,
    length,
    contentBase64: Buffer.alloc(length, 7).toString("base64"),
  }, seen).attemptContextRange(ATTEMPT, proof, {
    versionId: served.inputs[0].artifactVersionId,
    offset: 0,
    length,
  });
  assertEquals(Buffer.from(read.value.contentBase64, "base64").length, length);
  assertEquals(seen[0]["x-worker-lease-token"], proof.leaseToken);
  assertEquals(
    seen[1].url,
    `http://worker.test/v1/worker/attempts/${ATTEMPT}/context?versionId=${
      served.inputs[0].artifactVersionId
    }&offset=0&length=${length}`,
  );
});

function hangingClient(requestTimeoutMs: number) {
  return new WorkerApiClient({
    baseUrl: "http://worker.test",
    credential: "c".repeat(43),
    requestTimeoutMs,
    fetcher: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      }),
  });
}

test("a context read waits max(requestTimeoutMs, 60s) while other requests keep requestTimeoutMs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async (promise: Promise<unknown>) => {
    let outcome: unknown = "pending";
    promise.then(() => outcome = "resolved", (error) => outcome = error);
    await Promise.resolve();
    return () => outcome;
  };
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  // A short request timeout is raised to the 60s context-read deadline.
  const short = hangingClient(1_000);
  const context = short.attemptContext(ATTEMPT, proof);
  const contextOutcome = await settle(context);
  await tick(59_999);
  assertEquals(contextOutcome(), "pending");
  await tick(1);
  await assertRejects(() => context, WorkerRequestError);
  assertEquals(
    (contextOutcome() as WorkerRequestError).code,
    "WORKER_REQUEST_DEADLINE",
  );

  // Other requests on the same client keep requestTimeoutMs.
  const range = short.attemptContextRange(ATTEMPT, proof, {
    versionId: served.inputs[0].artifactVersionId,
    offset: 0,
    length: 5,
  });
  const rangeOutcome = await settle(range);
  await tick(999);
  assertEquals(rangeOutcome(), "pending");
  await tick(1);
  await assertRejects(() => range, WorkerRequestError);
  assertEquals(
    (rangeOutcome() as WorkerRequestError).code,
    "WORKER_REQUEST_DEADLINE",
  );

  // A request timeout above 60s is kept for the context read.
  const long = hangingClient(90_000);
  const longContext = long.attemptContext(ATTEMPT, proof);
  const longOutcome = await settle(longContext);
  await tick(60_000);
  assertEquals(longOutcome(), "pending");
  await tick(30_000);
  await assertRejects(() => longContext, WorkerRequestError);
});

test("a context read carries a reader for the ranges of its large inputs", async () => {
  const seen: Array<Record<string, string>> = [];
  const [large] = served.inputs;
  const { contentBase64: _bytes, ...listed } = large;
  const read = await client({
    ...served,
    inputs: [{ ...listed, lazy: true }],
  }, seen).attemptContext(ATTEMPT, proof);
  assert(read.value.readRange !== undefined);
  await assertRejects(
    () =>
      read.value.readRange!({
        versionId: large.artifactVersionId,
        offset: 0,
        length: 5,
      }),
    WorkerRequestError,
  );
  assert(seen[3].url.endsWith("&offset=0&length=5"));
  assertEquals(seen[2]["x-worker-fence"], proof.fence);
});
