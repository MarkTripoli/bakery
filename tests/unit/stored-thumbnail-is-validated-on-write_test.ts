import { test } from "node:test";
import { Buffer } from "node:buffer";
import { assertEquals } from "../helpers/assert.ts";
import {
  STORED_THUMBNAIL_MAX_BYTES,
  thumbnailValues,
} from "../../apps/server/src/modules/knowledge/blob-probes.ts";

const made = (overrides: Record<string, unknown> = {}) =>
  ({
    status: "made",
    mediaType: "image/jpeg",
    width: 2,
    height: 1,
    base64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"),
    ...overrides,
  }) as never;

const NONE = ["none", null, null, null, null];

test("no thumbnail asked leaves every thumbnail column empty", () => {
  assertEquals(thumbnailValues(undefined), [null, null, null, null, null]);
});

test("a thumbnail the sandbox could not make is stored as none", () => {
  assertEquals(
    thumbnailValues({ status: "none", reason: "too-many-pixels" }),
    NONE,
  );
});

test("a good thumbnail is stored as ready with its bytes", () => {
  const values = thumbnailValues(made());
  assertEquals(values.slice(0, 3), ["ready", "image/jpeg", 2]);
  assertEquals(values[3], 1);
  assertEquals(Array.from(values[4] as Uint8Array), [0xff, 0xd8, 0xff, 0xd9]);
});

test("a thumbnail over the stored size, empty, or oddly described is stored as none", () => {
  const oversize = Buffer.alloc(STORED_THUMBNAIL_MAX_BYTES + 1, 1)
    .toString("base64");
  for (
    const bad of [
      made({ base64: oversize }),
      made({ base64: "" }),
      made({ mediaType: "image/png" }),
      made({ width: 0 }),
      made({ height: 1.5 }),
    ]
  ) {
    assertEquals(thumbnailValues(bad), NONE);
  }
});
