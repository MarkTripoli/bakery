import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  makePoster,
  posterArguments,
  posterSecond,
} from "../../apps/server/src/modules/knowledge/probe-poster.ts";
import type {
  ToolRun,
  ToolRunner,
} from "../../apps/server/src/modules/knowledge/probe-thumbnail.ts";
import { classifyArtifactMedia } from "../../apps/server/src/modules/knowledge/media.ts";
import { ARTIFACT_THUMBNAIL_MAX_BYTES } from "@bakery/contracts/artifact-probe";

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

function runnerAnswering(...answers: ToolRun[]) {
  const calls: (readonly string[])[] = [];
  const run: ToolRunner = (args) => {
    calls.push(args);
    return Promise.resolve(
      answers[Math.min(calls.length, answers.length) - 1]!,
    );
  };
  return { run, calls };
}

const MP4 = { path: "/spool/clip.blob", mediaType: "video/mp4" };
const MADE: ToolRun = { code: 0, output: JPEG_2X1, overflow: false };
const EMPTY: ToolRun = { code: 0, output: new Uint8Array(), overflow: false };

test("a poster is one frame, scaled down, from a file the tool may only open as a file", async () => {
  const tool = runnerAnswering(MADE);
  const poster = await makePoster({ ...MP4, durationMs: 60_000 }, tool.run);
  assertEquals(poster.status, "made");
  assertEquals(tool.calls.length, 1);
  const args = tool.calls[0]!;
  assertEquals(args.includes("-nostdin"), true);
  assertEquals(args.slice(args.indexOf("-protocol_whitelist"))[1], "file");
  assertEquals(args[args.indexOf("-i") + 1], "file:/spool/clip.blob");
  assertEquals(args[args.indexOf("-frames:v") + 1], "1");
  assertEquals(args[args.indexOf("-f") + 1], "mov");
  assertEquals(args.at(-1), "pipe:1");
});

test("the frame is taken one second in, or the middle of a shorter video", () => {
  assertEquals(posterSecond(undefined), 1);
  assertEquals(posterSecond(60_000), 1);
  assertEquals(posterSecond(1_000), 0.5);
  assertEquals(posterSecond(0), 0);
  assertEquals(posterArguments("/a", "matroska", 0.5).includes("0.5"), true);
});

test("only the containers the tool is told about are opened", async () => {
  const unused = runnerAnswering(MADE);
  for (
    const mediaType of [
      "video/ogg",
      "video/x-msvideo",
      "image/png",
      "text/plain",
    ]
  ) {
    assertEquals(
      await makePoster({ ...MP4, mediaType }, unused.run),
      { status: "none", reason: "unsupported-format" },
      mediaType,
    );
  }
  assertEquals(
    (await makePoster(
      { ...MP4, mediaType: "video/webm" },
      runnerAnswering(MADE).run,
    )).status,
    "made",
  );
  assertEquals(unused.calls.length, 0);
});

test("a path that is not absolute or holds a line break never reaches the tool", async () => {
  const unused = runnerAnswering(MADE);
  for (const path of ["clip.mp4", "-i", "/a\nb", "/a\0b"]) {
    assertEquals(
      await makePoster({ ...MP4, path }, unused.run),
      { status: "none", reason: "unavailable" },
      JSON.stringify(path),
    );
  }
  assertEquals(unused.calls.length, 0);
});

test("a tool that fails, is missing or answers nothing useful is no poster", async () => {
  for (
    const answer of [
      { code: 1, output: JPEG_2X1, overflow: false },
      { code: null, output: new Uint8Array(), overflow: false },
      { code: 0, output: new Uint8Array([1, 2, 3]), overflow: false },
    ] satisfies ToolRun[]
  ) {
    assertEquals(
      await makePoster(MP4, runnerAnswering(answer).run),
      { status: "none", reason: "unavailable" },
      JSON.stringify(answer.code),
    );
  }
});

test("a frame over the byte limit is no poster", async () => {
  const over = runnerAnswering({
    code: null,
    output: new Uint8Array(ARTIFACT_THUMBNAIL_MAX_BYTES),
    overflow: true,
  });
  assertEquals(await makePoster(MP4, over.run), {
    status: "none",
    reason: "output-too-large",
  });
});

test("a clean exit with no frame is tried once more from the first frame, and a timeout is not", async () => {
  const retried = runnerAnswering(EMPTY, MADE);
  assertEquals((await makePoster(MP4, retried.run)).status, "made");
  assertEquals(retried.calls.length, 2);
  assertEquals(retried.calls[1]![retried.calls[1]!.indexOf("-ss") + 1], "0");

  const timedOut = runnerAnswering({
    code: null,
    output: new Uint8Array(),
    overflow: false,
  });
  assertEquals(await makePoster(MP4, timedOut.run), {
    status: "none",
    reason: "unavailable",
  });
  assertEquals(timedOut.calls.length, 1);
});

const ftyp = (brand: string) =>
  new Uint8Array([
    0,
    0,
    0,
    24,
    ...new TextEncoder().encode("ftyp" + brand),
    ...new Uint8Array(12),
  ]);

const ebml = (docType: string) =>
  new Uint8Array([
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x93,
    0x42,
    0x82,
    0x80 | docType.length,
    ...new TextEncoder().encode(docType),
    ...new Uint8Array(12),
  ]);

const sniffed = (content: Uint8Array) =>
  classifyArtifactMedia({ content })?.mediaType;

test("only the MP4 brands that mean video are labelled video", () => {
  for (
    const brand of [
      "isom",
      "iso2",
      "iso6",
      "mp41",
      "mp42",
      "avc1",
      "M4V ",
      "3gp4",
      "3g2a",
      "dash",
    ]
  ) {
    assertEquals(sniffed(ftyp(brand)), "video/mp4", brand);
  }
  assertEquals(sniffed(ftyp("qt  ")), "video/quicktime");
  assertEquals(sniffed(ftyp("avif")), "image/avif");
  for (const brand of ["M4A ", "M4B ", "M4P ", "crx ", "heic", "mif1"]) {
    assertEquals(sniffed(ftyp(brand)), "application/octet-stream", brand);
  }
});

test("a WebM is labelled video only by its DocType, so Matroska and its audio are not", () => {
  assertEquals(sniffed(ebml("webm")), "video/webm");
  assertEquals(sniffed(ebml("matroska")), "application/octet-stream");
  assertEquals(
    sniffed(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0, 0, 0])),
    "application/octet-stream",
  );
});
