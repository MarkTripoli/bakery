import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";

export type BaseBundleKey = {
  organizationId: string;
  repositoryId: string;
  baseSha: string;
};

export type BaseBundleCacheLimits = {
  maxEntries: number;
  maxBytes: number;
  maxAgeMs: number;
  now?: () => number;
  makeDirectory?: () => Promise<string>;
};

export type BaseBundleCache = {
  read(
    key: BaseBundleKey,
    build: () => Promise<Uint8Array<ArrayBuffer>>,
  ): Promise<Uint8Array<ArrayBuffer>>;
  clear(): Promise<void>;
};

type StoredBundle = { path: string; bytes: number; storedAt: number };

export const BASE_BUNDLE_CACHE_LIMITS: BaseBundleCacheLimits = {
  maxEntries: 32,
  maxBytes: 2_147_483_648,
  maxAgeMs: 6 * 60 * 60 * 1000,
};

async function keyName(key: BaseBundleKey): Promise<string> {
  return await sha256Hex(canonicalJson({
    baseSha: key.baseSha.toLowerCase(),
    organizationId: key.organizationId.toLowerCase(),
    repositoryId: key.repositoryId.toLowerCase(),
  }));
}

async function copyOf(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const read = await readFile(path);
  const bytes = new Uint8Array(read.byteLength);
  bytes.set(read);
  return bytes;
}

export function createBaseBundleCache(
  limits: BaseBundleCacheLimits,
): BaseBundleCache {
  const now = limits.now ?? Date.now;
  const stored = new Map<string, StoredBundle>();
  const pending = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  let directory: Promise<string> | null = null;

  const cacheDirectory = () => {
    directory ??= (limits.makeDirectory ??
      (() => mkdtemp(join(tmpdir(), "bakery-base-bundles-"))))();
    return directory;
  };

  const forget = async (name: string) => {
    const entry = stored.get(name);
    if (entry === undefined) return;
    stored.delete(name);
    await rm(entry.path, { force: true });
  };

  const totalBytes = () =>
    [...stored.values()].reduce((sum, entry) => sum + entry.bytes, 0);

  const evict = async () => {
    const oldest = now() - limits.maxAgeMs;
    for (const [name, entry] of [...stored]) {
      if (entry.storedAt <= oldest) await forget(name);
    }
    while (
      stored.size > limits.maxEntries || totalBytes() > limits.maxBytes
    ) {
      const first = stored.keys().next();
      if (first.done) break;
      await forget(first.value);
    }
  };

  const store = async (name: string, bytes: Uint8Array<ArrayBuffer>) => {
    if (bytes.byteLength > limits.maxBytes) return;
    const path = join(await cacheDirectory(), `${name}.bundle`);
    await writeFile(path, bytes, { mode: 0o600 });
    stored.set(name, { path, bytes: bytes.byteLength, storedAt: now() });
    await evict();
  };

  const fromDisk = async (
    name: string,
  ): Promise<Uint8Array<ArrayBuffer> | null> => {
    await evict();
    const entry = stored.get(name);
    if (entry === undefined) return null;
    const bytes = await copyOf(entry.path).catch(() => null);
    if (bytes === null || bytes.byteLength !== entry.bytes) {
      await forget(name);
      return null;
    }
    stored.delete(name);
    stored.set(name, entry);
    return bytes;
  };

  return {
    async read(key, build) {
      const name = await keyName(key);
      const shared = pending.get(name);
      if (shared !== undefined) return (await shared).slice();
      const work = (async () => {
        const cached = await fromDisk(name);
        if (cached !== null) return cached;
        const built = await build();
        await store(name, built);
        return built;
      })();
      pending.set(name, work);
      try {
        return (await work).slice();
      } finally {
        pending.delete(name);
      }
    },
    async clear() {
      for (const name of [...stored.keys()]) await forget(name);
    },
  };
}
