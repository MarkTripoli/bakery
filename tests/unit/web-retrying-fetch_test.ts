import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  createReconnectingStore,
  createRetryingFetch,
} from "../../apps/web/src/api/retrying-fetch.ts";

type Outcome = Response | Error;

function setup(outcomes: Outcome[], budgetMs?: number) {
  const queue = [...outcomes];
  const calls: string[] = [];
  const delays: number[] = [];
  const store = createReconnectingStore();
  const states: boolean[] = [];
  store.subscribe(() => states.push(store.getSnapshot()));
  const fetcher = createRetryingFetch(
    ((_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      const next = queue.shift();
      if (next === undefined) return Promise.reject(new TypeError("empty"));
      return next instanceof Error
        ? Promise.reject(next)
        : Promise.resolve(next);
    }) as typeof fetch,
    {
      random: () => 1,
      budgetMs,
      store,
      sleep: (delayMs) => {
        delays.push(delayMs);
        return Promise.resolve();
      },
    },
  );
  return { fetcher, calls, delays, store, states };
}

const unavailable = () => new Response("down", { status: 503 });
const ok = () => new Response("fine", { status: 200 });

test("a GET answered 503 is retried until the server is back", async () => {
  const { fetcher, calls, delays } = setup([
    unavailable(),
    unavailable(),
    ok(),
  ]);
  const response = await fetcher("/v1/tasks");
  assertEquals(response.status, 200);
  assertEquals(calls.length, 3);
  assertEquals(delays, [500, 1000]);
});

test("a dropped connection on a GET is retried", async () => {
  const { fetcher, calls } = setup([new TypeError("Failed to fetch"), ok()]);
  const response = await fetcher("/v1/tasks", { method: "GET" });
  assertEquals(response.status, 200);
  assertEquals(calls.length, 2);
});

test("a POST is never retried", async () => {
  const { fetcher, calls } = setup([unavailable(), ok()]);
  const response = await fetcher("/v1/tasks", { method: "POST" });
  assertEquals(response.status, 503);
  assertEquals(calls.length, 1);
});

test("an answer other than 503 is returned at once", async () => {
  const { fetcher, calls } = setup([new Response("no", { status: 404 }), ok()]);
  const response = await fetcher("/v1/tasks");
  assertEquals(response.status, 404);
  assertEquals(calls.length, 1);
});

test("the retry gives up with the last 503 once the budget is spent", async () => {
  const { fetcher, calls } = setup(
    Array.from({ length: 50 }, () => unavailable()),
    5_000,
  );
  const response = await fetcher("/v1/tasks");
  assertEquals(response.status, 503);
  assertEquals(calls.length < 50, true);
});

test("a dropped connection past the budget rejects", async () => {
  const { fetcher } = setup(
    Array.from({ length: 50 }, () => new TypeError("Failed to fetch")),
    1_000,
  );
  await assertRejects(() => fetcher("/v1/tasks"), TypeError);
});

test("an aborted GET is not retried", async () => {
  const controller = new AbortController();
  controller.abort();
  const { fetcher, calls } = setup([
    Object.assign(new TypeError("aborted"), {}),
    ok(),
  ]);
  await assertRejects(
    () => fetcher("/v1/tasks", { signal: controller.signal }),
    TypeError,
  );
  assertEquals(calls.length, 1);
});

test("the reconnecting signal is on while retrying and off after", async () => {
  const { fetcher, store, states } = setup([unavailable(), ok()]);
  assertEquals(store.getSnapshot(), false);
  await fetcher("/v1/tasks");
  assertEquals(states, [true, false]);
  assertEquals(store.getSnapshot(), false);
});

test("the reconnecting signal stays off when the first try works", async () => {
  const { fetcher, states } = setup([ok()]);
  await fetcher("/v1/tasks");
  assertEquals(states, []);
});
