import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { posterForLargeBlob } from "../../apps/server/src/modules/knowledge/probe-large-poster.ts";
import { ARTIFACT_VIDEO_POSTER_MAX_BYTES } from "../../apps/server/src/modules/knowledge/probe-poster.ts";
import {
  SPOOL_CHUNK_BYTES,
  SpoolUnavailableError,
  spoolBlobStream,
} from "../../apps/server/src/modules/knowledge/spool.ts";
import { readBlobProbeSubjectBytes } from "../../apps/server/src/modules/knowledge/probe-runner.ts";
import { ARTIFACT_PROBE_MAX_BYTES } from "@bakery/contracts/artifact-probe";

const MP4_HEAD = Uint8Array.from([
  0,
  0,
  0,
  24,
  0x66,
  0x74,
  0x79,
  0x70,
  0x69,
  0x73,
  0x6f,
  0x6d,
  0,
  0,
  2,
  0,
  0x69,
  0x73,
  0x6f,
  0x6d,
  0x6d,
  0x70,
  0x34,
  0x32,
]);
const ZIP_HEAD = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

const digestOf = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function blobDatabase(bytes: Uint8Array, sizeBytes = bytes.byteLength) {
  return {
    query: () =>
      Promise.resolve({
        rows: [{ sha256: digestOf(bytes), size_bytes: String(sizeBytes) }],
      }),
  };
}

function storeOf(bytes: Uint8Array) {
  const ranges: [number, number][] = [];
  return {
    ranges,
    readRange: (
      _organizationId: string,
      _sha256: string,
      _size: number,
      offset: number,
      length: number,
    ) => {
      ranges.push([offset, length]);
      return Promise.resolve(bytes.slice(offset, offset + length));
    },
  };
}

async function withSpool(body: (spoolDir: string) => Promise<void>) {
  const spoolDir = await mkdtemp(`${tmpdir()}/poster-spool-`);
  try {
    await body(spoolDir);
  } finally {
    await rm(spoolDir, { recursive: true });
  }
}

const LAUNCHER_NEVER_RUN = "/nonexistent/launcher";

const ASKED = { organizationId: "org-1", blobId: "blob-1" };

const MP4 = new Uint8Array([...MP4_HEAD, ...new Uint8Array(64)]);

test("a large file that is not a video is never copied", async () => {
  await withSpool(async (spoolDir) => {
    const zip = new Uint8Array([...ZIP_HEAD, ...new Uint8Array(64)]);
    const launcher = LAUNCHER_NEVER_RUN;
    const store = storeOf(zip);
    const answer = await posterForLargeBlob(
      blobDatabase(zip) as never,
      store,
      ASKED,
      { launcherPath: launcher, spoolDir },
    );
    assertEquals(answer, { status: "none", reason: "not-an-image" });
    assertEquals(store.ranges.length, 1);
    assertEquals(await readdir(spoolDir), []);
  });
});

test("a video over the poster limit is not read at all", async () => {
  await withSpool(async (spoolDir) => {
    const launcher = LAUNCHER_NEVER_RUN;
    const store = storeOf(MP4);
    const answer = await posterForLargeBlob(
      blobDatabase(MP4, ARTIFACT_VIDEO_POSTER_MAX_BYTES + 1) as never,
      store,
      ASKED,
      { launcherPath: launcher, spoolDir },
    );
    assertEquals(answer, { status: "none", reason: "unavailable" });
    assertEquals(store.ranges, []);
  });
});

test("a host with nowhere to spool is no answer yet, and nothing is read", async () => {
  const store = storeOf(MP4);
  assertEquals(
    await posterForLargeBlob(blobDatabase(MP4) as never, store, ASKED, {}),
    "host-gone",
  );
  assertEquals(store.ranges, []);
});

