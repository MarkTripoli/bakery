/**
 * A video over the probe limit still gets a poster (#1487).
 *
 * These run through a stub launcher, which spawns a process, so they live in the
 * rails lane beside the other probe-runner cases.
 */
import { readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { assert, assertEquals } from "@std/assert";
import { runProbeTick } from "../../apps/server/src/modules/knowledge/probe-runner.ts";
import { posterForLargeBlob } from "../../apps/server/src/modules/knowledge/probe-large-poster.ts";
import { forgetSandboxPreflight } from "../../apps/server/src/modules/knowledge/probe.ts";
import {
  READ_ONLY,
  SEALED,
  writeStub,
} from "../helpers/probe-stub-launcher.ts";

const MP4 = new Uint8Array([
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
  ...new Uint8Array(64),
]);

const POSTER_FRAME = JSON.stringify({
  result: { status: "refused", code: "too-large", limit: 67108864 },
  thumbnail: {
    status: "made",
    mediaType: "image/jpeg",
    width: 2,
    height: 1,
    base64: "/9j/wAALCAABAAIBAREA/9k=",
  },
});

const database = {
  query: () =>
    Promise.resolve({
      rows: [{
        sha256: createHash("sha256").update(MP4).digest("hex"),
        size_bytes: String(MP4.byteLength),
      }],
    }),
};

const store = {
  readRange: (
    _organizationId: string,
    _sha256: string,
    _size: number,
    offset: number,
    length: number,
  ) => Promise.resolve(MP4.slice(offset, offset + length)),
};

const ASKED = { organizationId: "org-1", blobId: "blob-1" };

async function withHost(
  body: (host: { launcherDir: string; spoolDir: string }) => Promise<void>,
) {
  forgetSandboxPreflight();
  const launcherDir = await Deno.makeTempDir();
  const spoolDir = await Deno.makeTempDir();
  try {
    await body({ launcherDir, spoolDir });
  } finally {
    forgetSandboxPreflight();
    await rm(launcherDir, { recursive: true });
    await rm(spoolDir, { recursive: true });
  }
}

Deno.test("a large video is copied to the spool, asked for a poster only, and the copy is removed", () =>
  withHost(async ({ launcherDir, spoolDir }) => {
    const launcher = await writeStub(launcherDir, "poster", {
      selfTest: SEALED,
      filesystem: READ_ONLY,
      probe: `case "$request" in
  *'"posterOnly":true'*) printf '%s' '${POSTER_FRAME}' ;;
  *) exit 3 ;;
esac`,
    });
    const answer = await posterForLargeBlob(
      database as never,
      store,
      ASKED,
      { launcherPath: launcher, spoolDir },
    );
    assertEquals(answer === "host-gone" ? answer : answer.status, "made");
    assertEquals(await readdir(spoolDir), []);
  }));

Deno.test("a host with no sandbox is no answer yet, and leaves nothing behind", () =>
  withHost(async ({ launcherDir, spoolDir }) => {
    const launcher = await writeStub(launcherDir, "poster", {
      selfTest: "exit:226",
      probe: "exit 3",
    });
    assertEquals(
      await posterForLargeBlob(database as never, store, ASKED, {
        launcherPath: launcher,
        spoolDir,
      }),
      "host-gone",
    );
    assertEquals(await readdir(spoolDir), []);
  }));

const LARGE = 70 * 1024 * 1024;

type Statement = { readonly text: string; readonly values: readonly unknown[] };

function queueOfOne() {
  const statements: Statement[] = [];
  const query = (text: string, values: unknown[] = []) => {
    statements.push({ text, values });
    if (text.includes("from bakery.probe_requests")) {
      return Promise.resolve({
        rows: [{
          id: "request-1",
          organization_id: "org-1",
          blob_id: "blob-1",
          entry_id: null,
          revision: null,
          artifact_version_id: null,
          attempts: 0,
        }],
      });
    }
    return Promise.resolve({ rows: [] });
  };
  return {
    statements,
    query,
    connect: () => Promise.resolve({ query, release: () => {} }),
  };
}

Deno.test("a video over the probe limit stores the size refusal with its poster beside it", () =>
  withHost(async ({ launcherDir, spoolDir }) => {
    const launcher = await writeStub(launcherDir, "never", {
      probe: "exit 3",
    });
    const queue = queueOfOne();
    const asked: [string, string][] = [];
    const result = await runProbeTick(
      queue as never,
      {
        readBlobBytes: () =>
          Promise.resolve({ bytes: new Uint8Array(), sizeBytes: LARGE }),
        readInlineBytes: () => Promise.resolve(null),
        readArtifactVersionBytes: () => Promise.resolve(null),
        readLargePoster: (organizationId, blobId) => {
          asked.push([organizationId, blobId]);
          return Promise.resolve({
            status: "made",
            mediaType: "image/jpeg",
            width: 2,
            height: 1,
            base64: "/9j/wAALCAABAAIBAREA/9k=",
          });
        },
        probeOptions: { launcherPath: launcher, spoolDir },
      },
      { limit: 1 },
    );
    assertEquals(result.answered, 1);
    assertEquals(asked, [["org-1", "blob-1"]]);
    const stored = queue.statements.find((statement) =>
      statement.text.includes("insert into bakery.blob_probes")
    );
    assert(stored !== undefined);
    assert(stored.values.includes("refused"));
    assert(stored.values.includes("too-large"));
    assert(stored.values.includes("ready"));
  }));
