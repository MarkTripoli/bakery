import { Buffer } from "node:buffer";
import {
  ARTIFACT_THUMBNAIL_EDGE_PIXELS,
  ARTIFACT_THUMBNAIL_MAX_BYTES,
  type ArtifactThumbnail,
} from "@bakery/contracts/artifact-probe";
import { describeImage } from "./probe-image.ts";
import {
  runTool,
  THUMBNAIL_TIMEOUT_MS,
  type ToolRunner,
} from "./probe-thumbnail.ts";

export const POSTER_TOOL_PATH = "/usr/bin/ffmpeg";

export const ARTIFACT_VIDEO_POSTER_MAX_BYTES = 1024 * 1024 * 1024;

export const POSTER_FRAME_SECOND = 1;

const POSTER_TOOL_ENV = { LC_ALL: "C" };

const UNSAFE_PATH = /[\n\r\0]/;

const INPUT_FORMATS: ReadonlyMap<string, string> = new Map([
  ["video/mp4", "mov"],
  ["video/quicktime", "mov"],
  ["video/webm", "matroska"],
]);

export type PosterSource = Readonly<{
  path: string;
  mediaType: string;
  durationMs?: number;
}>;

export function isPosterMediaType(mediaType: string): boolean {
  return INPUT_FORMATS.has(mediaType);
}

export function posterSecond(durationMs: number | undefined): number {
  if (durationMs === undefined) return POSTER_FRAME_SECOND;
  return Math.min(POSTER_FRAME_SECOND, durationMs / 2000);
}

export function posterArguments(
  path: string,
  format: string,
  second: number,
): readonly string[] {
  const edge = String(ARTIFACT_THUMBNAIL_EDGE_PIXELS);
  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-protocol_whitelist",
    "file",
    "-threads",
    "1",
    "-f",
    format,
    "-ss",
    String(second),
    "-i",
    `file:${path}`,
    "-frames:v",
    "1",
    "-an",
    "-sn",
    "-dn",
    "-vf",
    `scale=${edge}:${edge}:force_original_aspect_ratio=decrease`,
    "-c:v",
    "mjpeg",
    "-q:v",
    "6",
    "-f",
    "image2pipe",
    "pipe:1",
  ];
}

export function runPosterTool(
  args: readonly string[],
  outputLimit: number,
  timeoutMs: number,
) {
  return runTool(
    POSTER_TOOL_PATH,
    POSTER_TOOL_ENV,
    args,
    outputLimit,
    timeoutMs,
  );
}

export async function makePoster(
  source: PosterSource,
  run: ToolRunner = runPosterTool,
): Promise<ArtifactThumbnail> {
  const format = INPUT_FORMATS.get(source.mediaType);
  if (format === undefined) {
    return { status: "none", reason: "unsupported-format" };
  }
  if (!source.path.startsWith("/") || UNSAFE_PATH.test(source.path)) {
    return { status: "none", reason: "unavailable" };
  }
  const wanted = posterSecond(source.durationMs);
  let ran = await run(
    posterArguments(source.path, format, wanted),
    ARTIFACT_THUMBNAIL_MAX_BYTES,
    THUMBNAIL_TIMEOUT_MS,
  );
  if (ran.code === 0 && ran.output.byteLength === 0 && wanted > 0) {
    ran = await run(
      posterArguments(source.path, format, 0),
      ARTIFACT_THUMBNAIL_MAX_BYTES,
      THUMBNAIL_TIMEOUT_MS,
    );
  }
  if (ran.overflow) return { status: "none", reason: "output-too-large" };
  if (ran.code !== 0 || ran.output.byteLength === 0) {
    return { status: "none", reason: "unavailable" };
  }
  const described = describeImage(ran.output, "image/jpeg");
  if (
    described?.width === undefined || described.height === undefined ||
    described.width > ARTIFACT_THUMBNAIL_EDGE_PIXELS ||
    described.height > ARTIFACT_THUMBNAIL_EDGE_PIXELS
  ) {
    return { status: "none", reason: "unavailable" };
  }
  return {
    status: "made",
    mediaType: "image/jpeg",
    width: described.width,
    height: described.height,
    base64: Buffer.from(ran.output).toString("base64"),
  };
}
