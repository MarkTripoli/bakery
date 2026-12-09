import { type Context } from "hono";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { WorkerBuildLinkInfo } from "./worker-build.ts";
import {
  WORKER_LINK_BIN,
  WORKER_LINK_SOURCE_DIGEST,
} from "../../../../../packages/worker-bootstrap/generated/link-bundle.ts";

const VERSION = `0.0.0-link.${WORKER_LINK_SOURCE_DIGEST.slice(0, 12)}`;

export const WORKER_LINK_PACKAGE_JSON = {
  name: "@bakery/worker",
  version: VERSION,
  description:
    "Links this machine to Bakery with one pasted command (served by the Bakery origin).",
  type: "module",
  bin: { "bakery-worker": "bin/bakery-worker.mjs" },
  engines: { node: ">=22" },
  license: "UNLICENSED",
};

const encoder = new TextEncoder();

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function tarEntry(path: string, mode: number, data: Uint8Array): Uint8Array {
  const header = new Uint8Array(512);
  const put = (offset: number, text: string) =>
    header.set(encoder.encode(text), offset);
  put(0, path);
  put(100, octal(mode, 8));
  put(108, octal(0, 8));
  put(116, octal(0, 8));
  put(124, octal(data.byteLength, 12));
  put(136, octal(0, 12));
  put(148, "        ");
  put(156, "0");
  put(257, "ustar\0");
  put(263, "00");
  let sum = 0;
  for (const byte of header) sum += byte;
  put(148, sum.toString(8).padStart(6, "0") + "\0 ");
  const padded = new Uint8Array(Math.ceil(data.byteLength / 512) * 512);
  padded.set(data);
  const entry = new Uint8Array(512 + padded.byteLength);
  entry.set(header);
  entry.set(padded, 512);
  return entry;
}

function buildTarball(
  build: WorkerBuildLinkInfo | null,
): Uint8Array<ArrayBuffer> {
  const entries = [
    tarEntry(
      "package/package.json",
      0o644,
      encoder.encode(`${JSON.stringify(WORKER_LINK_PACKAGE_JSON, null, 2)}\n`),
    ),
    tarEntry(
      "package/bin/bakery-worker.mjs",
      0o755,
      encoder.encode(WORKER_LINK_BIN),
    ),
    ...(build === null ? [] : [
      tarEntry(
        "package/build.json",
        0o644,
        encoder.encode(`${
          JSON.stringify({
            version: build.version,
            keyId: build.keyId,
            publicKey: build.publicKey,
          })
        }\n`),
      ),
    ]),
  ];
  const size = entries.reduce((total, entry) => total + entry.byteLength, 0);
  const tar = new Uint8Array(size + 1024);
  let at = 0;
  for (const entry of entries) {
    tar.set(entry, at);
    at += entry.byteLength;
  }
  return new Uint8Array(gzipSync(tar, { level: 9 }));
}

type Tarball = { bytes: Uint8Array<ArrayBuffer>; etag: string };

const cached = new Map<string, Tarball>();

function buildKey(build: WorkerBuildLinkInfo | null): string {
  return build === null
    ? ""
    : `${build.version}\n${build.keyId}\n${build.publicKey}`;
}

export function workerLinkTarball(
  build: WorkerBuildLinkInfo | null = null,
): Tarball {
  const key = buildKey(build);
  let tarball = cached.get(key);
  if (!tarball) {
    const bytes = buildTarball(build);
    tarball = {
      bytes,
      etag: `"${createHash("sha256").update(bytes).digest("hex")}"`,
    };
    cached.clear();
    cached.set(key, tarball);
  }
  return tarball;
}

export function workerLinkTarballRoute(
  context: Context,
  build: WorkerBuildLinkInfo | null = null,
): Response {
  const { bytes, etag } = workerLinkTarball(build);
  const headers = {
    "content-type": "application/gzip",
    "cache-control": "public, max-age=300",
    etag,
  };
  if (context.req.header("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(bytes, { status: 200, headers });
}
