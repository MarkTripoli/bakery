import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";
import { rm } from "node:fs/promises";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { commitArtifactVersion } from "../../apps/server/src/modules/knowledge/persistence.ts";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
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

test("the blob collector waits on the object key that publishing and uploads lock", async () => {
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

test("publishing refuses when the bundle bytes went while it waited for the lock", async () => {
  const root = await makeTempDir();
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
    await rm(root, { recursive: true });
  }
});

async function seedArtifact(fixture: WorkerFixture) {
  const applicationId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, $1::text, 'Artifact race')`,
    [applicationId, fixture.organizationId],
  );
  const conversation = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.conversations
       (organization_id, application_id, title, created_by)
     values ($1, $2, 'artifact race', $3) returning id`,
    [fixture.organizationId, applicationId, fixture.principalId],
  );
  const task = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.tasks
       (organization_id, application_id, conversation_id, title, task_type,
        status, created_by)
     values ($1, $2, $3, 'artifact race', 'feature', 'completed', $4)
     returning id`,
    [
      fixture.organizationId,
      applicationId,
      conversation.rows[0].id,
      fixture.principalId,
    ],
  );
  const taskId = task.rows[0].id;
  const artifact = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifacts
       (organization_id, task_id, artifact_type, name)
     values ($1, $2, 'plan', 'Artifact race') returning id`,
    [fixture.organizationId, taskId],
  );
  const artifactId = artifact.rows[0].id;
  const first = new TextEncoder().encode("first version");
  const version = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions
       (organization_id, artifact_id, task_id, revision, author_id, metadata,
        content, sha256, size_bytes, media_type, retention_class)
     values ($1, $2, $3, 1, $4, '{}'::jsonb, $5, $6, $7, 'text/plain',
             'transient')
     returning id`,
    [
      fixture.organizationId,
      artifactId,
      taskId,
      fixture.principalId,
      first,
      await sha256Bytes(first),
      first.byteLength,
    ],
  );
  await fixture.pgDatabase.query(
    `update bakery.artifacts
        set current_version_id = $1, revision = 2
      where organization_id = $2 and id = $3`,
    [version.rows[0].id, fixture.organizationId, artifactId],
  );
  return { taskId, artifactId, versionId: version.rows[0].id };
}

test("publishing an artifact version refuses when its bytes went while it waited for the lock", async () => {
  const root = await makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture(async (fixture) => {
      const seeded = await seedArtifact(fixture);
      const content = new TextEncoder().encode("bytes the sweep takes");
      const digest = await sha256Bytes(content);
      const objectKey = blobObjectKey(fixture.organizationId, digest);
      const parent = await fixture.pgDatabase.query<{
        revision: number;
        version: number;
      }>(
        `select revision, version from bakery.artifacts
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, seeded.artifactId],
      );
      let publishing: Promise<unknown> | undefined;
      await holdObjectLock(fixture, objectKey, async () => {
        publishing = withPgTransaction(
          fixture.pgDatabase,
          (transaction) =>
            commitArtifactVersion(transaction, {
              blobStore: new ScopedOrganizationBlobStore(store),
              scope: {
                organizationId: fixture.organizationId,
                taskId: seeded.taskId,
                applicationId: crypto.randomUUID(),
                repositoryId: null,
                conversationId: null,
              },
              parent: {
                id: seeded.artifactId,
                revision: parent.rows[0].revision,
                version: parent.rows[0].version,
                currentVersionId: seeded.versionId,
              },
              version: {
                parentVersionId: `"${seeded.versionId}"`,
                runStepId: null,
                authorId: fixture.principalId,
                subjectHeadSha: null,
                subjectBaseSha: null,
                stepKey: null,
                metadata: {},
                content,
                sha256: digest,
                mediaType: "text/plain",
              },
              promotion: { kind: "human" },
            }),
        );
        publishing.catch(() => {});
        await waitForAdvisoryWaiter(fixture);
        assertEquals(await store.delete(objectKey), true);
      });
      const refused = await assertRejects(() => publishing!, StandardError);
      assertEquals(refused.code, "PRECONDITION_FAILED");
      const blobs = await fixture.pgDatabase.query(
        `select 1 from bakery.blobs where organization_id = $1 and sha256 = $2`,
        [fixture.organizationId, digest],
      );
      assertEquals(blobs.rows.length, 0, "no blob row names missing bytes");
      const versions = await fixture.pgDatabase.query(
        `select 1 from bakery.artifact_versions
          where organization_id = $1 and artifact_id = $2`,
        [fixture.organizationId, seeded.artifactId],
      );
      assertEquals(versions.rows.length, 1, "no version names missing bytes");
    }, { skillFileStore: store });
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a blob sweep that arrives while a publish holds the object lock waits and keeps the bytes", async () => {
  const root = await makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture(async (fixture) => {
      const seeded = await seedArtifact(fixture);
      const content = new TextEncoder().encode(
        "bytes published before the sweep",
      );
      const digest = await sha256Bytes(content);
      const objectKey = blobObjectKey(fixture.organizationId, digest);
      const real = new ScopedOrganizationBlobStore(store);
      await real.putIfAbsent(fixture.organizationId, digest, content);
      const inserted = await fixture.pgDatabase.query<{ id: string }>(
        `insert into bakery.blobs
           (organization_id, sha256, size_bytes, media_type, created_by_id)
         values ($1, $2, $3, 'text/plain', $4)
         returning id`,
        [
          fixture.organizationId,
          digest,
          content.byteLength,
          fixture.principalId,
        ],
      );
      const blobId = inserted.rows[0].id;
      const parent = await fixture.pgDatabase.query<{
        revision: number;
        version: number;
      }>(
        `select revision, version from bakery.artifacts
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, seeded.artifactId],
      );
      let statReached!: () => void;
      let releaseStat!: () => void;
      const inStat = new Promise<void>((resolve) => statReached = resolve);
      const statGate = new Promise<void>((resolve) => releaseStat = resolve);
      const heldStore = {
        putIfAbsent: real.putIfAbsent.bind(real),
        read: real.read.bind(real),
        readRange: real.readRange.bind(real),
        recover: real.recover.bind(real),
        stat: async (organizationId: string, sha256: string) => {
          statReached();
          await statGate;
          return await real.stat(organizationId, sha256);
        },
      };
      const publishing = withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          commitArtifactVersion(transaction, {
            blobStore: heldStore,
            scope: {
              organizationId: fixture.organizationId,
              taskId: seeded.taskId,
              applicationId: crypto.randomUUID(),
              repositoryId: null,
              conversationId: null,
            },
            parent: {
              id: seeded.artifactId,
              revision: parent.rows[0].revision,
              version: parent.rows[0].version,
              currentVersionId: seeded.versionId,
            },
            version: {
              parentVersionId: `"${seeded.versionId}"`,
              runStepId: null,
              authorId: fixture.principalId,
              subjectHeadSha: null,
              subjectBaseSha: null,
              stepKey: null,
              metadata: {},
              content,
              sha256: digest,
              mediaType: "text/plain",
            },
            promotion: { kind: "human" },
          }),
      );
      const published = publishing.then(
        (version) => ({ version, error: null }),
        (error: unknown) => ({ version: null, error }),
      );
      await inStat;
      const collecting = collectBlob(fixture.pgDatabase, store, {
        organizationId: fixture.organizationId,
        blobId,
      }).then(
        (collected) => ({ collected, error: null }),
        (error: unknown) => ({ collected: null, error }),
      );
      await waitForAdvisoryWaiter(fixture);
      releaseStat();
      const publish = await published;
      const sweep = await collecting;
      assertEquals(
        publish.error,
        null,
        "the publish is not chosen as a deadlock victim",
      );
      assertEquals(
        sweep.error,
        null,
        "the sweep is not chosen as a deadlock victim",
      );
      assertEquals(
        sweep.collected,
        false,
        "the sweep keeps the blob the publish now names",
      );
      const named = await fixture.pgDatabase.query<{ blob_id: string | null }>(
        `select blob_id from bakery.artifact_versions
          where organization_id = $1 and artifact_id = $2 and blob_id is not null`,
        [fixture.organizationId, seeded.artifactId],
      );
      assertEquals(named.rows.map((row) => row.blob_id), [blobId]);
      assertEquals(
        await store.stat(objectKey),
        { sizeBytes: content.byteLength },
        "the bytes the version names are still held",
      );
    }, { skillFileStore: store });
  } finally {
    await rm(root, { recursive: true });
  }
});
