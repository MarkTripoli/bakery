import { Buffer } from "node:buffer";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { apiCall, expectJson } from "./fixed-coding-preset.ts";
import type { WorkerFixture } from "./worker-execution.ts";

const PART_BYTES = 3 * 1_048_576;

export async function uploadBlob(fixture: WorkerFixture, bytes: Uint8Array) {
  const sha256 = await sha256Bytes(bytes);
  const session = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/blobs/uploads", {
      body: { sha256, sizeBytes: bytes.length, mediaType: "text/plain" },
    }),
    201,
  );
  for (let offset = 0; offset < bytes.length; offset += PART_BYTES) {
    const part = bytes.subarray(offset, offset + PART_BYTES);
    await expectJson(
      await apiCall(
        fixture,
        fixture,
        "PUT",
        `/v1/blobs/uploads/${session.id}/parts/${offset / PART_BYTES + 1}`,
        {
          body: {
            sha256: await sha256Bytes(part),
            content: Buffer.from(part).toString("base64"),
          },
        },
      ),
      200,
    );
  }
  return (await expectJson<{ id: string }>(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/blobs/uploads/${session.id}/complete`,
      { body: {} },
    ),
    201,
  )).id;
}
