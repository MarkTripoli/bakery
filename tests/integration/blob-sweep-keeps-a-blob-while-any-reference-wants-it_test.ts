import { rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { sweepCollectableBlobs } from "../../apps/server/src/modules/knowledge/collect-blob.ts";
import { writeBlobProbe } from "../../apps/server/src/modules/knowledge/blob-probes.ts";
import { blobReferenceKinds } from "../../apps/server/src/modules/knowledge/blob-references.ts";
import { sweepCollectablePluginBundles } from "../../apps/server/src/modules/catalog/retention/sweep-bundles.ts";
import { blobObjectKey } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import { readTestDatabaseConfig } from "../../packages/config/src/env.ts";
import {
  closeDatabase,
  type Database,
  openDatabase,
} from "../../packages/persistence/src/postgres.ts";
import {
  assertReferencedInventory,
  collectSkillInventory,
} from "../../scripts/storage/skill-object-migration.ts";
import {
  call,
  CHECKLIST_HTML,
  install,
  pageBundle,
  pagesManifest,
} from "../helpers/plugin-pages-fixture.ts";

type Uploaded = Readonly<{ blobId: string; digest: string; sessionId: string }>;

type Scene = Readonly<{
  fixture: WorkerFixture;
  store: SkillFileStore;
  database: Database;
}>;

type Reference = Readonly<{
  kinds: readonly string[];
  name: string;
  holds: boolean;
  bytes?: (scene: Scene) => Promise<Uint8Array>;
  hold: (scene: Scene, uploaded: Uploaded) => Promise<() => Promise<void>>;
  afterRelease?: (scene: Scene, uploaded: Uploaded) => Promise<void>;
}>;

const page = {
  id: "checklist",
  title: "Release checklist",
  file: "pages/checklist.html",
};

async function upload(scene: Scene, bytes: Uint8Array): Promise<Uploaded> {
  const { fixture } = scene;
  const digest = await sha256Bytes(bytes);
  const started = await call(fixture, "/v1/blobs/uploads", {
    method: "POST",
    body: {
      sha256: digest,
      sizeBytes: bytes.byteLength,
      mediaType: "application/octet-stream",
    },
  });
  assertEquals(started.status, 201, await started.clone().text());
  const sessionId = (await started.json()).id;
  const part = await call(fixture, `/v1/blobs/uploads/${sessionId}/parts/1`, {
    method: "PUT",
    body: { sha256: digest, content: btoa(String.fromCharCode(...bytes)) },
  });
  assertEquals(part.ok, true, await part.clone().text());
  await part.body?.cancel();
  const completed = await call(
    fixture,
    `/v1/blobs/uploads/${sessionId}/complete`,
    { method: "POST", body: {} },
  );
  assertEquals(completed.status, 201, await completed.clone().text());
  await completed.body?.cancel();
  const blob = await fixture.pgDatabase.query<{ id: string }>(
    "select id from bakery.blobs where organization_id = $1 and sha256 = $2",
    [fixture.organizationId, digest],
  );
  return { blobId: blob.rows[0].id, digest, sessionId };
}

async function expireSession(scene: Scene, sessionId: string) {
  await scene.fixture.pgDatabase.query(
    `update bakery.blob_upload_sessions
        set expires_at = now() - interval '1 day'
      where organization_id = $1 and id = $2`,
    [scene.fixture.organizationId, sessionId],
  );
}

async function seedArtifactVersion(scene: Scene, uploaded: Uploaded) {
  const { fixture } = scene;
  const organizationId = fixture.organizationId;
  const applicationId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, $1::text, 'Blob sweep')`,
    [applicationId, organizationId],
  );
  const conversation = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.conversations
       (organization_id, application_id, title, created_by)
     values ($1, $2, 'blob sweep', $3) returning id`,
    [organizationId, applicationId, fixture.principalId],
  );
  const task = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.tasks
       (organization_id, application_id, conversation_id, title, task_type,
        status, created_by)
     values ($1, $2, $3, 'blob sweep', 'feature', 'completed', $4)
     returning id`,
    [
      organizationId,
      applicationId,
      conversation.rows[0].id,
      fixture.principalId,
    ],
  );
  const artifact = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
     values ($1, $2, 'plan', 'Blob sweep') returning id`,
    [organizationId, task.rows[0].id],
  );
  const size = await fixture.pgDatabase.query<{ size_bytes: string }>(
    "select size_bytes::text from bakery.blobs where organization_id = $1 and id = $2",
    [organizationId, uploaded.blobId],
  );
  const version = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions
       (organization_id, artifact_id, task_id, revision, author_id, metadata,
        blob_id, sha256, size_bytes, media_type, retention_class)
     values ($1, $2, $3, 1, $4, '{}'::jsonb, $5, $6, $7, 'text/plain',
             'transient')
     returning id`,
    [
      organizationId,
      artifact.rows[0].id,
      task.rows[0].id,
      fixture.principalId,
      uploaded.blobId,
      uploaded.digest,
      Number(size.rows[0].size_bytes),
    ],
  );
  return version.rows[0].id;
}

async function publishBundle(scene: Scene, digest: string) {
  const { fixture } = scene;
  const created = await call(fixture, "/v1/plugin-packages", {
    method: "POST",
    body: {
      name: `blob-sweep-${crypto.randomUUID()}`,
      displayName: "Blob sweep",
      license: "MIT",
      provenance: { author: "blob-sweep", method: "generated" },
    },
  });
  assertEquals(created.status, 201, await created.clone().text());
  const packageId = (await created.json()).id;
  const version = await call(
    fixture,
    `/v1/plugin-packages/${packageId}/versions`,
    {
      method: "POST",
      body: {
        versionName: "1.0.0",
        sdkRange: "^1.0.0",
        manifest: pagesManifest([page]),
        bundleObjectRef: blobObjectKey(fixture.organizationId, digest),
        bundleDigest: digest,
        sourceEvidence: { repository: "example/bundle", commit: "cafebabe" },
        buildEvidence: { checks: ["typecheck"] },
      },
    },
  );
  assertEquals(version.status, 201, await version.clone().text());
  return { packageId, versionId: (await version.json()).id as string };
}

async function bundlePurged(scene: Scene, versionId: string) {
  const row = await scene.fixture.pgDatabase.query<{ purged: boolean }>(
    `select bundle_purged_at is not null as purged
       from bakery.plugin_versions where id = $1`,
    [versionId],
  );
  return row.rows[0].purged;
}

async function assertInventoryComplete(scene: Scene) {
  await assertReferencedInventory(
    scene.database,
    await collectSkillInventory(scene.store),
  );
}

const pluginBundle = (
  name: string,
  release: (
    scene: Scene,
    published: { packageId: string },
    installId: string,
  ) => Promise<void>,
): Reference => {
  let versionId = "";
  return {
    kinds: ["plugin-version-bundle"],
    name,
    holds: true,
    bytes: () => pageBundle({ [page.file]: CHECKLIST_HTML }),
    async hold(scene, uploaded) {
      const published = await publishBundle(scene, uploaded.digest);
      versionId = published.versionId;
      const installId = await install(scene.fixture, published);
      await expireSession(scene, uploaded.sessionId);
      const bundles = await sweepCollectablePluginBundles(
        scene.fixture.pgDatabase,
        scene.store,
      );
      assertEquals(bundles.collected, 0);
      assertEquals(await bundlePurged(scene, versionId), false);
      await assertInventoryComplete(scene);
      return () => release(scene, published, installId);
    },
    async afterRelease(scene) {
      await assertInventoryComplete(scene);
      const bundles = await sweepCollectablePluginBundles(
        scene.fixture.pgDatabase,
        scene.store,
      );
      assertEquals(bundles.collected, 1);
      assertEquals(await bundlePurged(scene, versionId), true);
      await assertInventoryComplete(scene);
    },
  };
};

const references: readonly Reference[] = [
  {
    kinds: ["artifact-version"],
    name: "an unpurged artifact version, then the same version purged",
    holds: true,
    async hold(scene, uploaded) {
      const versionId = await seedArtifactVersion(scene, uploaded);
      await expireSession(scene, uploaded.sessionId);
      return async () => {
        await scene.fixture.pgDatabase.query(
          `update bakery.artifact_versions
              set content = null, blob_id = null, purged_at = now()
            where organization_id = $1 and id = $2`,
          [scene.fixture.organizationId, versionId],
        );
      };
    },
  },
  {
    kinds: ["upload-session-completed"],
    name: "a completed upload session before it expires, then expired",
    holds: true,
    hold: (scene, uploaded) =>
      Promise.resolve(() => expireSession(scene, uploaded.sessionId)),
  },
  {
    kinds: ["upload-session-pending"],
    name: "a pending upload session before it expires, then expired",
    holds: true,
    async hold(scene, uploaded) {
      await expireSession(scene, uploaded.sessionId);
      const pending = await scene.fixture.pgDatabase.query<{ id: string }>(
        `insert into bakery.blob_upload_sessions
           (organization_id, created_by_id, sha256, size_bytes, media_type,
            state, expires_at)
         select organization_id, $2, sha256, size_bytes, media_type,
                'pending', now() + interval '1 hour'
           from bakery.blobs where organization_id = $1 and id = $3
         returning id`,
        [
          scene.fixture.organizationId,
          scene.fixture.principalId,
          uploaded.blobId,
        ],
      );
      return () => expireSession(scene, pending.rows[0].id);
    },
  },
  {
    kinds: ["upload-session-pending"],
    name: "a pending upload session, then abandoned",
    holds: true,
    async hold(scene, uploaded) {
      await expireSession(scene, uploaded.sessionId);
      const pending = await scene.fixture.pgDatabase.query<{ id: string }>(
        `insert into bakery.blob_upload_sessions
           (organization_id, created_by_id, sha256, size_bytes, media_type,
            state, expires_at)
         select organization_id, $2, sha256, size_bytes, media_type,
                'pending', now() + interval '1 hour'
           from bakery.blobs where organization_id = $1 and id = $3
         returning id`,
        [
          scene.fixture.organizationId,
          scene.fixture.principalId,
          uploaded.blobId,
        ],
      );
      return async () => {
        await scene.fixture.pgDatabase.query(
          "update bakery.blob_upload_sessions set state = 'abandoned' where id = $1",
          [pending.rows[0].id],
        );
      };
    },
  },
  {
    kinds: ["storage-file-version"],
    name: "a storage file version stored as the blob, then written inline",
    holds: true,
    async hold(scene, uploaded) {
      const { fixture } = scene;
      const put = await call(fixture, "/v1/storage/files", {
        method: "PUT",
        body: {
          path: `/shared/${crypto.randomUUID()}.txt`,
          content: btoa("inline"),
          mediaType: "text/plain",
        },
      });
      assertEquals(put.status, 200, await put.clone().text());
      const entryId = (await put.json()).id;
      const inline = await fixture.pgDatabase.query<{ content: Uint8Array }>(
        "select content from bakery.storage_file_versions where organization_id = $1 and entry_id = $2",
        [fixture.organizationId, entryId],
      );
      await fixture.pgDatabase.query(
        "update bakery.storage_file_versions set blob_id = $3, content = null where organization_id = $1 and entry_id = $2",
        [fixture.organizationId, entryId, uploaded.blobId],
      );
      await expireSession(scene, uploaded.sessionId);
      return async () => {
        await fixture.pgDatabase.query(
          "update bakery.storage_file_versions set blob_id = null, content = $3 where organization_id = $1 and entry_id = $2",
          [fixture.organizationId, entryId, inline.rows[0].content],
        );
      };
    },
  },
  {
    kinds: ["blob-probe"],
    name: "a probe row describing the blob",
    holds: false,
    async hold(scene, uploaded) {
      await writeBlobProbe(
        scene.fixture.pgDatabase,
        {
          organizationId: scene.fixture.organizationId,
          blobId: uploaded.blobId,
          result: {
            status: "described",
            kind: "text",
            mediaType: "text/plain",
            byteLength: 8,
            lineCount: 1,
            utf8: true,
          },
        } as Parameters<typeof writeBlobProbe>[1],
      );
      await expireSession(scene, uploaded.sessionId);
      return () => Promise.resolve();
    },
  },
  {
    kinds: ["probe-request"],
    name: "a queued probe request for the blob",
    holds: false,
    async hold(scene, uploaded) {
      await scene.fixture.pgDatabase.query(
        "insert into bakery.probe_requests (organization_id, blob_id) values ($1, $2) on conflict do nothing",
        [scene.fixture.organizationId, uploaded.blobId],
      );
      await expireSession(scene, uploaded.sessionId);
      return () => Promise.resolve();
    },
  },
  pluginBundle(
    "a published plugin bundle nobody installed, then withdrawn",
    async (scene, published, installId) => {
      const organizationId = scene.fixture.organizationId;
      await scene.fixture.pgDatabase.query(
        "update bakery.plugin_installs set status = 'uninstalled' where organization_id = $1 and id = $2",
        [organizationId, installId],
      );
      const kept = await sweepCollectableBlobs(
        scene.fixture.pgDatabase,
        scene.store,
      );
      assertEquals(kept.collected, 0);
      await scene.fixture.pgDatabase.query(
        "update bakery.plugin_packages set listing_status = 'withdrawn' where organization_id = $1 and id = $2",
        [organizationId, published.packageId],
      );
    },
  ),
  pluginBundle(
    "a published, installed plugin bundle, then withdrawn and uninstalled",
    async (scene, published, installId) => {
      const organizationId = scene.fixture.organizationId;
      await scene.fixture.pgDatabase.query(
        "update bakery.plugin_installs set status = 'uninstalled' where organization_id = $1 and id = $2",
        [organizationId, installId],
      );
      await scene.fixture.pgDatabase.query(
        "update bakery.plugin_packages set listing_status = 'withdrawn' where organization_id = $1 and id = $2",
        [organizationId, published.packageId],
      );
    },
  ),
];

async function blobGone(scene: Scene, uploaded: Uploaded) {
  const rows = await scene.fixture.pgDatabase.query(
    "select 1 from bakery.blobs where organization_id = $1 and id = $2",
    [scene.fixture.organizationId, uploaded.blobId],
  );
  return rows.rows.length === 0;
}

async function objectPresent(scene: Scene, uploaded: Uploaded) {
  return await scene.store.stat(
    blobObjectKey(scene.fixture.organizationId, uploaded.digest),
  ) !== null;
}

test("every registered blob reference kind has a sweep case", () => {
  const covered = new Set(references.flatMap((reference) => reference.kinds));
  for (const kind of blobReferenceKinds) {
    assert(covered.has(kind.kind), `no sweep case for ${kind.kind}`);
  }
});

for (const reference of references) {
  test(`the blob sweep and ${reference.name}`, async () => {
    const root = await makeTempDir();
    const store = new SkillFileStore(root);
    await store.initialize();
    const database = openDatabase(readTestDatabaseConfig().databaseUrl);
    try {
      await withWorkerFixture(async (fixture) => {
        const scene = { fixture, store, database };
        const bytes = reference.bytes
          ? await reference.bytes(scene)
          : new TextEncoder().encode(`blob sweep ${crypto.randomUUID()}`);
        const uploaded = await upload(scene, bytes);
        const release = await reference.hold(scene, uploaded);

        if (reference.holds) {
          await sweepCollectableBlobs(fixture.pgDatabase, store);
          assertEquals(await blobGone(scene, uploaded), false);
          assertEquals(await objectPresent(scene, uploaded), true);
          await release();
        }

        const swept = await sweepCollectableBlobs(fixture.pgDatabase, store);
        assertEquals(swept.collected, 1);
        assertEquals(await blobGone(scene, uploaded), true);
        assertNotEquals(await objectPresent(scene, uploaded), true);
        await reference.afterRelease?.(scene, uploaded);
      }, { skillFileStore: store });
    } finally {
      await closeDatabase(database);
      await rm(root, { recursive: true });
    }
  });
}
