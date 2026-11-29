import { assertEquals } from "@std/assert";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { blobKeyLock } from "../../apps/server/src/platform/blob-key-lock.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { collectBlob } from "../../apps/server/src/modules/knowledge/collect-blob.ts";
import { blobObjectKey } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import {
  call,
  CHECKLIST_HTML,
  pageBundle,
  pagesManifest,
} from "../helpers/plugin-pages-fixture.ts";

const page = {
  id: "checklist",
  title: "Release checklist",
  file: "pages/checklist.html",
};

function holdObjectLock(
  fixture: WorkerFixture,
  objectKey: string,
  whileHeld: () => Promise<void>,
): Promise<void> {
  return withPgTransaction(fixture.pgDatabase, async (holder) => {
    await holder.query(
      `select pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [blobKeyLock(fixture.organizationId, objectKey)],
    );
    await whileHeld();
  });
}

async function waitForAdvisoryWaiter(fixture: WorkerFixture): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await fixture.pgDatabase.query(
      `select 1 from pg_locks where locktype = 'advisory' and not granted`,
    );
    if (waiting.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the publish never queued behind the object lock");
}

async function uploadBundle(
  fixture: WorkerFixture,
  bytes: Uint8Array,
): Promise<string> {
  const sha256 = await sha256Bytes(bytes);
  const started = await call(fixture, "/v1/blobs/uploads", {
    method: "POST",
    body: { sha256, sizeBytes: bytes.byteLength, mediaType: "application/zip" },
  });
  assertEquals(started.status, 201, await started.clone().text());
  const session = await started.json();
  const part = await call(fixture, `/v1/blobs/uploads/${session.id}/parts/1`, {
    method: "PUT",
    body: { sha256, content: btoa(String.fromCharCode(...bytes)) },
  });
  assertEquals(part.ok, true, await part.clone().text());
  await part.body?.cancel();
  const completed = await call(
    fixture,
    `/v1/blobs/uploads/${session.id}/complete`,
    { method: "POST", body: {} },
  );
  assertEquals(completed.status, 201, await completed.clone().text());
  await completed.body?.cancel();
  return sha256;
}

Deno.test("the blob collector waits on the object key that publishing and uploads lock", async () => {
  await withWorkerFixture(async (fixture) => {
    const digest = "d".repeat(64);
    const inserted = await fixture.pgDatabase.query<{ id: string }>(
      `insert into bakery.blobs
         (organization_id, sha256, size_bytes, media_type, created_by_id)
       values ($1, $2, 12, 'text/plain', $3)
       returning id`,
      [fixture.organizationId, digest, fixture.principalId],
    );
    const objectKey = blobObjectKey(fixture.organizationId, digest);
    const deleted: string[] = [];
    const store = {
      stat: () => Promise.resolve({ sizeBytes: 12 }),
      delete: (key: string) => {
        deleted.push(key);
        return Promise.resolve(true);
      },
    };
    let collecting: Promise<boolean> | undefined;
    await holdObjectLock(fixture, objectKey, async () => {
      collecting = collectBlob(fixture.pgDatabase, store, {
        organizationId: fixture.organizationId,
        blobId: inserted.rows[0].id,
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      assertEquals(deleted, [], "the collector waits while the key is held");
    });
    assertEquals(await collecting, true, "it collects once the key is free");
    assertEquals(deleted, [objectKey]);
  });
});

Deno.test("publishing refuses when the bundle bytes went while it waited for the lock", async () => {
  const root = await Deno.makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture(async (fixture) => {
      const bytes = await pageBundle({ [page.file]: CHECKLIST_HTML });
      const digest = await uploadBundle(fixture, bytes);
      const objectKey = blobObjectKey(fixture.organizationId, digest);
      const created = await call(fixture, "/v1/plugin-packages", {
        method: "POST",
        body: {
          name: `publish-race-${crypto.randomUUID()}`,
          displayName: "Publish race",
          license: "MIT",
          provenance: { author: "publish-race", method: "generated" },
        },
      });
      assertEquals(created.status, 201, await created.clone().text());
      const packageId = (await created.json()).id;
      let publishing: Promise<Response> | undefined;
      await holdObjectLock(fixture, objectKey, async () => {
        publishing = call(
          fixture,
          `/v1/plugin-packages/${packageId}/versions`,
          {
            method: "POST",
            body: {
              versionName: "1.0.0",
              sdkRange: "^1.0.0",
              manifest: pagesManifest([page]),
              bundleObjectRef: objectKey,
              bundleDigest: digest,
              sourceEvidence: {
                repository: "example/bundle",
                commit: "cafebabe",
              },
              buildEvidence: { checks: ["typecheck"] },
            },
          },
        );
        await waitForAdvisoryWaiter(fixture);
        assertEquals(await store.delete(objectKey), true);
      });
      const response = await publishing!;
      const body = await response.text();
      assertEquals(response.status, 404, body);
      assertEquals(body.includes("plugin_bundle_missing"), true, body);
      const versions = await fixture.pgDatabase.query(
        `select 1 from bakery.plugin_versions
          where organization_id = $1 and plugin_package_id = $2`,
        [fixture.organizationId, packageId],
      );
      assertEquals(versions.rows.length, 0, "no version names missing bytes");
    }, { skillFileStore: store });
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
