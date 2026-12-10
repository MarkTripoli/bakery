import { test } from "node:test";
import { Buffer } from "node:buffer";
import { assertEquals } from "../helpers/assert.ts";
import {
  makeThumbnail,
  thumbnailArguments,
  type ToolRun,
  type ToolRunner,
} from "../../apps/server/src/modules/knowledge/probe-thumbnail.ts";
import {
  ARTIFACT_THUMBNAIL_MAX_BYTES,
  ARTIFACT_THUMBNAIL_MAX_SOURCE_PIXELS,
  ARTIFACT_THUMBNAIL_MAX_SOURCE_SIDE,
} from "@bakery/contracts/artifact-probe";

const JPEG_2X1 = Uint8Array.from([
  0xff,
  0xd8,
  0xff,
  0xc0,
  0x00,
  0x0b,
  0x08,
  0x00,
  0x01,
  0x00,
  0x02,
  0x01,
  0x01,
  0x11,
  0x00,
  0xff,
  0xd9,
]);

function runnerAnswering(answer: ToolRun) {
  const calls: (readonly string[])[] = [];
  const run: ToolRunner = (args) => {
    calls.push(args);
    return Promise.resolve(answer);
  };
  return { run, calls };
}

const PNG = { path: "/blob", mediaType: "image/png", width: 800, height: 600 };

test("a picture over the pixel limit never reaches the picture tool", async () => {
  const unused = runnerAnswering({
    code: 0,
    output: JPEG_2X1,
    overflow: false,
  });
  for (
    const size of [
      { width: 8001, height: 8000 },
      { width: ARTIFACT_THUMBNAIL_MAX_SOURCE_SIDE + 1, height: 1 },
      { width: 1, height: ARTIFACT_THUMBNAIL_MAX_SOURCE_SIDE + 1 },
      {
        width: ARTIFACT_THUMBNAIL_MAX_SOURCE_PIXELS,
        height: ARTIFACT_THUMBNAIL_MAX_SOURCE_PIXELS,
      },
    ]
  ) {
    assertEquals(
      await makeThumbnail({ ...PNG, ...size }, unused.run),
      { status: "none", reason: "too-many-pixels" },
      JSON.stringify(size),
    );
  }
  assertEquals(unused.calls.length, 0);
});

test("a result over the byte limit is no thumbnail", async () => {
  const over = runnerAnswering({
    code: null,
    output: new Uint8Array(ARTIFACT_THUMBNAIL_MAX_BYTES),
    overflow: true,
  });
  assertEquals(await makeThumbnail(PNG, over.run), {
    status: "none",
    reason: "output-too-large",
  });
});

test("a tool that fails, is missing or answers nothing is no thumbnail", async () => {
  for (
    const answer of [
      { code: 1, output: JPEG_2X1, overflow: false },
      { code: null, output: new Uint8Array(), overflow: false },
      { code: 0, output: new Uint8Array(), overflow: false },
      { code: 0, output: new Uint8Array([1, 2, 3]), overflow: false },
    ] satisfies ToolRun[]
  ) {
    assertEquals(
      await makeThumbnail(PNG, runnerAnswering(answer).run),
      { status: "none", reason: "unavailable" },
      JSON.stringify(answer.code),
    );
  }
});

test("only decoded picture types are handed to the tool", async () => {
  const unused = runnerAnswering({
    code: 0,
    output: JPEG_2X1,
    overflow: false,
  });
  assertEquals(
    await makeThumbnail({ ...PNG, mediaType: "text/plain" }, unused.run),
    { status: "none", reason: "not-an-image" },
  );
  for (const mediaType of ["image/svg+xml", "image/tiff", "image/heic"]) {
    assertEquals(
      await makeThumbnail({ ...PNG, mediaType }, unused.run),
      { status: "none", reason: "unsupported-format" },
      mediaType,
    );
  }
  assertEquals(
    await makeThumbnail({ path: "/blob", mediaType: "image/png" }, unused.run),
    { status: "none", reason: "unsupported-format" },
  );
  assertEquals(unused.calls.length, 0);
});

test("a path the tool could read as options or loader arguments is refused", async () => {
  const unused = runnerAnswering({
    code: 0,
    output: JPEG_2X1,
    overflow: false,
  });
  for (const path of ["/a[b]", "/a\nb", "/a\0b"]) {
    assertEquals(
      await makeThumbnail({ ...PNG, path }, unused.run),
      { status: "none", reason: "unavailable" },
    );
  }
  assertEquals(unused.calls.length, 0);
});

test("a good answer is a small JPEG with the size the bytes declare", async () => {
  const good = runnerAnswering({ code: 0, output: JPEG_2X1, overflow: false });
  assertEquals(await makeThumbnail(PNG, good.run), {
    status: "made",
    mediaType: "image/jpeg",
    width: 2,
    height: 1,
    base64: Buffer.from(JPEG_2X1).toString("base64"),
  });
  assertEquals(good.calls, [thumbnailArguments("/blob")]);
  assertEquals(good.calls[0].slice(0, 2), ["thumbnail", "/blob"]);
});

test("a tool that cannot start or cannot read the file is no thumbnail, never an exception", async () => {
  assertEquals(
    await makeThumbnail({ ...PNG, path: "/nonexistent/picture.png" }),
    { status: "none", reason: "unavailable" },
  );
});
