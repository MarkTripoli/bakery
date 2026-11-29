import type { Database } from "../../packages/persistence/src/postgres.ts";
import { withApplicationDatabaseDrain } from "../../apps/server/src/platform/data-migrate.ts";
import type {
  SkillObject,
  SkillObjectStore,
} from "../../apps/server/src/modules/catalog/storage-port.ts";
import {
  blobObjectKey,
  parseStoredObjectKey,
  SkillFileStoreError,
} from "../../apps/server/src/modules/catalog/storage-port.ts";
import { pluginBundleStillWanted } from "../../apps/server/src/modules/catalog/retention/bundle-references.ts";
import { MAX_BLOB_BYTES } from "../../apps/server/src/modules/knowledge/blobs.ts";
import { z } from "zod";

export const SkillInventorySchema = z.array(
  z.object({
    objectKey: z.string().describe(
      "Exact logical immutable object key shared by both storage adapters: a skill-version file or an organisation blob, which includes plugin bundles.",
    ),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).describe(
      "SHA-256 of the bytes recovered from this key.",
    ),
    sizeBytes: z.number().int().min(0).max(MAX_BLOB_BYTES).describe(
      "Exact byte length verified before this inventory was written, at most the largest blob the server accepts.",
    ),
  }).strict().describe(
    "One immutable stored object verified for a storage migration.",
  ),
).describe(
  "Complete immutable object inventory of one store: skill files, blobs and plugin bundles, including unpublished objects retained for retry.",
);

export async function verifySkillInventory(
  store: SkillObjectStore,
  inventory: readonly SkillObject[],
): Promise<void> {
  const keys = new Set<string>();
  for (const object of inventory) {
    const { sha256 } = parseStoredObjectKey(object.objectKey);
    if (keys.has(object.objectKey) || sha256 !== object.sha256) {
      throw new SkillFileStoreError("SKILL_CONTENT_INTEGRITY_FAILED");
    }
    keys.add(object.objectKey);
    await store.read(object.objectKey, object.sha256, object.sizeBytes);
  }
}

export async function collectSkillInventory(
  store: SkillObjectStore,
): Promise<SkillObject[]> {
  const inventory: SkillObject[] = [];
  for await (const object of store.list()) inventory.push(object);
  inventory.sort((a, b) => a.objectKey.localeCompare(b.objectKey));
  await verifySkillInventory(store, inventory);
  return inventory;
}

export async function copySkillInventory(
  source: SkillObjectStore,
  target: SkillObjectStore,
  inventory: readonly SkillObject[],
): Promise<void> {
  await verifySkillInventory(source, inventory);
  for (const object of inventory) {
    const content = await source.read(
      object.objectKey,
      object.sha256,
      object.sizeBytes,
    );
    await target.putIfAbsent(object.objectKey, content, object.sha256);
    await target.read(object.objectKey, object.sha256, object.sizeBytes);
  }
}

export async function withSkillStoragePause<T>(
  database: Database,
  operation: () => Promise<T>,
): Promise<T> {
  const owners = await database<
    { owner: boolean }[]
  >`select current_user = pg_get_userbyid(datdba) as owner from pg_database where datname = current_database()`;
  if (!owners[0]?.owner) throw new Error("SKILL_STORAGE_OWNER_REQUIRED");
  return await withApplicationDatabaseDrain(database, operation);
}

export async function assertReferencedInventory(
  database: Database,
  inventory: readonly SkillObject[],
): Promise<void> {
  const objects = new Map(
    inventory.map((object) => [object.objectKey, object]),
  );
  const requireObject = (
    objectKey: string,
    sha256: string,
    sizeBytes?: number,
  ) => {
    const object = objects.get(objectKey);
    if (
      !object || object.sha256 !== sha256 ||
      (sizeBytes !== undefined && object.sizeBytes !== sizeBytes)
    ) throw new Error("SKILL_STORAGE_INVENTORY_INCOMPLETE");
  };
  const skillFiles = await database<
    { object_key: string; sha256: string; size_bytes: number }[]
  >`select distinct object_key, sha256, size_bytes from bakery.skill_files`;
  for (const reference of skillFiles) {
    requireObject(
      reference.object_key,
      reference.sha256,
      Number(reference.size_bytes),
    );
  }
  const blobs = await database<
    { organization_id: string; sha256: string; size_bytes: number }[]
  >`select organization_id, sha256, size_bytes from bakery.blobs`;
  for (const blob of blobs) {
    requireObject(
      blobObjectKey(blob.organization_id, blob.sha256),
      blob.sha256,
      Number(blob.size_bytes),
    );
  }
  const bundles = await database.unsafe<
    { bundle_object_ref: string; bundle_digest: string }[]
  >(
    `select version.bundle_object_ref, version.bundle_digest
       from bakery.plugin_versions version
      where ${pluginBundleStillWanted("version")}`,
  );
  for (const bundle of bundles) {
    requireObject(bundle.bundle_object_ref, bundle.bundle_digest);
  }
}
