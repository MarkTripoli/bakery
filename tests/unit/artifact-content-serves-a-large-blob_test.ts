import { assert, assertEquals, assertRejects } from "@std/assert";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { MAX_ARTIFACT_BYTES } from "../../packages/contracts/src/contracts.ts";
import {
  BLOB_CHUNK_BYTES,
  createArtifactReadHandlers,
} from "../../apps/server/src/modules/knowledge/reads.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { OrganizationBlobStore } from "../../apps/server/src/modules/catalog/storage-port.ts";

const VERSION_ID = "00000000-0000-4000-8000-0000000000c1";
const BLOB_ID = "00000000-0000-4000-8000-0000000000d1";
const SIZE = 2 * BLOB_CHUNK_BYTES + 123;
const BYTES = new Uint8Array(SIZE).map((_, index) => index % 251);
const SHA = Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", BYTES)),
  (byte) => byte.toString(16).padStart(2, "0"),
).join("");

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

function chunkedStore(held: Uint8Array) {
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
      return Promise.resolve(held.slice(offset, offset + length));
    },
  } as unknown as OrganizationBlobStore;
  return { store, asked };
}

function contentOf(store: OrganizationBlobStore) {
  return createArtifactReadHandlers("secret", store)
    .readArtifactContent(contextOver(BLOB_ID));
}

Deno.test("a large blob is served whole while the store never gets a read larger than one chunk", async () => {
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
  assertEquals(asked, [BLOB_CHUNK_BYTES, BLOB_CHUNK_BYTES, 123]);
});

Deno.test("a large blob that disagrees with its digest never delivers the whole file", async () => {
  const altered = BYTES.slice();
  altered[0] ^= 1;
  const response = await contentOf(chunkedStore(altered).store);
  let delivered = 0;
  const failure = await assertRejects(async () => {
    for await (const chunk of response.body!) delivered += chunk.byteLength;
  }, StandardError);
  assertEquals(failure.code, "ARTIFACT_CONTENT_MISMATCH");
  assert(delivered < SIZE);
});

Deno.test("a large blob the store cannot read answers an error before any byte is promised", async () => {
  const store = {
    readRange: () => Promise.reject(new StandardError({ code: "INTERNAL" })),
  } as unknown as OrganizationBlobStore;
  await assertRejects(() => contentOf(store), StandardError);
});
