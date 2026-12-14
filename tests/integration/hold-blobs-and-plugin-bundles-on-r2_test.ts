import { makeTempDir } from "../helpers/temp.ts";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import { resolveR2Connection } from "../../apps/server/src/modules/catalog/skill-storage-config.ts";
import { openResolvedSkillStore } from "../../apps/server/src/modules/catalog/storage-backend.ts";
import {
  blobObjectKey,
  type SkillObjectStore,
} from "../../apps/server/src/modules/catalog/storage-port.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { readTestDatabaseConfig } from "../../packages/config/src/env.ts";
import {
  closeDatabase,
  openDatabase,
} from "../../packages/persistence/src/postgres.ts";
import {
  assertReferencedInventory,
  collectSkillInventory,
  copySkillInventory,
  verifySkillInventory,
} from "../../scripts/storage/skill-object-migration.ts";
import {
  call,
  CHECKLIST_HTML,
  type Fixture,
  install,
  pageBundle,
  pagesManifest,
  RENDER,
} from "../helpers/plugin-pages-fixture.ts";
import { openSkillS3Fixture } from "../helpers/skill-s3-fixture.ts";
import { fixtureAccountId } from "../helpers/skill-storage-settings.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type R2 = Readonly<{
  s3: Awaited<ReturnType<typeof openSkillS3Fixture>>;
  r2: SkillObjectStore;
}>;

async function withR2(work: (r2: R2) => Promise<void>): Promise<void> {
  const s3 = await openSkillS3Fixture();
  try {
    const live = openResolvedSkillStore({
      backend: "r2",
      connection: resolveR2Connection({
        accountId: fixtureAccountId,
        bucket: s3.bucket,
        endpointOverride: s3.endpoint,
      }, { allowLoopbackEndpoint: true }),
      credentials: {
        accessKeyId: "fixture-only",
        secretAccessKey: "fixture-only-secret",
      },
    });
    try {
      await work({ s3, r2: live.store });
    } finally {
      live.close();
    }
  } finally {
    await s3.close();
  }
}

async function uploadBlob(fixture: Fixture, bytes: Uint8Array) {
  const sha256 = await sha256Bytes(bytes);
  const started = await call(fixture, "/v1/blobs/uploads", {
    method: "POST",
    body: { sha256, sizeBytes: bytes.byteLength, mediaType: "text/plain" },
  });
  assertEquals(started.status, 201, await started.clone().text());
  const session = await started.json();
  const part = await call(
    fixture,
    `/v1/blobs/uploads/${session.id}/parts/1`,
    {
      method: "PUT",
      body: { sha256, content: btoa(String.fromCharCode(...bytes)) },
    },
  );
  assertEquals(part.status, 200, await part.clone().text());
  const completed = await call(
    fixture,
    `/v1/blobs/uploads/${session.id}/complete`,
    { method: "POST", body: {} },
  );
  assertEquals(completed.status, 201, await completed.clone().text());
  assertEquals((await completed.json()).sha256, sha256);
  return sha256;
}

const CHECKLIST = {
  id: "checklist",
  title: "Release checklist",
  file: "pages/checklist.html",
};

async function publishStoredBundle(
  fixture: Fixture,
  bundles: ScopedOrganizationBlobStore,
) {
  const bytes = await pageBundle({ [CHECKLIST.file]: CHECKLIST_HTML });
  const digest = await sha256Bytes(bytes);
  await bundles.putIfAbsent(fixture.organizationId, digest, bytes);
  const created = await call(fixture, "/v1/plugin-packages", {
    method: "POST",
    body: {
      name: `pkg-${crypto.randomUUID()}`,
      displayName: "Release helper",
      license: "MIT",
      provenance: { author: "test suite", method: "generated" },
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
        manifest: pagesManifest([CHECKLIST]),
        bundleObjectRef: blobObjectKey(fixture.organizationId, digest),
        bundleDigest: digest,
        sourceEvidence: { repository: "example/repo", commit: "deadbeef" },
        buildEvidence: { checks: ["typecheck"] },
      },
    },
  );
  assertEquals(version.status, 201, await version.clone().text());
  return { packageId, versionId: (await version.json()).id, bytes, digest };
}

