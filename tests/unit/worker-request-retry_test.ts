import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  WorkerApiClient,
  WorkerRequestError,
} from "../../apps/worker/src/client.ts";
import { protocolResponse } from "../helpers/worker-execution/recovery-support.ts";
import { test } from "node:test";

type Outcome = Response | Error;

type Requester = {
  request(
    method: string,
    path: string,
    options: Record<string, unknown>,
  ): Promise<{ value: unknown }>;
};

function scripted(outcomes: Outcome[]) {
  const seen: { key: string | null }[] = [];
  const delays: number[] = [];
  const queue = [...outcomes];
  const client = new WorkerApiClient({
    baseUrl: "http://127.0.0.1:8788",
    credential: "credential",
    retryBudgetMs: 60_000,
    random: () => 1,
    sleep: (delayMs) => {
      delays.push(delayMs);
      return Promise.resolve();
    },
    fetcher: (_input, init) => {
      seen.push({ key: new Headers(init?.headers).get("Idempotency-Key") });
      const next = queue.shift();
      if (next === undefined) return Promise.reject(new Error("exhausted"));
      return next instanceof Error
        ? Promise.reject(next)
        : Promise.resolve(next);
    },
  });
  const call = (
    method: string,
    options: Record<string, unknown> = {},
    target: WorkerApiClient = client,
  ) =>
    (target as unknown as Requester).request(method, "/v1/worker/probe", {
      authenticated: true,
      ...options,
    });
  return { client, seen, delays, call };
}

const ok = () => protocolResponse({ done: true });
const unavailable = () =>
  protocolResponse({ code: "UNAVAILABLE" }, { status: 503 });
const withCode = (message: string, code: string) =>
  Object.assign(new TypeError(message), { cause: { code } });

test("a 503 is retried until the server answers", async () => {
  const { call, seen, delays } = scripted([unavailable(), unavailable(), ok()]);
  const result = await call("GET");
  assertEquals(result.value, { done: true });
  assertEquals(seen.length, 3);
  assertEquals(delays.length, 2);
});

test("fetch failed, ECONNRESET and ECONNREFUSED are retried", async () => {
  const { call, seen } = scripted([
    new TypeError("fetch failed"),
    withCode("fetch failed", "ECONNRESET"),
    withCode("fetch failed", "ECONNREFUSED"),
    ok(),
  ]);
  const result = await call("GET");
  assertEquals(result.value, { done: true });
  assertEquals(seen.length, 4);
});

test("backoff grows and stays below the cap", async () => {
  const { call, delays } = scripted([
    unavailable(),
    unavailable(),
    unavailable(),
    ok(),
  ]);
  await call("GET");
  assertEquals(delays, [500, 1000, 2000]);
});

test("the retry gives up once the budget is spent", async () => {
  const { call, seen } = scripted(
    Array.from({ length: 40 }, () => unavailable()),
  );
  const error = await assertRejects(() => call("GET"), WorkerRequestError);
  assertEquals((error as WorkerRequestError).status, 503);
  assertEquals(seen.length < 40, true);
});

test("a 4xx answer is not retried", async () => {
  const { call, seen } = scripted([
    protocolResponse({ code: "FORBIDDEN" }, { status: 403 }),
    ok(),
  ]);
  await assertRejects(() => call("GET"), WorkerRequestError);
  assertEquals(seen.length, 1);
});

test("an aborted request is not retried", async () => {
  const { call, seen } = scripted([unavailable(), ok()]);
  const controller = new AbortController();
  controller.abort();
  await assertRejects(
    () => call("GET", { signal: controller.signal }),
    WorkerRequestError,
  );
  assertEquals(seen.length <= 1, true);
});

test("an aborted client stops retrying", async () => {
  const { client, call, seen } = scripted([unavailable(), ok()]);
  client.abort();
  await assertRejects(() => call("GET"), WorkerRequestError);
  assertEquals(seen.length <= 1, true);
});

test("a write with an idempotency key is retried with the same key", async () => {
  const { call, seen } = scripted([unavailable(), ok()]);
  await call("POST", { body: {}, idempotencyKey: "key-1" });
  assertEquals(seen, [{ key: "key-1" }, { key: "key-1" }]);
});

test("a write without a key is not retried after a dropped connection", async () => {
  const { call, seen } = scripted([
    withCode("fetch failed", "ECONNRESET"),
    ok(),
  ]);
  await assertRejects(() => call("POST", { body: {} }), WorkerRequestError);
  assertEquals(seen.length, 1);
});

test("a write without a key is retried after a refused connection", async () => {
  const { call, seen } = scripted([
    withCode("fetch failed", "ECONNREFUSED"),
    ok(),
  ]);
  const result = await call("POST", { body: {} });
  assertEquals(result.value, { done: true });
  assertEquals(seen.length, 2);
});
