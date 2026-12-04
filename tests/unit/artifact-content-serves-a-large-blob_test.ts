import { assertEquals } from "@std/assert";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { MAX_ARTIFACT_BYTES } from "../../packages/contracts/src/contracts.ts";
import { createArtifactReadHandlers } from "../../apps/server/src/modules/knowledge/reads.ts";
import type { OrganizationBlobStore } from "../../apps/server/src/modules/catalog/storage-port.ts";

const VERSION_ID = "00000000-0000-4000-8000-0000000000c1";
const BLOB_ID = "00000000-0000-4000-8000-0000000000d1";
const SIZE = MAX_ARTIFACT_BYTES + 2_000_000;
const BYTES = new Uint8Array(SIZE);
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

Deno.test("the content of a blob-backed version above the inline limit is served from its blob", async () => {
  const store = {
    read: () => Promise.resolve(BYTES),
  } as unknown as OrganizationBlobStore;
  const handlers = createArtifactReadHandlers("secret", store);
  const response = await handlers.readArtifactContent(contextOver(BLOB_ID));
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Content-Length"), String(SIZE));
});
