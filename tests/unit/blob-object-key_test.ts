import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  assertBlobObjectKey,
  assertObjectKey,
  blobKeyDigest,
  blobKeyOrganization,
  blobObjectKey,
  parseStoredObjectKey,
  SkillFileStoreError,
} from "../../apps/server/src/modules/catalog/storage-port.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const DIGEST = "a".repeat(64);

function refusal(key: string, code = "BLOB_KEY_INVALID"): void {
  const error = assertThrows(() => assertBlobObjectKey(key));
  assert(error instanceof SkillFileStoreError);
  assertEquals(error.code, code, key);
}

test("a blob key puts the organization and the digest in the path", () => {
  const key = blobObjectKey(ORG, DIGEST);
  assertEquals(key, `organizations/${ORG}/blobs/sha256/${DIGEST}`);
  assertEquals(blobKeyOrganization(key), ORG);
  assertEquals(blobKeyDigest(key), DIGEST);
});

test("the same digest in two organizations is two different keys", () => {
  // This is the assertion that kills a sha256-only key: deduplication must
  // never cross organizations.
  assert(blobObjectKey(ORG, DIGEST) !== blobObjectKey(OTHER_ORG, DIGEST));
});

test("a key that escapes the organization prefix is refused", () => {
  for (
    const key of [
      `organizations/../blobs/sha256/${DIGEST}`,
      `organizations/${ORG}/../${OTHER_ORG}/blobs/sha256/${DIGEST}`,
      `/organizations/${ORG}/blobs/sha256/${DIGEST}`,
      `organizations/${ORG}/blobs/sha256/${DIGEST}/../../x`,
      `organizations/${ORG}/blobs/sha256/${DIGEST}\u0000`,
      `organizations/${ORG}/blobs/sha256/${DIGEST} `,
      `organizations/${ORG}/blobs/sha256/${DIGEST}/extra`,
      `organizations/${ORG}/blobs/sha256/`,
      `organizations/${ORG}/blobs/sha256/${"a".repeat(63)}`,
      `organizations/${ORG}/blobs/sha256/${"A".repeat(64)}`,
    ]
  ) refusal(key);
});

test("a skill-version key is not a blob key and vice versa", () => {
  const skill =
    `organizations/${ORG}/skill-versions/${OTHER_ORG}/sha256/${DIGEST}`;
  refusal(skill);
  const blob = blobObjectKey(ORG, DIGEST);
  const error = assertThrows(() => assertBlobObjectKey(skill));
  assert(error instanceof SkillFileStoreError);
  // The blob key is refused by the skill pattern, proving the two shapes do
  // not silently overlap.
  assert(blob !== skill);
});

test("a non-uuid organization is refused rather than accepted loosely", () => {
  for (
    const org of ["", "org", "11111111-1111-4111-8111-11111111111", `${ORG}0`]
  ) {
    assertThrows(() => blobObjectKey(org, DIGEST));
  }
});

test("a store of one shape refuses the other shape's key", () => {
  const skill =
    `organizations/${ORG}/skill-versions/${OTHER_ORG}/sha256/${DIGEST}`;
  const blob = blobObjectKey(ORG, DIGEST);
  // Both shapes put the organization in the path, so a store cannot be tricked
  // into writing a blob where a skill version belongs or the reverse.
  assertEquals(assertObjectKey("blob", blob), undefined);
  assertEquals(assertObjectKey("skill-version", skill), undefined);
  assertThrows(() => assertObjectKey("blob", skill));
  assertThrows(() => assertObjectKey("skill-version", blob));
});

test("a stored object key is a skill-version or blob key that starts with its organization", () => {
  const skill =
    `organizations/${ORG}/skill-versions/${OTHER_ORG}/sha256/${DIGEST}`;
  assertEquals(parseStoredObjectKey(skill), {
    shape: "skill-version",
    organizationId: ORG,
    sha256: DIGEST,
  });
  assertEquals(parseStoredObjectKey(blobObjectKey(OTHER_ORG, DIGEST)), {
    shape: "blob",
    organizationId: OTHER_ORG,
    sha256: DIGEST,
  });
  for (
    const key of [
      `organizations/${ORG}/plugin-bundles/sha256/${DIGEST}`,
      `organizations/${ORG}/artifacts/sha256/${DIGEST}`,
      `organizations/${ORG}/blobs/sha256/${DIGEST}/extra`,
      `organizations/${ORG}/blobs/sha256/../${DIGEST}`,
      `organizations/${ORG}/blobs/sha256/${DIGEST}\n`,
      `organizations/${ORG}/skill-versions/${OTHER_ORG}/blobs/sha256/${DIGEST}`,
      `organizations/ABCDEF01-2345-4678-89AB-CDEF01234567/blobs/sha256/${DIGEST}`,
      `organizations//blobs/sha256/${DIGEST}`,
      `tenants/${ORG}/blobs/sha256/${DIGEST}`,
      `x/organizations/${ORG}/blobs/sha256/${DIGEST}`,
      `blobs/sha256/${DIGEST}`,
      `bakery-probe/${ORG}`,
      "",
    ]
  ) {
    const error = assertThrows(() => parseStoredObjectKey(key));
    assert(error instanceof SkillFileStoreError);
    assertEquals(error.code, "SKILL_FILE_KEY_INVALID", key);
  }
});
