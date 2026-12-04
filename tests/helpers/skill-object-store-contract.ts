import { assertEquals, assertRejects } from "@std/assert";
import { createHash } from "node:crypto";
import { skillObjectKey } from "../../apps/server/src/modules/catalog/identity.ts";
import {
  blobObjectKey,
  SkillFileStoreError,
  type SkillObjectStore,
} from "../../apps/server/src/modules/catalog/storage-port.ts";

function dropFirstPutResponse(store: SkillObjectStore): SkillObjectStore {
  let drop = true;
  return {
    read: store.read.bind(store),
    readRange: store.readRange.bind(store),
    stat: store.stat.bind(store),
    recover: store.recover.bind(store),
    list: store.list.bind(store),
    delete: store.delete.bind(store),
    async putIfAbsent(key, bytes, digest) {
      await store.putIfAbsent(key, bytes, digest);
      if (drop) {
        drop = false;
        throw new SkillFileStoreError("SKILL_FILE_DEPENDENCY_UNAVAILABLE");
      }
    },
  };
}

export async function skillObjectStoreContract(
  store: SkillObjectStore,
  replaceStoredBytes: (key: string, bytes: Uint8Array) => Promise<void>,
): Promise<void> {
  const bytes = new TextEncoder().encode("immutable fixture bytes\n");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const key = skillObjectKey(crypto.randomUUID(), crypto.randomUUID(), digest);
  const interrupted = dropFirstPutResponse(store);
  await assertRejects(
    () => interrupted.putIfAbsent(key, bytes, digest),
    SkillFileStoreError,
    "SKILL_FILE_DEPENDENCY_UNAVAILABLE",
  );
  assertEquals(await store.read(key, digest, bytes.length), bytes);
  await interrupted.putIfAbsent(key, bytes, digest);
  await Promise.all(
    Array.from({ length: 8 }, () => store.putIfAbsent(key, bytes, digest)),
  );
  await store.recover(key, digest, bytes.length);
  assertEquals(await store.read(key, digest, bytes.length), bytes);
  assertEquals(
    await store.readRange(key, bytes.length, 2, 7),
    bytes.slice(2, 9),
  );
  await assertRejects(
    () => store.readRange(key, bytes.length, bytes.length - 1, 2),
    SkillFileStoreError,
    "SKILL_FILE_RANGE_INVALID",
  );
  // `stat` reports the size `read` will verify against, and null for an
  // object that is not there rather than throwing.
  assertEquals(await store.stat(key), { sizeBytes: bytes.length });
  assertEquals(
    await store.stat(
      skillObjectKey(crypto.randomUUID(), crypto.randomUUID(), digest),
    ),
    null,
  );
  const blobBytes = new TextEncoder().encode("organization blob bytes\n");
  const blobDigest = createHash("sha256").update(blobBytes).digest("hex");
  const blobKey = blobObjectKey(crypto.randomUUID(), blobDigest);
  await store.putIfAbsent(blobKey, blobBytes, blobDigest);
  await store.putIfAbsent(blobKey, blobBytes, blobDigest);
  await store.recover(blobKey, blobDigest, blobBytes.length);
  assertEquals(
    await store.read(blobKey, blobDigest, blobBytes.length),
    blobBytes,
  );
  assertEquals(await store.stat(blobKey), { sizeBytes: blobBytes.length });
  const organizationId = crypto.randomUUID();
  for (
    const refused of [
      `organizations/${organizationId}/plugin-bundles/sha256/${digest}`,
      `organizations/${organizationId}/blobs/sha256/${digest}/extra`,
      `organizations/${organizationId}/blobs/${digest}`,
      `blobs/sha256/${digest}`,
      `bakery-probe/${crypto.randomUUID()}`,
    ]
  ) {
    for (
      const call of [
        () => store.putIfAbsent(refused, bytes, digest),
        () => store.read(refused, digest, bytes.length),
        () => store.recover(refused, digest, bytes.length),
        () => store.stat(refused),
        () => store.delete(refused),
      ]
    ) {
      await assertRejects(call, SkillFileStoreError, "SKILL_FILE_KEY_INVALID");
    }
  }
  const inventory = [];
  for await (const object of store.list()) inventory.push(object);
  assertEquals(inventory.filter((item) => item.objectKey === key), [{
    objectKey: key,
    sha256: digest,
    sizeBytes: bytes.length,
  }]);
  assertEquals(inventory.filter((item) => item.objectKey === blobKey), [{
    objectKey: blobKey,
    sha256: blobDigest,
    sizeBytes: blobBytes.length,
  }]);

  // Seed conflicting stored bytes so the valid put reaches conditional creation.
  const replacement = new TextEncoder().encode("different fixture bytes\n");
  const replacementDigest = createHash("sha256").update(replacement).digest(
    "hex",
  );
  await replaceStoredBytes(key, replacement);
  try {
    const error = await assertRejects(
      () => store.putIfAbsent(key, bytes, digest),
      SkillFileStoreError,
    );
    assertEquals(
      [
        "SKILL_OBJECT_DIGEST_CONFLICT",
        "SKILL_CONTENT_INTEGRITY_FAILED",
      ].includes(error.code),
      true,
    );
    assertEquals(
      await store.read(key, replacementDigest, replacement.length),
      replacement,
    );
  } finally {
    await replaceStoredBytes(key, bytes);
  }
  assertEquals(await store.read(key, digest, bytes.length), bytes);
  await assertRejects(() => store.read(key, "0".repeat(64), bytes.length));
  await assertRejects(() => store.read(key, digest, bytes.length + 1));

  // `delete` removes the bytes and answers whether they were there: true once,
  // false the second time. Collection deletes outside its transaction and
  // writes the tombstone after, so a retry after a crash must be able to tell
  // "already gone" from a failure rather than treating the absent key as one.
  assertEquals(await store.delete(key), true);
  assertEquals(await store.stat(key), null);
  assertEquals(await store.delete(key), false);
  assertEquals(await store.delete(blobKey), true);
  assertEquals(await store.stat(blobKey), null);
}
