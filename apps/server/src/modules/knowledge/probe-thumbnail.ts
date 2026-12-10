import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import {
  ARTIFACT_THUMBNAIL_EDGE_PIXELS,
  ARTIFACT_THUMBNAIL_MAX_BYTES,
  ARTIFACT_THUMBNAIL_MAX_SOURCE_PIXELS,
  ARTIFACT_THUMBNAIL_MAX_SOURCE_SIDE,
  type ArtifactThumbnail,
} from "@bakery/contracts/artifact-probe";
import { describeImage } from "./probe-image.ts";

export const THUMBNAIL_TOOL_PATH = "/usr/bin/vips";

export const THUMBNAIL_TIMEOUT_MS = 6_000;

const THUMBNAIL_TOOL_ENV = {
  VIPS_BLOCK_UNTRUSTED: "1",
  VIPS_WARNING: "0",
  LC_ALL: "C",
};

const DECODED_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const UNSAFE_PATH = /[\[\]\n\r\0]/;

export type ThumbnailSource = Readonly<{
  path: string;
  mediaType: string;
  width?: number;
  height?: number;
}>;

export type ToolRun = Readonly<{
  code: number | null;
  output: Uint8Array;
  overflow: boolean;
}>;

export type ToolRunner = (
  args: readonly string[],
  outputLimit: number,
  timeoutMs: number,
) => Promise<ToolRun>;

export function thumbnailArguments(path: string): readonly string[] {
  const edge = String(ARTIFACT_THUMBNAIL_EDGE_PIXELS);
  return [
    "thumbnail",
    path,
    ".jpg[Q=80,strip]",
    edge,
    "--height",
    edge,
    "--size",
    "down",
  ];
}

export function runThumbnailTool(
  args: readonly string[],
  outputLimit: number,
  timeoutMs: number,
): Promise<ToolRun> {
  return runTool(
    THUMBNAIL_TOOL_PATH,
    THUMBNAIL_TOOL_ENV,
    args,
    outputLimit,
    timeoutMs,
  );
}

export function runTool(
  toolPath: string,
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  outputLimit: number,
  timeoutMs: number,
): Promise<ToolRun> {
  return new Promise((resolve) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let overflow = false;
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output: Buffer.concat(chunks), overflow });
    };
    let child;
    try {
      child = spawn(toolPath, [...args], {
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...env },
      });
    } catch {
      resolve({ code: null, output: new Uint8Array(), overflow: false });
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Uint8Array) => {
      size += chunk.byteLength;
      if (size > outputLimit) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

export async function makeThumbnail(
  source: ThumbnailSource,
  run: ToolRunner = runThumbnailTool,
): Promise<ArtifactThumbnail> {
  if (!source.mediaType.startsWith("image/")) {
    return { status: "none", reason: "not-an-image" };
  }
  if (!DECODED_MEDIA_TYPES.has(source.mediaType)) {
    return { status: "none", reason: "unsupported-format" };
  }
  const { width, height } = source;
  if (width === undefined || height === undefined) {
    return { status: "none", reason: "unsupported-format" };
  }
  if (
    width * height > ARTIFACT_THUMBNAIL_MAX_SOURCE_PIXELS ||
    Math.max(width, height) > ARTIFACT_THUMBNAIL_MAX_SOURCE_SIDE
  ) {
    return { status: "none", reason: "too-many-pixels" };
  }
  if (UNSAFE_PATH.test(source.path)) {
    return { status: "none", reason: "unavailable" };
  }
  const ran = await run(
    thumbnailArguments(source.path),
    ARTIFACT_THUMBNAIL_MAX_BYTES,
    THUMBNAIL_TIMEOUT_MS,
  );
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
