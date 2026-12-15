import { test } from "node:test";
import { Buffer } from "node:buffer";
import { assertEquals } from "../helpers/assert.ts";
import { prepareDraftOpen } from "../../apps/server/src/modules/knowledge/draft-persistence.ts";
import type { OrganizationBlobStore } from "../../apps/server/src/modules/catalog/storage-port.ts";
import type { PgTransactionClient } from "@bakery/persistence";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const ARTIFACT = "00000000-0000-4000-8000-000000000002";
const VERSION = "00000000-0000-4000-8000-000000000003";
const PUBLISHED = "# Plan\n\n1. Read the brief.\n2. Write the draft.\n";

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function transactionReturning(
  version: Record<string, unknown>,
): PgTransactionClient {
  return {
    query: (sql: string) =>
      Promise.resolve({
        rows: sql.includes("from bakery.artifact_drafts d") ? [] : [{
          task_id: "00000000-0000-4000-8000-000000000004",
          current_version_id: VERSION,
          media_type: "text/markdown",
          ...version,
        }],
      }),
  } as unknown as PgTransactionClient;
}

function storeHolding(bytes: Uint8Array): OrganizationBlobStore {
  return {
    read: () => Promise.resolve(bytes),
  } as unknown as OrganizationBlobStore;
}

test("a draft of a blob-backed version starts from the version's text", async () => {
  const bytes = new TextEncoder().encode(PUBLISHED);
  const prepared = await prepareDraftOpen(
    transactionReturning({
      content: null,
      blob_id: "00000000-0000-4000-8000-000000000005",
      sha256: await sha256Hex(bytes),
      size_bytes: bytes.byteLength,
    }),
    ORGANIZATION,
    ARTIFACT,
    storeHolding(bytes),
  );
  assertEquals("kind" in prepared && prepared.text, PUBLISHED);
});

test("a draft of an inline version starts from the version's text", async () => {
  const bytes = new TextEncoder().encode(PUBLISHED);
  const prepared = await prepareDraftOpen(
    transactionReturning({
      content: Buffer.from(bytes),
      blob_id: null,
      sha256: await sha256Hex(bytes),
      size_bytes: bytes.byteLength,
    }),
    ORGANIZATION,
    ARTIFACT,
    undefined,
  );
  assertEquals("kind" in prepared && prepared.text, PUBLISHED);
});