test("a blob uploaded through the real routes completes on r2 and reads back from the bucket", () =>
  withR2(({ s3, r2 }) =>
    withWorkerFixture(async (fixture) => {
      const bytes = new TextEncoder().encode("blob bytes that live on r2\n");
      const sha256 = await uploadBlob(fixture, bytes);
      assertEquals(
        await new ScopedOrganizationBlobStore(r2).read(
          fixture.organizationId,
          sha256,
          bytes.byteLength,
        ),
        bytes,
      );
      const object = await s3.client.send(
        new GetObjectCommand({
          Bucket: s3.bucket,
          Key: blobObjectKey(fixture.organizationId, sha256),
        }),
      );
      assertEquals(await object.Body?.transformToByteArray(), bytes);
    }, { skillFileStore: r2 })
  ));

test("a plugin bundle stored on r2 publishes and serves its page from r2", () =>
  withR2(({ r2 }) =>
    withWorkerFixture(async (fixture) => {
      const published = await publishStoredBundle(
        fixture,
        new ScopedOrganizationBlobStore(r2),
      );
      const installId = await install(fixture, published);
      const document = await call(
        fixture,
        `/v1/plugin-installs/${installId}/pages/${CHECKLIST.id}/document?${RENDER}`,
        { method: "GET" },
      );
      assertEquals(document.status, 200, await document.clone().text());
      assertEquals(await document.text(), CHECKLIST_HTML);
    }, { skillFileStore: r2 })
  ));

test("the migration copies blobs and plugin bundles to r2 and refuses an inventory missing either", () =>
  withR2(async ({ r2 }) => {
    const root = await makeTempDir();
    const filesystem = new SkillFileStore(root);
    const database = openDatabase(readTestDatabaseConfig().databaseUrl);
    try {
      await withWorkerFixture(async (fixture) => {
        const organizationId = fixture.organizationId;
        const blobBytes = new TextEncoder().encode("an uploaded blob\n");
        const blobDigest = await uploadBlob(fixture, blobBytes);
        const bundle = await publishStoredBundle(
          fixture,
          new ScopedOrganizationBlobStore(filesystem),
        );
        const blobKey = blobObjectKey(organizationId, blobDigest);
        const bundleKey = blobObjectKey(organizationId, bundle.digest);

        const inventory = await collectSkillInventory(filesystem);
        assertEquals(
          inventory.map((object) => object.objectKey).sort(),
          [blobKey, bundleKey].sort(),
        );
        await assertReferencedInventory(database, inventory);
        await copySkillInventory(filesystem, r2, inventory);
        await verifySkillInventory(r2, inventory);
        const onR2 = new ScopedOrganizationBlobStore(r2);
        assertEquals(
          await onR2.read(organizationId, blobDigest, blobBytes.byteLength),
          blobBytes,
        );
        assertEquals(
          await onR2.read(
            organizationId,
            bundle.digest,
            bundle.bytes.byteLength,
          ),
          bundle.bytes,
        );

        for (const missing of [blobKey, bundleKey]) {
          await assertRejects(
            () =>
              assertReferencedInventory(
                database,
                inventory.filter((object) => object.objectKey !== missing),
              ),
            Error,
            "SKILL_STORAGE_INVENTORY_INCOMPLETE",
          );
        }
        await rm(`${root}/${blobKey}`);
        await assertRejects(
          async () =>
            assertReferencedInventory(
              database,
              await collectSkillInventory(filesystem),
            ),
          Error,
          "SKILL_STORAGE_INVENTORY_INCOMPLETE",
        );
      }, { skillFileStore: filesystem });
    } finally {
      await closeDatabase(database);
      await rm(root, { recursive: true });
    }
  }));
