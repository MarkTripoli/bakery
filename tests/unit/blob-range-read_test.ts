import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { readBlobRange } from "../../apps/server/src/modules/knowledge/reads.ts";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import {
  blobObjectKey,
  type SkillObjectStore,
} from "../../apps/server/src/modules/catalog/storage-port.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const DIGEST = "b".repeat(64);
const SIZE = 64 * 1024 * 1024;

function spyStore() {
  const calls: { op: string; key: string; offset?: number; length?: number }[] =
    [];
  const store: SkillObjectStore = {
    putIfAbsent() {
      return Promise.reject(new Error("a read never writes"));
    },
    read(key) {
      calls.push({ op: "read", key });
      return Promise.reject(new Error("a range must not load the whole blob"));
    },
    readRange(key, expectedSize, offset, length) {
      calls.push({ op: "readRange", key, offset, length });
      assertEquals(expectedSize, SIZE);
      return Promise.resolve(
        Uint8Array.from({ length }, (_, index) => (offset + index) % 251),
      );
    },
    recover() {
      return Promise.reject(new Error("a read never recovers"));
    },
    stat() {
      return Promise.resolve({ sizeBytes: SIZE });
    },
    delete() {
      return Promise.resolve(false);
    },
    list() {
      throw new Error("a read never lists");
    },
  };
  return { store, calls };
}

test("a range of a large blob reads exactly its bytes and never the whole blob", async () => {
  const { store, calls } = spyStore();
  const bytes = await readBlobRange(
    new ScopedOrganizationBlobStore(store),
    ORG,
    { sha256: DIGEST, size_bytes: SIZE },
    { start: 40_000_000, end: 40_000_009 },
  );
  assertEquals(
    [...bytes],
    Array.from({ length: 10 }, (_, index) => (40_000_000 + index) % 251),
  );
  assertEquals(calls, [{
    op: "readRange",
    key: blobObjectKey(ORG, DIGEST),
    offset: 40_000_000,
    length: 10,
  }]);
});

test("a range longer than the ceiling is refused before the store is asked", async () => {
  const { store, calls } = spyStore();
  await assertRejects(
    () =>
      readBlobRange(
        new ScopedOrganizationBlobStore(store),
        ORG,
        { sha256: DIGEST, size_bytes: SIZE },
        { start: 0, end: 8 * 1024 * 1024 },
      ),
    StandardError,
  );
  assertEquals(calls, []);
});
