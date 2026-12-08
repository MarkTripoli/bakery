import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { sha256Hex } from "../../apps/server/src/platform/canonical-json.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import type { OrganizationBlobStore } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { buildContextPack } from "../../apps/server/src/modules/knowledge/context-packs.ts";
import { extractArtifactVersion } from "../../apps/server/src/modules/knowledge/extraction.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const ARTIFACT = "33333333-3333-4333-8333-333333333333";
const PRINCIPAL = "44444444-4444-4444-8444-444444444444";

async function blobVersion(text: string, sizeBytes?: number) {
  const content = new TextEncoder().encode(text);
  const sha256 = await sha256Hex(text);
  const identity = {
    id: VERSION,
    purged_at: null,
    artifact_id: ARTIFACT,
    media_type: "text/plain",
    size_bytes: sizeBytes ?? content.byteLength,
    sha256,
    blob_id: "55555555-5555-4555-8555-555555555555",
  };
  const transaction = {
    query: (sql: string) => {
      const rows = sql.includes("from bakery.artifact_versions v")
        ? [identity]
        : [];
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  const store = {
    read: () => Promise.resolve(content),
  } as unknown as OrganizationBlobStore;
  const context = {
    params: { id: VERSION },
    transaction,
    authority: { organizationId: ORG, subject: { principalId: PRINCIPAL } },
  } as unknown as ActionContext;
  return { context, store };
}

async function refusalOf(text: string, sizeBytes?: number) {
  const { context, store } = await blobVersion(text, sizeBytes);
  const error: unknown = await assertRejects(
    () => extractArtifactVersion(context, {}, store),
  );
  assert(error instanceof StandardError, String(error));
  return error.code;
}

test("a text version stored as a blob is read by window", async () => {
  const { context, store } = await blobVersion("first line\nsecond line\n");
  const window = await extractArtifactVersion(
    context,
    { startByte: 11, maxBytes: 6 },
    store,
  );
  assertEquals(
    [window.text, window.startByte, window.endByteExclusive, window.hasMore],
    ["second", 11, 17, true],
  );
});

test("a context pack carries the text of a blob version", async () => {
  const { context, store } = await blobVersion("notes for the step");
  const pack = await buildContextPack(context, {
    envelope: {
      modelContextTokens: 200_000,
      counts: {},
      reserved: {
        output: 8_000,
        toolResults: 4_000,
        compaction: 4_000,
        safetyMargin: 2_000,
      },
    },
    candidates: [{
      itemId: "notes",
      kind: "artifact",
      artifactVersionId: VERSION,
    }],
  }, store);
  assertEquals(pack.items.map((item) => item.text), ["notes for the step"]);
});

test("a blob that is not text, or is past the inline size, is refused", async () => {
  assertEquals(await refusalOf("a\u0000b"), "UNPROCESSABLE");
  assertEquals(await refusalOf("small", 11 * 1_048_576), "UNPROCESSABLE");
});