test("a store that answers with other bytes leaves no copy and is an error, not a poster", async () => {
  await withSpool(async (spoolDir) => {
    const launcher = LAUNCHER_NEVER_RUN;
    const other = new Uint8Array(MP4.byteLength).fill(7);
    other.set(MP4_HEAD);
    const error = await assertRejects(
      () =>
        posterForLargeBlob(
          blobDatabase(MP4) as never,
          storeOf(other),
          ASKED,
          { launcherPath: launcher, spoolDir },
        ),
      SpoolUnavailableError,
    );
    assertEquals(error.reason, "mismatch");
    assertEquals(await readdir(spoolDir), []);
  });
});

test("a blob is spooled in chunks and nothing is written for a size over the limit", async () => {
  const spoolDir = await mkdtemp(`${tmpdir()}/poster-spool-`);
  try {
    const bytes = new Uint8Array(SPOOL_CHUNK_BYTES + 1024).fill(3);
    const store = storeOf(bytes);
    const spooled = await spoolBlobStream({
      dir: spoolDir,
      sizeBytes: bytes.byteLength,
      maxBytes: bytes.byteLength,
      sha256: digestOf(bytes),
      readChunk: (offset, length) =>
        store.readRange("o", "s", bytes.byteLength, offset, length),
    });
    assertEquals(store.ranges, [[0, SPOOL_CHUNK_BYTES], [
      SPOOL_CHUNK_BYTES,
      1024,
    ]]);
    assertEquals((await readdir(spoolDir)).length, 1);
    await spooled.release();
    assertEquals(await readdir(spoolDir), []);
    await assertRejects(
      () =>
        spoolBlobStream({
          dir: spoolDir,
          sizeBytes: bytes.byteLength,
          maxBytes: bytes.byteLength - 1,
          sha256: digestOf(bytes),
          readChunk: () => Promise.reject(new Error("must not read")),
        }),
      SpoolUnavailableError,
    );
    assertEquals(await readdir(spoolDir), []);
  } finally {
    await rm(spoolDir, { recursive: true });
  }
});

test("a blob over the probe limit is not read into memory by the runner", async () => {
  const answer = await readBlobProbeSubjectBytes(
    blobDatabase(new Uint8Array(), ARTIFACT_PROBE_MAX_BYTES + 1) as never,
    { read: () => Promise.reject(new Error("must not read")) },
    "org-1",
    "blob-1",
  );
  assertEquals(answer, {
    bytes: new Uint8Array(),
    sizeBytes: ARTIFACT_PROBE_MAX_BYTES + 1,
  });
});

test("a full disk while copying is a host condition, and the copy is released", async () => {
  const spoolDir = await mkdtemp(`${tmpdir()}/poster-spool-`);
  try {
    const bytes = new Uint8Array(1024).fill(5);
    let closed = false;
    const error = await assertRejects(
      () =>
        spoolBlobStream({
          dir: spoolDir,
          sizeBytes: bytes.byteLength,
          maxBytes: bytes.byteLength,
          sha256: digestOf(bytes),
          readChunk: () => Promise.resolve(bytes),
          openFile: (() =>
            Promise.resolve({
              write: () =>
                Promise.reject(
                  Object.assign(new Error("full"), { code: "ENOSPC" }),
                ),
              close: () => {
                closed = true;
                return Promise.resolve();
              },
            })) as never,
        }),
      SpoolUnavailableError,
    );
    assertEquals(error.reason, "no-space");
    assertEquals(closed, true);
    assertEquals(await readdir(spoolDir), []);
  } finally {
    await rm(spoolDir, { recursive: true });
  }
});

test("a store too slow to copy within the deadline is no answer yet, and leaves nothing behind", async () => {
  await withSpool(async (spoolDir) => {
    const slow = {
      readRange: (
        _organizationId: string,
        _sha256: string,
        _size: number,
        offset: number,
        length: number,
      ) =>
        offset === 0 && length <= 64 * 1024
          ? Promise.resolve(MP4.slice(offset, offset + length))
          : new Promise<Uint8Array>(() => {}),
    };
    assertEquals(
      await posterForLargeBlob(
        blobDatabase(MP4) as never,
        slow,
        ASKED,
        { launcherPath: LAUNCHER_NEVER_RUN, spoolDir },
        20,
      ),
      "host-gone",
    );
    assertEquals(await readdir(spoolDir), []);
  });
});
