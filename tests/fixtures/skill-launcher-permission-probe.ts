import assert from "node:assert/strict";
import { lstat, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import {
  createSkillSourceAdapter,
  prepareSkillSourceScratch,
} from "../../apps/server/src/modules/catalog/source-adapters.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";

const [unrelatedReadPath, unrelatedWritePath] = process.argv.slice(2);
const root = process.env.BAKERY_SKILL_FILE_ROOT;
assert.ok(root);
assert.equal(process.env.BAKERY_LAUNCHER_UNRELATED_SECRET, undefined);

const content = new TextEncoder().encode("scoped launcher proof\n");
const digest = Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", content)),
  (byte) => byte.toString(16).padStart(2, "0"),
).join("");
const objectKey =
  `organizations/${crypto.randomUUID()}/skill-versions/${crypto.randomUUID()}/sha256/${digest}`;
const store = new SkillFileStore(root);
await store.putIfAbsent(objectKey, content, digest);
assert.deepEqual(
  await store.read(objectKey, digest, content.byteLength),
  content,
);

const adapter = createSkillSourceAdapter(root);
await assert.rejects(() =>
  adapter.fetchPinnedSource({
    sourceType: "git",
    locator: "https://0.0.0.0/repository.git",
    requestedRevision: "main",
  })
);
const scratchRoot = await prepareSkillSourceScratch(root);
assert.equal(scratchRoot, `${root}/.bakery-source-scratch`);
const scratch = await lstat(scratchRoot);
assert.ok(scratch.isDirectory());
assert.equal(scratch.uid, process.getuid?.());
assert.equal(scratch.mode & 0o777, 0o700);

await assert.rejects(() => readFile(unrelatedReadPath, "utf8"), {
  code: "ERR_ACCESS_DENIED",
});
await assert.rejects(() => writeFile(unrelatedWritePath, "denied"), {
  code: "ERR_ACCESS_DENIED",
});
