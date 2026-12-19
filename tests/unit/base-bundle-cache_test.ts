import { test } from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertEquals } from "../helpers/assert.ts";
import {
  type BaseBundleCacheLimits,
  type BaseBundleKey,
  createBaseBundleCache,
} from "../../apps/server/src/modules/projects/base-bundle-cache.ts";
import {
  BASE_BUNDLE_DEADLINE_MS,
  BASE_FETCH_DEADLINE_MS,
} from "../../apps/server/src/modules/projects/connected-source.ts";

const key: BaseBundleKey = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  repositoryId: "00000000-0000-4000-8000-000000000003",
  baseSha: "a".repeat(40),
};

async function withCache(
  limits: Omit<BaseBundleCacheLimits, "makeDirectory">,
  body: (
    cache: ReturnType<typeof createBaseBundleCache>,
    directory: string,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "base-bundle-cache-test-"));
  const cache = createBaseBundleCache({
    ...limits,
    makeDirectory: () => Promise.resolve(directory),
  });
  try {
    await body(cache, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function builder(fill: number) {
  const counter = { calls: 0 };
  const build = () => {
    counter.calls += 1;
    return Promise.resolve(new Uint8Array([fill, fill, fill]));
  };
  return { counter, build };
}

const roomy = { maxEntries: 8, maxBytes: 1024, maxAgeMs: 60_000 };

test("a second request for the same key is served from disk without a fetch", async () => {
  await withCache(roomy, async (cache, directory) => {
    const { counter, build } = builder(7);
    assertEquals([...await cache.read(key, build)], [7, 7, 7]);
    assertEquals([...await cache.read(key, build)], [7, 7, 7]);
    assertEquals(counter.calls, 1);
    assertEquals((await readdir(directory)).length, 1);
  });
});

test("concurrent requests for one key share a single fetch", async () => {
  await withCache(roomy, async (cache) => {
    const counter = { calls: 0 };
    let finish: (bytes: Uint8Array<ArrayBuffer>) => void = () => {};
    const build = () => {
      counter.calls += 1;
      return new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
        finish = resolve;
      });
    };
    const first = cache.read(key, build);
    const second = cache.read(key, build);
    await new Promise((resolve) => setTimeout(resolve, 10));
    finish(new Uint8Array([1, 2]));
    assertEquals([...await first], [1, 2]);
    assertEquals([...await second], [1, 2]);
    assertEquals(counter.calls, 1);
  });
});

test("another organization never gets a bundle built for a different one", async () => {
  await withCache(roomy, async (cache) => {
    const mine = builder(1);
    const theirs = builder(2);
    await cache.read(key, mine.build);
    const other = {
      ...key,
      organizationId: "00000000-0000-4000-8000-000000000002",
    };
    assertEquals([...await cache.read(other, theirs.build)], [2, 2, 2]);
    assertEquals(theirs.counter.calls, 1);
    const otherRepository = {
      ...key,
      repositoryId: "00000000-0000-4000-8000-000000000004",
    };
    assertEquals([...await cache.read(otherRepository, theirs.build)], [
      2,
      2,
      2,
    ]);
    assertEquals(theirs.counter.calls, 2);
  });
});

test("a failed fetch is not cached and the next request fetches again", async () => {
  await withCache(roomy, async (cache) => {
    let calls = 0;
    const failing = () => {
      calls += 1;
      return Promise.reject(new Error("fetch failed"));
    };
    await cache.read(key, failing).catch(() => null);
    const { counter, build } = builder(3);
    assertEquals([...await cache.read(key, build)], [3, 3, 3]);
    assertEquals(calls, 1);
    assertEquals(counter.calls, 1);
  });
});

test("the oldest bundle is evicted past the entry limit and its file removed", async () => {
  await withCache(
    { maxEntries: 1, maxBytes: 1024, maxAgeMs: 60_000 },
    async (cache, directory) => {
      const first = builder(1);
      await cache.read(key, first.build);
      await cache.read({ ...key, baseSha: "b".repeat(40) }, builder(2).build);
      assertEquals((await readdir(directory)).length, 1);
      await cache.read(key, first.build);
      assertEquals(first.counter.calls, 2);
    },
  );
});

test("bundles past the byte limit are evicted", async () => {
  await withCache(
    { maxEntries: 8, maxBytes: 4, maxAgeMs: 60_000 },
    async (cache, directory) => {
      const first = builder(1);
      await cache.read(key, first.build);
      await cache.read({ ...key, baseSha: "b".repeat(40) }, builder(2).build);
      assertEquals((await readdir(directory)).length, 1);
      await cache.read(key, first.build);
      assertEquals(first.counter.calls, 2);
    },
  );
});

test("a bundle older than the age limit is fetched again", async () => {
  let clock = 0;
  await withCache(
    { maxEntries: 8, maxBytes: 1024, maxAgeMs: 1_000, now: () => clock },
    async (cache) => {
      const { counter, build } = builder(4);
      await cache.read(key, build);
      clock = 500;
      await cache.read(key, build);
      assertEquals(counter.calls, 1);
      clock = 1_500;
      await cache.read(key, build);
      assertEquals(counter.calls, 2);
    },
  );
});

test("the base fetch deadline leaves at least 30 seconds of the route deadline for verify and bundle", () => {
  assertEquals(
    BASE_BUNDLE_DEADLINE_MS - BASE_FETCH_DEADLINE_MS >= 30_000,
    true,
  );
});
