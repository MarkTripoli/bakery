import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readPullRequestDescription } from "../../apps/server/src/modules/delivery/pull-request-description.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const REF = {
  artifactId: "11111111-1111-4111-8111-111111111111",
  versionId: "22222222-2222-4222-8222-222222222222",
  sha256: "c".repeat(64),
};

type Row = {
  sha256: string;
  publicationStatus: string;
  mediaType: string;
  content: Uint8Array | null;
};

const markdown = (text: string): Row => ({
  sha256: REF.sha256,
  publicationStatus: "current",
  mediaType: "text/markdown",
  content: new TextEncoder().encode(text),
});

function reading(row: Row | undefined): PgTransactionClient {
  return {
    query: () => Promise.resolve({ rows: row === undefined ? [] : [row] }),
  } as unknown as PgTransactionClient;
}

const read = (row: Row | undefined) =>
  readPullRequestDescription(reading(row), {
    organizationId: "org",
    taskId: "task",
    reference: REF,
  });

test("a markdown document of the task is read as the description, exactly as written", async () => {
  assertEquals(await read(markdown("## Changed\n\n- one\n")), {
    kind: "read",
    text: "## Changed\n\n- one\n",
  });
});

test("a version of another task or with another digest is refused as unknown", async () => {
  assertEquals(await read(undefined), {
    kind: "refused",
    reason: "description_unknown",
  });
  assertEquals(await read({ ...markdown("Text"), sha256: "d".repeat(64) }), {
    kind: "refused",
    reason: "description_unknown",
  });
});

test("a version that is not current is refused, whatever it says", async () => {
  assertEquals(
    await read({ ...markdown("Text"), publicationStatus: "refused" }),
    { kind: "refused", reason: "description_not_current" },
  );
});

test("a version that is not text, or not valid UTF-8, is refused", async () => {
  assertEquals(await read({ ...markdown("Text"), mediaType: "image/png" }), {
    kind: "refused",
    reason: "description_not_text",
  });
  assertEquals(await read({ ...markdown("Text"), content: null }), {
    kind: "refused",
    reason: "description_not_text",
  });
  assertEquals(
    await read({ ...markdown("Text"), content: new Uint8Array([0xff, 0xfe]) }),
    { kind: "refused", reason: "description_not_text" },
  );
});

test("a blank document is refused, and one over 65,536 characters is refused", async () => {
  assertEquals(await read(markdown("  \n ")), {
    kind: "refused",
    reason: "description_blank",
  });
  assertEquals(await read(markdown("a".repeat(65_537))), {
    kind: "refused",
    reason: "description_too_long",
  });
  assertEquals((await read(markdown("a".repeat(65_536)))).kind, "read");
});
