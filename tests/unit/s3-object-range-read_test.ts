import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { S3SkillObjectStore } from "../../apps/server/src/modules/catalog/s3-store.ts";
import { createSkillS3Client } from "../../apps/server/src/modules/catalog/storage-backend.ts";
import { SkillFileStoreError } from "../../apps/server/src/modules/catalog/storage-port.ts";

const whole = new TextEncoder().encode("immutable fixture bytes\n");
const digest = createHash("sha256").update(whole).digest("hex");
const key = `organizations/${crypto.randomUUID()}/blobs/sha256/${digest}`;

function wholeObjectChecksum(): string {
  const sum = new Uint8Array(4);
  new DataView(sum.buffer).setUint32(0, crc32(whole));
  return btoa(String.fromCharCode(...sum));
}

function storeAnswering(body: Uint8Array, status: number, range?: string) {
  const client = createSkillS3Client({ endpoint: "http://127.0.0.1:9" }, {
    accessKeyId: "fixture-only",
    secretAccessKey: "fixture-only-secret",
  });
  client.config.requestHandler = {
    handle: () =>
      Promise.resolve({
        response: {
          statusCode: status,
          headers: {
            "x-amz-checksum-crc32": wholeObjectChecksum(),
            ...(range === undefined ? {} : { "content-range": range }),
          },
          body: new Blob([new Uint8Array(body)]).stream(),
        },
      }),
  } as never;
  return new S3SkillObjectStore(client, "bakery-skill-fixture");
}

test("a byte range is read from a store that answers it with the whole object's checksum", async () => {
  const store = storeAnswering(
    whole.slice(2, 9),
    206,
    `bytes 2-8/${whole.length}`,
  );
  assertEquals(
    await store.readRange(key, whole.length, 2, 7),
    whole.slice(2, 9),
  );
});

test("a whole read still refuses bytes that do not match the object", async () => {
  const altered = new Uint8Array(whole);
  altered[0] ^= 1;
  await assertRejects(
    () => storeAnswering(altered, 200).read(key, digest, whole.length),
    SkillFileStoreError,
  );
  assertEquals(
    await storeAnswering(whole, 200).read(key, digest, whole.length),
    whole,
  );
});
