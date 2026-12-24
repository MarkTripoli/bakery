import { test } from "node:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
  limits: Omit<BaseBundleCacheLimits, "directory" | "buildDeadlineMs">,
  body: (
    cache: ReturnType<typeof createBaseBundleCache>,
    directory: string,
  ) => Promise<void>,
) {
  const parent = await mkdtemp(join(tmpdir(), "base-bundle-cache-test-"));
  const directory = join(parent, "bundles");
  const cache = createBaseBundleCache({
    buildDeadlineMs: 60_000,
    ...limits,
    directory,
  });
  try {
    await body(cache, directory);
  } finally {
    await rm(parent, { recursive: true, force: true });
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

const open = new AbortController().signal;

const roomy = { maxEntries: 8, maxBytes: 1024, maxAgeMs: 60_000 };

test("a second request for the same key is served from disk without a fetch", async () => {
  await withCache(roomy, async (cache, directory) => {
    const { counter, build } = builder(7);
    assertEquals([...await cache.read(key, build, open)], [7, 7, 7]);
    assertEquals([...await cache.read(key, build, open)], [7, 7, 7]);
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
    const first = cache.read(key, build, open);
    const second = cache.read(key, build, open);
    while (counter.calls === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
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
    await cache.read(key, mine.build, open);
    const other = {
      ...key,
      organizationId: "00000000-0000-4000-8000-000000000002",
    };
    assertEquals([...await cache.read(other, theirs.build, open)], [2, 2, 2]);
    assertEquals(theirs.counter.calls, 1);
    const otherRepository = {
      ...key,
      repositoryId: "00000000-0000-4000-8000-000000000004",
    };
    assertEquals([...await cache.read(otherRepository, theirs.build, open)], [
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
    await cache.read(key, failing, open).catch(() => null);
    const { counter, build } = builder(3);
    assertEquals([...await cache.read(key, build, open)], [3, 3, 3]);
    assertEquals(calls, 1);
    assertEquals(counter.calls, 1);
  });
});

test("the oldest bundle is evicted past the entry limit and its file removed", async () => {
  await withCache(
    { maxEntries: 1, maxBytes: 1024, maxAgeMs: 60_000 },
    async (cache, directory) => {
      const first = builder(1);
      await cache.read(key, first.build, open);
      await cache.read(
        { ...key, baseSha: "b".repeat(40) },
        builder(2).build,
        open,
      );
      assertEquals((await readdir(directory)).length, 1);
      await cache.read(key, first.build, open);
      assertEquals(first.counter.calls, 2);
    },
  );
});

test("bundles past the byte limit are evicted", async () => {
  await withCache(
    { maxEntries: 8, maxBytes: 4, maxAgeMs: 60_000 },
    async (cache, directory) => {
      const first = builder(1);
      await cache.read(key, first.build, open);
      await cache.read(
        { ...key, baseSha: "b".repeat(40) },
        builder(2).build,
        open,
      );
      assertEquals((await readdir(directory)).length, 1);
      await cache.read(key, first.build, open);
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
      await cache.read(key, build, open);
      clock = 500;
      await cache.read(key, build, open);
      assertEquals(counter.calls, 1);
      clock = 1_500;
      await cache.read(key, build, open);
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

test("one caller leaving does not stop the shared fetch for the others", async () => {
  await withCache(roomy, async (cache) => {
    let buildSignal: AbortSignal | null = null;
    let finish: (bytes: Uint8Array<ArrayBuffer>) => void = () => {};
    const build = (signal: AbortSignal) => {
      buildSignal = signal;
      return new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
        finish = resolve;
      });
    };
    const leaving = new AbortController();
    const first = cache.read(key, build, leaving.signal);
    const second = cache.read(key, build, open);
    await new Promise((resolve) => setTimeout(resolve, 10));
    leaving.abort(new Error("caller disconnected"));
    assertEquals(
      await first.then(() => "served", (error: Error) => error.message),
      "caller disconnected",
    );
    assertEquals((buildSignal as AbortSignal | null)?.aborted, false);
    finish(new Uint8Array([5, 6]));
    assertEquals([...await second], [5, 6]);
  });
});

test("waiters share one buffer instead of a copy each", async () => {
  await withCache(roomy, async (cache) => {
    const { build } = builder(8);
    const [first, second] = await Promise.all([
      cache.read(key, build, open),
      cache.read(key, build, open),
    ]);
    assertEquals(first === second, true);
  });
});

test("a new cache wipes bundles left in its directory by an earlier process", async () => {
  await withCache(roomy, async (_cache, directory) => {
    const leftover = createBaseBundleCache({
      ...roomy,
      buildDeadlineMs: 60_000,
      directory,
    });
    await leftover.read(key, builder(1).build, open);
    await writeFile(join(directory, "stale.bundle"), "old");
    const restarted = createBaseBundleCache({
      ...roomy,
      buildDeadlineMs: 60_000,
      directory,
    });
    await restarted.read(
      { ...key, baseSha: "b".repeat(40) },
      builder(2).build,
      open,
    );
    assertEquals((await readdir(directory)).length, 1);
  });
});

test("the built bytes are served when the disk write fails", async () => {
  const parent = await mkdtemp(join(tmpdir(), "base-bundle-cache-test-"));
  const blocked = join(parent, "not-a-directory");
  await writeFile(blocked, "file");
  try {
    const cache = createBaseBundleCache({
      ...roomy,
      buildDeadlineMs: 60_000,
      directory: join(blocked, "bundles"),
    });
    const { counter, build } = builder(9);
    assertEquals([...await cache.read(key, build, open)], [9, 9, 9]);
    assertEquals([...await cache.read(key, build, open)], [9, 9, 9]);
    assertEquals(counter.calls, 2);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
