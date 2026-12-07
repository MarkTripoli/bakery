import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import {
  contractSchemas,
  MAX_ARTIFACT_BYTES,
} from "../../packages/contracts/src/contracts.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { createArtifactReadHandlers } from "../../apps/server/src/modules/knowledge/reads.ts";

const VERSION_ID = "00000000-0000-4000-8000-0000000000c1";
const BLOB_ID = "00000000-0000-4000-8000-0000000000d1";

function contextOver(version: { size: number; blobId: string | null }) {
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("from bakery.artifact_versions v")) {
        return Promise.resolve({
          rows: [{
            id: VERSION_ID,
            media_type: "application/octet-stream",
            size_bytes: String(version.size),
            sha256: "a".repeat(64),
            purged_at: null,
            blob_id: version.blobId,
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
  } as unknown as ActionContext;
}

test("a blob-backed version above the inline limit reads as not probed yet, not as a server error", async () => {
  const handlers = createArtifactReadHandlers("secret");
  const answer = await handlers.readArtifactProbe(
    contextOver({ size: MAX_ARTIFACT_BYTES + 2_000_000, blobId: BLOB_ID }),
  );
  assertEquals(answer.status, null);
  assertEquals(contractSchemas.ArtifactProbeAnswer.parse(answer).status, null);
});

test("a blob-backed version above the inline limit still has a reference", async () => {
  const handlers = createArtifactReadHandlers("secret");
  const reference = await handlers.readArtifactVersionReference(
    contextOver({ size: MAX_ARTIFACT_BYTES + 2_000_000, blobId: BLOB_ID }),
  );
  assertEquals(reference.sizeBytes, MAX_ARTIFACT_BYTES + 2_000_000);
});

test("an inline version above the limit is still refused", async () => {
  const handlers = createArtifactReadHandlers("secret");
  const error = await assertRejects(
    () =>
      handlers.readArtifactProbe(
        contextOver({ size: MAX_ARTIFACT_BYTES + 1, blobId: null }),
      ),
    StandardError,
  );
  assertEquals(error.code, "INTERNAL");
});
