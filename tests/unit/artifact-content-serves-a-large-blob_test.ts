import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { MAX_ARTIFACT_BYTES } from "../../packages/contracts/src/contracts.ts";
import {
  BLOB_CHUNK_BYTES,
  createArtifactReadHandlers,
  readBlobBody,
} from "../../apps/server/src/modules/knowledge/reads.ts";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  blobObjectKey,
  type OrganizationBlobStore,
  SkillFileStoreError,
} from "../../apps/server/src/modules/catalog/storage-port.ts";
import { rm, writeFile, chmod, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";

const VERSION_ID = "00000000-0000-4000-8000-0000000000c1";
const BLOB_ID = "00000000-0000-4000-8000-0000000000d1";
const SIZE = 2 * BLOB_CHUNK_BYTES + 123;
const BYTES = new Uint8Array(SIZE).map((_, index) => index % 251);
const SHA = await digestOf(BYTES);

async function digestOf(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

function contextOver(blobId: string | null) {
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("from bakery.artifact_versions v")) {
        return Promise.resolve({
          rows: [{
            id: VERSION_ID,
            media_type: "application/octet-stream",
            size_bytes: String(SIZE),
            sha256: SHA,
            purged_at: null,
            blob_id: blobId,
            content: null,
          }],
        });
      }
      return Promise.resolve({ rows: [] });
    },
  };
  return {
    transaction,
    authority: { organizationId: "org", subject: { principalId: "person" } },
    params: { id: VERSION_ID },
    request: new Request("http://localhost/content"),
  } as unknown as ActionContext;
}

function chunkedStore(held: Uint8Array, later: Uint8Array = held) {
  const asked: number[] = [];
  const store = {
    read: (_organizationId: string, _sha256: string, size: number) => {
      asked.push(size);
      return Promise.resolve(held);
    },
    readRange: (
      _organizationId: string,
      _sha256: string,
      _size: number,
      offset: number,
      length: number,
    ) => {
      asked.push(length);
      const source = asked.length > Math.ceil(SIZE / BLOB_CHUNK_BYTES)
        ? later
        : held;
      return Promise.resolve(source.slice(offset, offset + length));
    },
  } as unknown as OrganizationBlobStore;
  return { store, asked };
}

function contentOf(store: OrganizationBlobStore) {
  return createArtifactReadHandlers("secret", store)
    .readArtifactContent(contextOver(BLOB_ID));
}

test("a large blob is served whole while the store never gets a read larger than one chunk", async () => {
  assert(SIZE > MAX_ARTIFACT_BYTES);
  const { store, asked } = chunkedStore(BYTES);
  const response = await contentOf(store);
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Content-Length"), String(SIZE));
  const served = new Uint8Array(await response.arrayBuffer());
  assertEquals(served.byteLength, SIZE);
  assertEquals(
    new Uint8Array(await crypto.subtle.digest("SHA-256", served)),
    new Uint8Array(await crypto.subtle.digest("SHA-256", BYTES)),
  );
  const pass = [BLOB_CHUNK_BYTES, BLOB_CHUNK_BYTES, 123];
  assertEquals(asked, [...pass, ...pass]);
});

function altered() {
  const bytes = BYTES.slice();
  bytes[0] ^= 1;
  return bytes;
}

async function refusal(store: OrganizationBlobStore) {
  return (await assertRejects(() => contentOf(store), StandardError)).code;
}

test("a large blob that disagrees with its digest is refused as a mismatch before any byte is promised", async () => {
  assertEquals(
    await refusal(chunkedStore(altered()).store),
    "ARTIFACT_CONTENT_MISMATCH",
  );
});

test("a large blob that changes after its check never delivers the whole file", async () => {
  const response = await contentOf(chunkedStore(BYTES, altered()).store);
  let delivered = 0;
  const failure = await assertRejects(async () => {
    for await (const chunk of response.body!) delivered += chunk.byteLength;
  }, StandardError);
  assertEquals(failure.code, "ARTIFACT_CONTENT_MISMATCH");
  assert(delivered < SIZE);
});

function failingStore() {
  return Promise.reject(
    new SkillFileStoreError("SKILL_CONTENT_INTEGRITY_FAILED"),
  );
}

test("a large blob the store finds damaged is refused as a mismatch", async () => {
  const store = { readRange: failingStore } as unknown as OrganizationBlobStore;
  assertEquals(await refusal(store), "ARTIFACT_CONTENT_MISMATCH");
});

const ORGANIZATION = "00000000-0000-4000-8000-0000000000e1";

const DAMAGE: ReadonlyArray<[string, (bytes: Uint8Array) => Uint8Array]> = [
  ["changed", (bytes) => bytes.map((byte, at) => at === 0 ? byte ^ 1 : byte)],
  ["cut short", (bytes) => bytes.slice(0, bytes.byteLength - 1)],
  ["grown", (bytes) => new Uint8Array([...bytes, 0])],
];

async function withStoredFile(
  bytes: Uint8Array,
  use: (
    store: OrganizationBlobStore,
    stored: never,
    path: string,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "bakery-damaged-blob-"));
  const sha256 = await digestOf(bytes);
  const store = new ScopedOrganizationBlobStore(new SkillFileStore(root));
  try {
    await store.putIfAbsent(ORGANIZATION, sha256, bytes);
    await use(
      store,
      { size_bytes: String(bytes.byteLength), sha256 } as never,
      `${root}/${blobObjectKey(ORGANIZATION, sha256)}`,
    );
  } finally {
    await rm(root, { recursive: true });
  }
}

for (const [damage, apply] of DAMAGE) {
  for (
    const [span, bytes] of [
      ["one chunk", new TextEncoder().encode("a small stored file")],
      ["more than one chunk", BYTES],
    ] as const
  ) {
    test(`a stored file of ${span} that was ${damage} is refused as a mismatch`, async () => {
      if (process.platform !== "linux") return;
      await withStoredFile(bytes, async (store, stored, path) => {
        await writeFile(path, apply(bytes));
        const failure = await assertRejects(
          () => readBlobBody(store, ORGANIZATION, stored),
          StandardError,
        );
        assertEquals(failure.code, "ARTIFACT_CONTENT_MISMATCH");
      });
    });
  }
}

test("a stored file that was deleted is refused as a mismatch", async () => {
  if (process.platform !== "linux") return;
  const bytes = new TextEncoder().encode("a small stored file");
  await withStoredFile(bytes, async (store, stored, path) => {
    await rm(path);
    const failure = await assertRejects(
      () => readBlobBody(store, ORGANIZATION, stored),
      StandardError,
    );
    assertEquals(failure.code, "ARTIFACT_CONTENT_MISMATCH");
  });
});

test("a stored file the store refuses for its permissions is not called a mismatch", async () => {
  if (process.platform !== "linux") return;
  const bytes = new TextEncoder().encode("a small stored file");
  await withStoredFile(bytes, async (store, stored, path) => {
    await chmod(path, 0o644);
    const failure = await assertRejects(
      () => readBlobBody(store, ORGANIZATION, stored),
      SkillFileStoreError,
    );
    assertEquals(failure.code, "SKILL_FILE_OBJECT_UNSAFE");
  });
});

test("a large blob the store cannot read answers an error before any byte is promised", async () => {
  const store = {
    readRange: () => Promise.reject(new StandardError({ code: "INTERNAL" })),
  } as unknown as OrganizationBlobStore;
  await assertRejects(() => contentOf(store), StandardError);
});
