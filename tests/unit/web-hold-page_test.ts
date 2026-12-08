import { test } from "node:test";
import assert from "node:assert/strict";
import { holdPageUntilLoaded } from "../../apps/web/src/app/hold-page.ts";

type Held = { done: Promise<void> };

function setup(from: string | undefined, to: string, fetching: () => number) {
  const held: Held[] = [];
  const router = {
    latestLocation: { pathname: to },
    stores: {
      resolvedLocation: {
        get: () => from === undefined ? undefined : { pathname: from },
      },
    },
    startViewTransition: (commit: () => Promise<void>): unknown => commit(),
  };
  const page = {
    startViewTransition: ((update: () => Promise<void>) => {
      held.push({ done: update() });
    }) as unknown as Document["startViewTransition"],
  };
  holdPageUntilLoaded(router, { isFetching: fetching }, page);
  return { router, held };
}

const settled = async (promise: Promise<void>) => {
  const started = Date.now();
  await promise;
  return Date.now() - started;
};

test("a new page is held until its reads finish", async () => {
  let reads = 1;
  const { router, held } = setup("/tasks", "/files", () => reads);
  let committed = false;
  await router.startViewTransition(() => {
    committed = true;
    return Promise.resolve();
  });
  assert.equal(committed, true);
  let released = false;
  const done = held[0]!.done.then(() => {
    released = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(released, false);
  reads = 0;
  await done;
});

test("a slow read releases the page after 300 ms", async () => {
  const { router, held } = setup("/tasks", "/files", () => 1);
  await router.startViewTransition(() => Promise.resolve());
  const waited = await settled(held[0]!.done);
  assert.ok(waited >= 280 && waited < 1000, String(waited));
});

test("the first load and a same page change are not held", async () => {
  for (const from of [undefined, "/tasks"]) {
    const { router, held } = setup(from, "/tasks", () => 1);
    await router.startViewTransition(() => Promise.resolve());
    assert.equal(held.length, 0);
  }
});
